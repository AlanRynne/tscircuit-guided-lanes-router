/**
 * A tap-tree guess on the heat field: the cheapest tree from a pad row to pads spread over many parts,
 * inferred from positions and obstacles only (no tuned runs or spines), then trimmed (Alan's rule).
 *
 *   1. free space: obstacles grown by clearance + half a trace; clearance D per cell (how much room beyond one lane)
 *   2. metric c(D): moving is dearer where there is little room, so trees keep to open channels
 *   3. heat field φ from the row: every pad's cost to the row at once; pads join farthest first
 *   4. each pad joins the tree grown so far (or the row) by an octilinear search with bend costs, φ as its guide;
 *      a pad whose join is shorter than the tap budget (maxUncoupled − slack) taps instead of adding a branch
 *   5. trim: leaves whose pads still tap what remains are dropped, tips are cut back to the last pad they serve
 *   6. capacity: lanes per stretch (pads downstream × pitch) against the room there; overfull stretches are
 *      re-priced and the tree rebuilt (a few rounds, history costs as in negotiation)
 */
import { type Grid, type Pt, type LPt, astar, cellAt, heatDistance, ptOf, toPolyline, turnSteps, DIRS, polyDist } from "./field"

export interface TreeInput {
  g: Grid
  /** centreline may be here (n, one layer) */
  pass: Uint8Array
  /** clearance beyond one lane, mm (n) */
  D: Float64Array
  row: Pt[]
  taps: Pt[]
  pitch: number
  maxUncoupled: number
  bendCost: number
  /** pads the router could not tap: each gets its own branch through the exit the router named */
  forced?: { pad: number; exit: Pt }[]
  /** fixed extra cost per node (e.g. a halo round the pads, so guides pass them with room for a tap) */
  extra?: Float32Array
  /** extra cost per node from earlier rounds (capacity history) */
  history?: Float32Array
  /** metric: how much dearer a cell with no spare room is than an open one */
  openCost?: number
  /** spare room past which a channel counts as open, mm */
  openRoom?: number
}
export interface TreePath { nodes: number[]; dirs: number[]; parent: number; joinAt: number; pads: number[]; forced?: boolean }
export interface TreeOut {
  path: Pt[]
  branches: Pt[][]
  /** before trimming, for pictures */
  full: Pt[][]
  /** which tree polyline each pad taps (index into [path, ...branches]) */
  tapOf: number[]
  phiRow: Float64Array
  div: Float32Array
  c: Float32Array
  overflow: { at: Pt; need: number; have: number }[]
  stats: { heatMs: number; searchMs: number; joins: number; taps: number; expanded: number }
}

/** knobs for experiments (environment variables in bun; defaults in the browser) */
const env: Record<string, string | undefined> = typeof process !== "undefined" ? process.env : {}
const MARGIN = +(env.MARGIN ?? 3)
export function buildTapTree(t: TreeInput): TreeOut {
  const { g, pass, D } = t
  const openCost = t.openCost ?? +(env.OPEN ?? 4)
  const openRoom = t.openRoom ?? +(env.ROOM ?? Math.max(1, t.pitch * 4))
  const c = new Float32Array(g.n)
  for (let k = 0; k < g.n; k++) c[k] = 1 + openCost * Math.max(0, 1 - D[k]! / openRoom) ** 2 + (t.history?.[k] ?? 0) + (t.extra?.[k] ?? 0)

  // the row: centre, axis, and the side the pads come from
  const rc = { x: avg(t.row.map((p) => p.x)), y: avg(t.row.map((p) => p.y)) }
  const spanX = Math.max(...t.row.map((p) => p.x)) - Math.min(...t.row.map((p) => p.x))
  const spanY = Math.max(...t.row.map((p) => p.y)) - Math.min(...t.row.map((p) => p.y))
  const tc = { x: avg(t.taps.map((p) => p.x)), y: avg(t.taps.map((p) => p.y)) }
  const horiz = spanX >= spanY
  const nrm = horiz ? { x: 0, y: Math.sign(tc.y - rc.y) || -1 } : { x: Math.sign(tc.x - rc.x) || -1, y: 0 }
  const half = (t.row.length * t.pitch) / 2
  // the trunk's last straight: from S, square into the row; lanes fan into their pads over it
  let stub = Math.max(half * 0.7, 2)
  let S = cellAt(g, { x: rc.x + nrm.x * stub, y: rc.y + nrm.y * stub })
  while (!pass[S] && stub < half * 3) { stub += g.h; S = cellAt(g, { x: rc.x + nrm.x * stub, y: rc.y + nrm.y * stub }) }
  const intoRow = DIRS.findIndex(([dx, dy]) => dx === -Math.sign(nrm.x) && dy === -Math.sign(nrm.y))
  // the trunk's last straight runs square into the row for at least the bus's half width past the stub: lanes from
  // both sides join it there, as on a drawn tree
  const finalRun = Math.ceil(half / g.h)
  const Sfar = cellAt(g, { x: rc.x + nrm.x * (stub + finalRun * g.h), y: rc.y + nrm.y * (stub + finalRun * g.h) })
  const runCells: number[] = []
  for (let s = finalRun; s >= 0; s--) runCells.push(cellAt(g, { x: rc.x + nrm.x * (stub + s * g.h), y: rc.y + nrm.y * (stub + s * g.h) }))

  const t0 = now()
  const field = heatDistance({ g: { ...g, nl: 1 }, free: pass, c, sources: [Sfar], m: 2 })
  const heatMs = now() - t0
  const phiRow = field.phi

  const tapBudget = t.maxUncoupled - 2
  // a tap runs from the pad square to its foot on the straight: every cell past the pad's own edge must be free
  const tapClear = (p: Pt, foot: Pt) => {
    const L = Math.hypot(foot.x - p.x, foot.y - p.y)
    let out = false
    for (let s = 0; s < L; s += g.h / 2) {
      const q = { x: p.x + ((foot.x - p.x) * s) / L, y: p.y + ((foot.y - p.y) * s) / L }
      const free = pass[cellAt(g, q)]
      if (free) out = true
      else if (out || s > 2.5) return false
    }
    return out
  }
  const joinOk = new Uint8Array(g.n)
  const flow = new Int8Array(g.n).fill(-1) // tree cells: the direction lanes flow there (toward the row)
  const owner = new Int32Array(g.n).fill(-1)
  const paths: TreePath[] = []
  const tapOf = new Array<number>(t.taps.length).fill(-1)
  flow[Sfar] = intoRow
  owner[Sfar] = -2
  const order = t.taps.map((p, i) => i).sort((a, b) => phiAt(b) - phiAt(a))
  function phiAt(i: number) { const v = phiRow[nearPass(t.taps[i]!)]!; return Number.isFinite(v) ? v : 1e9 }
  function nearPass(p: Pt) {
    const k0 = cellAt(g, p)
    let best = k0, bd = Infinity
    const r = Math.ceil(3 / g.h)
    const i0 = k0 % g.nx, j0 = Math.floor(k0 / g.nx)
    for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) {
      const i = i0 + di, j = j0 + dj
      if (i < 0 || j < 0 || i >= g.nx || j >= g.ny) continue
      const k = j * g.nx + i
      if (!pass[k]) continue
      const d = Math.hypot(di, dj)
      if (d < bd) { bd = d; best = k }
    }
    return best
  }
  let searchMs = 0, expanded = 0, joins = 0
  for (const i of order) {
    const p = t.taps[i]!
    // start: a cell and heading whose straight passes beside the pad, its foot a little way along (the router taps it there)
    const startStates: number[] = []
    const r = Math.ceil(4 / g.h)
    const k0 = cellAt(g, p)
    const i0 = k0 % g.nx, j0 = Math.floor(k0 / g.nx)
    for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) {
      const ii = i0 + di, jj = j0 + dj
      if (ii < 0 || jj < 0 || ii >= g.nx || jj >= g.ny) continue
      const k = jj * g.nx + ii
      if (!pass[k]) continue
      const q = ptOf(g, k)
      for (let d = 0; d < 8; d++) {
        const [dx, dy] = DIRS[d]!
        const L = Math.hypot(dx, dy)
        const along = ((p.x - q.x) * dx + (p.y - q.y) * dy) / L
        const perp = Math.abs((p.x - q.x) * dy - (p.y - q.y) * dx) / L
        if (along >= 1.5 && along <= 2.5 && perp >= 1 && perp <= 2.5 && tapClear(p, { x: q.x + (dx / L) * along, y: q.y + (dy / L) * along })) startStates.push(k * 8 + d)
      }
    }
    const starts: number[] = []
    // every start runs straight until a little past the pad's foot: the router needs room either side of a tap
    const prefix = new Map<number, number[]>()
    const straighten = (states: number[]) => {
      const out: number[] = []
      for (const st of states) {
        const k = (st / 8) | 0, d = st % 8
        const [dx, dy] = DIRS[d]!
        const q = ptOf(g, k)
        const L = Math.hypot(dx, dy)
        const along = ((p.x - q.x) * dx + (p.y - q.y) * dy) / L
        const steps = Math.max(1, Math.ceil((Math.max(0, along) + MARGIN) / (L * g.h)))
        const i0 = k % g.nx, j0 = Math.floor(k / g.nx)
        const cells: number[] = []
        let ok = true
        for (let s = 0; s <= steps; s++) {
          const ii = i0 + dx * s, jj = j0 + dy * s
          if (ii < 0 || jj < 0 || ii >= g.nx || jj >= g.ny || !pass[jj * g.nx + ii]) { ok = false; break }
          cells.push(jj * g.nx + ii)
        }
        if (!ok) continue
        const end = cells[cells.length - 1]! * 8 + d
        if (!prefix.has(end)) { prefix.set(end, cells.slice(0, -1)); out.push(end) }
      }
      return out
    }
    const force = t.forced?.find((f) => f.pad === i)
    if (force) {
      // the router named a clear exit for this pad: a straight through it, the pad beside it
      startStates.length = 0
      for (let d = 0; d < 8; d++) {
        const [dx, dy] = DIRS[d]!
        const L = Math.hypot(dx, dy)
        const perp = Math.abs((p.x - force.exit.x) * dy - (p.y - force.exit.y) * dx) / L
        if (perp < 0.8 || perp > 3) continue
        // the exit is the tap's foot: the straight runs square to the pad-to-exit direction
        const ex = force.exit.x - p.x, ey = force.exit.y - p.y, el = Math.hypot(ex, ey) || 1
        if (Math.abs((dx * ex + dy * ey) / (L * el)) > 0.3) continue
        for (const bk of [2.5, 1.5, 0.8, 0]) {
          const back = { x: force.exit.x - (dx / L) * bk, y: force.exit.y - (dy / L) * bk }
          const n = cellAt(g, back)
          if (n >= 0 && pass[n]) { startStates.push(n * 8 + d); break }
        }
      }
    }
    const straightStarts = straighten(startStates)
    startStates.length = 0
    startStates.push(...straightStarts)
    const s0 = now()
    const res = astar({
      g: { ...g, nl: 1 }, pass, c, starts, startStates,
      goal: (node, dir) => (owner[node] === -2 ? !paths.length && dir === intoRow : flow[node]! >= 0 && joinOk[node] === 1 && turnSteps(dir, flow[node]!) <= 2 && dir !== flow[node]),
      // φ is the cost to S; to the tree it is an overestimate, which pulls joins toward the row (lanes flow there)
      hval: paths.length ? undefined : phiRow,
      bend45: t.bendCost / 2, bend90: t.bendCost,
    })
    searchMs += now() - s0
    if (!res) { if (force) console.error(`forced pad ${i}: no way from its exit`); continue }
    const pre = prefix.get(res.nodes[0]! * 8 + res.dirs[0]!) ?? []
    res.nodes.unshift(...pre)
    res.dirs.unshift(...pre.map(() => res.dirs[0]!))
    expanded += res.expanded
    if (!paths.length) {
      // the trunk: on along its last straight to S, every cell a place branches may join
      for (const k of runCells.slice(1)) { res.nodes.push(k); res.dirs.push(intoRow) }
    }
    // geometric length of the join: short ones are taps, not branches
    let len = 0
    for (let k = 1; k < res.nodes.length; k++) { const a = ptOf(g, res.nodes[k - 1]!), b = ptOf(g, res.nodes[k]!); len += Math.hypot(a.x - b.x, a.y - b.y) }
    const end = res.nodes[res.nodes.length - 1]!
    const treeLines = paths.map((q) => toPolyline({ ...g, nl: 1 }, q.nodes))
    if (env.EARLY_TAP && paths.length && len + Math.hypot(ptOf(g, res.nodes[0]!).x - p.x, ptOf(g, res.nodes[0]!).y - p.y) <= tapBudget && treeLines.some((l) => footOn(p, l, tapBudget, MARGIN))) {
      tapOf[i] = owner[end]! >= 0 ? owner[end]! : 0
      if (owner[end]! >= 0) paths[owner[end]!]!.pads.push(i)
      continue
    }
    joins++
    const id = paths.length
    paths.push({ nodes: res.nodes, dirs: res.dirs, parent: paths.length ? owner[end]! : -2, joinAt: end, pads: [i], forced: !!force })
    tapOf[i] = id
    for (let k = 0; k < res.nodes.length - 1; k++) {
      const nd = res.nodes[k]!
      if (flow[nd]! >= 0 && owner[nd] !== -2) continue
      flow[nd] = res.dirs[k + 1]!
      owner[nd] = id
      // a branch may join here only on a straight, a few cells clear of the corners either side
      const w = Math.ceil(2 / g.h)
      let straight = k >= w && k + w + 1 < res.nodes.length
      for (let q = k - w + 1; straight && q <= k + w + 1; q++) if (res.dirs[q] !== res.dirs[k + 1]) straight = false
      joinOk[nd] = straight ? 1 : 0
    }
  }
  const full = paths.map((p) => toPolyline({ ...g, nl: 1 }, p.nodes).map(({ x, y }) => ({ x, y })))

  // --- trim (Alan's rule): a leaf goes when every pad it serves still taps what remains; tips are cut back ---
  const alive = paths.map(() => true)
  const cut = paths.map((p) => 0) // nodes removed from each path's tip
  const children = (id: number) => paths.map((p, k) => (alive[k] && p.parent === id ? k : -1)).filter((k) => k >= 0)
  const pts = (id: number) => toPolyline({ ...g, nl: 1 }, paths[id]!.nodes.slice(cut[id]!)) as Pt[]
  const rest = (skip: number): Pt[][] => paths.map((_, k) => (alive[k] && k !== skip ? pts(k) : [])).filter((l) => l.length > 1)
  const reaches = (pad: Pt, lines: Pt[][]) => lines.some((l) => footOn(pad, l, tapBudget, MARGIN, 0.9, tapClear))
  for (let changed = true; changed; ) {
    changed = false
    for (let id = paths.length - 1; id >= 1; id--) {
      if (!alive[id] || children(id).length || paths[id]!.forced) continue
      const others = rest(id)
      if (paths[id]!.pads.every((pi) => reaches(t.taps[pi]!, others))) {
        alive[id] = false
        for (const pi of paths[id]!.pads) {
          const nearest = others.map((l, k) => [polyDist(t.taps[pi]!, l), k] as const).sort((a, b) => a[0] - b[0])[0]
          const live = paths.map((_, k) => k).filter((k) => alive[k])
          const target = live.find((k) => pts(k).length > 1 && polyDist(t.taps[pi]!, pts(k)) === nearest?.[0]) ?? paths[id]!.parent
          if (target >= 0) paths[target]!.pads.push(pi)
        }
        changed = true
      }
    }
  }
  // cut tips back: never past a child's junction, and only while every pad on the path still reaches the tree
  for (let id = 0; id < paths.length; id++) {
    if (!alive[id]) continue
    const P = paths[id]!
    if (P.forced) continue
    const lastJoin = Math.min(P.nodes.length - 2, ...paths.filter((q, k) => alive[k] && q.parent === id).map((q) => P.nodes.indexOf(q.joinAt)).filter((x) => x >= 0).map((x) => Math.max(0, x - Math.ceil(3 / g.h))))
    for (let k = 1; k <= lastJoin; k++) {
      const trial = toPolyline({ ...g, nl: 1 }, P.nodes.slice(k)) as Pt[]
      const lines = [...rest(id), trial]
      if (P.pads.every((pi) => reaches(t.taps[pi]!, lines))) cut[id] = k
      else break
    }
  }
  // a pad behind its own branch's tip: run the first straight on past the pad's foot (while there is room)
  const ext: Pt[][] = paths.map(() => [])
  for (let id = 0; id < paths.length; id++) {
    if (!alive[id]) continue
    const P = paths[id]!
    const nodes = P.nodes.slice(cut[id]!)
    if (nodes.length < 2) continue
    const a = ptOf(g, nodes[0]!), b = ptOf(g, nodes[1]!)
    const dx = Math.sign(Math.round((b.x - a.x) * 1000)), dy = Math.sign(Math.round((b.y - a.y) * 1000))
    for (const pi of P.pads) {
      const pad = t.taps[pi]!
      for (let s = 1; s <= Math.ceil(6 / g.h); s++) {
        const lines = [...rest(-1).filter((_l, k) => true)]
        const head = { x: a.x - dx * s * g.h, y: a.y - dy * s * g.h }
        const k = cellAt(g, head)
        if (!pass[k]) break
        const cur = [head, ...(toPolyline({ ...g, nl: 1 }, nodes) as Pt[])]
        if (lines.some((l) => footOn(pad, l, tapBudget, MARGIN, 0.9, tapClear)) && ext[id]!.length === 0 && s === 1) break
        if (footOn(pad, cur, tapBudget, MARGIN, 0.9, tapClear)) { if (!ext[id]![0] || Math.hypot(ext[id]![0]!.x - a.x, ext[id]![0]!.y - a.y) < s * g.h) ext[id] = [head]; break }
      }
    }
  }
  const lines = paths.map((_, k) => (alive[k] ? [...ext[k]!, ...toPolyline({ ...g, nl: 1 }, paths[k]!.nodes.slice(cut[k]!)).map(({ x, y }) => ({ x, y }))] : []))

  // --- capacity: lanes through each stretch against the room there ---
  const lanes = new Array<number>(paths.length).fill(0)
  const sub = (id: number): number => (lanes[id] = paths[id]!.pads.length + paths.map((q, k) => (alive[k] && q.parent === id ? sub(k) : 0)).reduce((a, b) => a + b, 0))
  for (let id = 0; id < paths.length; id++) if (alive[id] && paths[id]!.parent === -2) sub(id)
  const overflow: TreeOut["overflow"] = []
  for (let id = 0; id < paths.length; id++) {
    if (!alive[id]) continue
    const P = paths[id]!
    const nodes = P.nodes.slice(cut[id]!)
    // lanes grow along the path as children join it
    const joins = paths.map((q, k) => (alive[k] && q.parent === id ? [nodes.indexOf(q.joinAt), lanes[k]!] as const : [-1, 0] as const)).filter(([at]) => at >= 0)
    let carried = P.pads.length
    for (let k = 0; k < nodes.length; k++) {
      for (const [at, n] of joins) if (at === k) carried += n
      const needHalf = ((carried - 1) * t.pitch) / 2
      const nd = nodes[k]!
      if (D[nd]! + 1e-6 >= needHalf) continue
      const q = ptOf(g, nd)
      // the fan-in at the row is the router's (lanes spread to their pads there)
      if (Math.hypot(q.x - rc.x, q.y - rc.y) < half + stub) continue
      overflow.push({ at: q, need: needHalf, have: D[nd]! })
    }
  }

  // The trunk is the farthest pad's path, ending on its straight square into the row; every other path is a branch.
  const Sp = ptOf(g, S)
  // (STUB_TRUNK=1: the trunk is only that last straight and every path a branch; the router refuses a branch ending at the trunk's start)
  const trunkId = paths.findIndex((p, k) => alive[k] && p.parent === -2)
  const path = env.STUB_TRUNK ? [{ x: Sp.x, y: Sp.y }, rc] : [...(lines[trunkId] ?? []), rc]
  const branches = env.STUB_TRUNK ? lines.filter((l) => l.length > 1) : lines.filter((l, k) => k !== trunkId && l.length > 1)
  return { path, branches, full, tapOf, phiRow, div: field.div, c, overflow, stats: { heatMs, searchMs, joins, taps: t.taps.length - joins, expanded } }
}
const avg = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length
const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now())
export type { LPt }

/**
 * Capacity rounds: build, find the stretches whose lanes don't fit the room there, raise their cost (history, so
 * a stretch that keeps overflowing gets dearer each round), build again. Keeps the round with the least overflow.
 */
export function buildTapTreeRounds(t: TreeInput, rounds = 6, onRound?: (r: number, out: TreeOut) => void): TreeOut & { rounds: number } {
  const { g } = t
  const history = new Float32Array(g.n)
  let best: TreeOut | undefined, bestScore = Infinity, used = 0
  for (let r = 0; r < rounds; r++) {
    const out = buildTapTree({ ...t, history })
    onRound?.(r, out)
    const score = out.overflow.reduce((s, o) => s + (o.need - o.have), 0)
    used = r + 1
    if (score < bestScore) { best = out; bestScore = score }
    if (!out.overflow.length) break
    // raise the price round each overflowing cell, by how many lanes don't fit there
    for (const o of out.overflow) {
      const k0 = cellAt(g, o.at)
      const rad = Math.max(1, Math.round((o.need - o.have) / g.h))
      const i0 = k0 % g.nx, j0 = Math.floor(k0 / g.nx)
      const lanesShort = (o.need - o.have) / t.pitch
      for (let dj = -rad; dj <= rad; dj++) for (let di = -rad; di <= rad; di++) {
        const i = i0 + di, j = j0 + dj
        if (i < 0 || j < 0 || i >= g.nx || j >= g.ny || Math.hypot(di, dj) > rad) continue
        history[j * g.nx + i] += +(env.HIST ?? 1.5) * lanesShort / Math.max(1, rad)
      }
    }
  }
  return { ...best!, rounds: used }
}

/** A pad taps a polyline when its square foot lands on one of its straights, `margin` clear of the straight's ends, within `reach`. */
export function footOn(p: Pt, line: Pt[], reach: number, margin: number, minPerp = 0.9, clear?: (p: Pt, foot: Pt) => boolean): boolean {
  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i]!, b = line[i + 1]!
    const L = Math.hypot(b.x - a.x, b.y - a.y)
    if (L < 2 * margin) continue
    const ux = (b.x - a.x) / L, uy = (b.y - a.y) / L
    const t = (p.x - a.x) * ux + (p.y - a.y) * uy
    if (t < margin || t > L - margin) continue
    const perp = Math.abs((p.x - a.x) * uy - (p.y - a.y) * ux)
    if (perp <= reach && perp >= minPerp && (!clear || clear(p, { x: a.x + ux * t, y: a.y + uy * t }))) return true
  }
  return false
}

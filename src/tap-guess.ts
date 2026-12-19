import { type Pt, dist, pointSegDist, removeCollinear } from "./geometry"
import type { ResolvedBundle } from "./bundle"
import type { SimpleRouteJsonInput, SrjObstacle, SrjPoint } from "./types"

/**
 * A first guide for a tap tree (`path: "auto"` on a bus whose one end is a pad row and whose other end is pads
 * spread over several parts): the way a designer sketches one. The row end gets a short straight stub out of the
 * row; then the pads are grouped by part, and each group is joined to the tree grown so far, cheapest first, by a
 * least-cost path over a grid that prefers the open channels between parts and few bends. The result is a path
 * (the trunk, ending square on the row) and branches (each ending on the tree), the shape the guides planner routes.
 *
 * The guess works on groups, not lines: it says where the bundle runs, not where each lane goes. Everything after
 * it (taps, lane order, corners, stage 1) is the guides planner's as for a drawn tree.
 */

export interface TapEnds {
  /** The row end: one pad of every line, on one part, in a row. */
  row: SrjPoint[]
  /** The other end: each line's other pad. */
  taps: SrjPoint[]
}

export interface TapGuess {
  path: Pt[]
  branches: Pt[][]
  /** Pad groups joined (one per part, or per cluster where parts aren't known), in the order they joined. */
  groups: { key: string; pads: Pt[] }[]
}

/** Grid spacing of the guess, mm. Guide vertices land on it. */
const STEP = 0.5
/** A pad is reached at a free cell this close to it (mm). */
const REACH = 3
/** A pad the planner couldn't tap gets its own run, ending this close to it (mm). */
const FORCED_REACH = 2.5
/** A pad within this of a run already in the tree taps it, and needs no run of its own (mm; under the 14 mm the guides planner widens maxUncoupled to first). */
const TAPS = 12
/** With maxUncoupled set, a pad taps a run only this much nearer than it allows (mm): room for the tap's jog. */
const TAP_SLACK = 2
/** Bends cost this much run (mm). */
const BEND = 8
/** Cells nearer an obstacle than the whole bundle's half width cost more, up to OPEN_COST times: runs keep to channels the lanes fit. */
const OPEN_COST = 8
/** Extra room kept between a guide and other pads (mm): a tap's exit and jog. */
const GUIDE_ROOM = 0.8
/** A spine (a straight branch off the run) must serve one pad for each this many mm of its length. */
const SPINE_LEN_PER_PAD = 14
/** The run sits at least this many bundle half widths from the row: room for the lanes to fan into it. */
const RUN_OFFSET = 0.7
/** Openness counts up to this distance from the nearest obstacle (mm): past it a channel is wide enough. */
const CHANNEL = 2
/** A pad taps a straight only from at least this far beside it (mm). */
const TAP_SIDE = 1.5
/** A pad's foot on a run sits at least this far from the corner before it (mm): the corner cuts take the rest. */
const FOOT = 2.5
/** What a pad a spine strands (in its band, past where the spine is blocked) costs, in pads served. */
const STRANDED = 1.5
/** Spines on opposite sides of the run keep this far apart along it (mm), so no junction is a crossing. */
const CROSS = 3

const portOf = (p: SrjPoint) => (p as { pcb_port_id?: string }).pcb_port_id ?? p.pointId

/** Which end of each line is the row: the part every line has a pad on. Undefined when no part holds one pad of every line. */
export function tapEnds(srj: SimpleRouteJsonInput, rb: ResolvedBundle): TapEnds | undefined {
  const partOf = partsOfPorts(srj)
  const ends = rb.connections.map((c) => [c.pointsToConnect[0]!, c.pointsToConnect[c.pointsToConnect.length - 1]!] as const)
  const count = new Map<string, number>()
  for (const [a, b] of ends) for (const k of new Set([partOf.get(portOf(a)!), partOf.get(portOf(b)!)])) if (k) count.set(k, (count.get(k) ?? 0) + 1)
  const row = [...count].find(([, n]) => n === ends.length)?.[0]
  if (!row) return undefined
  const rowPads = ends.map(([a, b]) => (partOf.get(portOf(a)!) === row ? a : b))
  const taps = ends.map(([a, b], i) => (rowPads[i] === a ? b : a))
  // A tap tree: the other ends are on more than one part (else it is a bus between two rows).
  if (new Set(taps.map((p) => partOf.get(portOf(p)!) ?? portOf(p))).size < 2) return undefined
  return { row: rowPads, taps }
}

/** pcb_port_id → the part (componentId) whose pad it is. */
function partsOfPorts(srj: SimpleRouteJsonInput): Map<string, string> {
  const out = new Map<string, string>()
  for (const o of srj.obstacles as (SrjObstacle & { componentId?: string })[]) {
    const port = o.circuitJsonMetadata?.pcb_port_id
    if (port && o.componentId) out.set(port, o.componentId)
  }
  return out
}

/** Plan the guess. Undefined when the grid finds no way to some group. */
export function guessTapTree(srj: SimpleRouteJsonInput, rb: ResolvedBundle, ends: TapEnds, forced: number[] = [], maxUncoupled?: number, exits: Map<number, Pt> = new Map()): TapGuess | undefined {
  // How far beside a run a pad may sit and tap it: the bus's maxUncoupled when set, else what the guides planner widens to.
  const taps = maxUncoupled !== undefined ? Math.max(STEP * 4, Math.min(TAPS, maxUncoupled - TAP_SLACK)) : TAPS
  const partOf = partsOfPorts(srj)
  const lanes = ends.row.length
  const half = (lanes * rb.pitch) / 2
  // The row: its centre, its axis, and the side the other pads are on.
  const c = { x: avg(ends.row.map((p) => p.x)), y: avg(ends.row.map((p) => p.y)) }
  const spanX = Math.max(...ends.row.map((p) => p.x)) - Math.min(...ends.row.map((p) => p.x))
  const spanY = Math.max(...ends.row.map((p) => p.y)) - Math.min(...ends.row.map((p) => p.y))
  const horizontalRow = spanX >= spanY
  const t = { x: avg(ends.taps.map((p) => p.x)), y: avg(ends.taps.map((p) => p.y)) }
  const n = horizontalRow ? { x: 0, y: Math.sign(t.y - c.y) || -1 } : { x: Math.sign(t.x - c.x) || 1, y: 0 }

  // The grid, over the board inside its edge clearance.
  const b = srj.bounds
  // Aligned so the row centre is a grid point: the stub then runs on a grid line into it.
  const x0 = c.x - Math.floor((c.x - b.minX) / STEP) * STEP
  const y0 = c.y - Math.floor((c.y - b.minY) / STEP) * STEP
  const nx = Math.floor((b.maxX - x0) / STEP) + 1
  const ny = Math.floor((b.maxY - y0) / STEP) + 1
  const idx = (i: number, j: number) => j * nx + i
  const cellOf = (p: Pt) => ({ i: Math.round((p.x - x0) / STEP), j: Math.round((p.y - y0) / STEP) })
  const ptOf = (k: number): Pt => ({ x: x0 + (k % nx) * STEP, y: y0 + Math.floor(k / nx) * STEP })
  // Blocked: within clearance + a lane's half width of any obstacle on the bundle's layer, or of the board edge.
  // Guides keep a few lanes' room from pads: a guide carries lanes on both sides, and pads tap it square.
  const margin = rb.clearance + rb.width / 2 + GUIDE_ROOM
  const blocked = new Uint8Array(nx * ny)
  const edge = (srj.minBoardEdgeClearance ?? 0.3) + rb.width / 2
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const x = x0 + i * STEP
      const y = y0 + j * STEP
      if (x < b.minX + edge || x > b.maxX - edge || y < b.minY + edge || y > b.maxY - edge) blocked[idx(i, j)] = 1
    }
  for (const o of srj.obstacles) {
    if (o.isCopperPour) continue
    if (!o.layers.includes(rb.layer)) continue
    const r = Math.hypot(o.width, o.height) / 2 + margin
    const a = cellOf({ x: o.center.x - r, y: o.center.y - r })
    const z = cellOf({ x: o.center.x + r, y: o.center.y + r })
    const shape = { center: o.center, width: o.width, height: o.height, rotation: o.ccwRotationDegrees ?? 0, circle: o.shape === "circle" }
    for (let j = Math.max(0, a.j); j <= Math.min(ny - 1, z.j); j++)
      for (let i = Math.max(0, a.i); i <= Math.min(nx - 1, z.i); i++) if (inShape({ x: x0 + i * STEP, y: y0 + j * STEP }, shape, margin)) blocked[idx(i, j)] = 1
  }
  // Distance to the nearest blocked cell (chamfer, in cells), for the open-channel cost.
  const far = chamfer(blocked, nx, ny)
  const open = 2
  const openCost = (k: number) => {
    const d = far[k]! * STEP
    return 1 + (OPEN_COST - 1) * Math.max(0, (open - d) / open)
  }

  // The run: a straight parallel to the row, just past it on the taps' side, across every tap pad's extent: the
  // line a designer draws first. It sits at the first offset where it crosses nothing.
  const ax = horizontalRow ? { x: 1, y: 0 } : { x: 0, y: 1 }
  const along = (p: Pt) => p.x * ax.x + p.y * ax.y
  const at0 = along(c)
  let lo = Math.min(...ends.taps.map(along)) - at0
  let hi = Math.max(...ends.taps.map(along)) - at0
  const cc = cellOf(c)
  const lineCells = (tOff: number, u0: number, u1: number) => {
    const out: number[] = []
    for (let u = Math.round(u0 / STEP); u <= Math.round(u1 / STEP); u++) {
      const q = cellOf({ x: c.x + n.x * tOff + ax.x * u * STEP, y: c.y + n.y * tOff + ax.y * u * STEP })
      if (q.i < 0 || q.j < 0 || q.i >= nx || q.j >= ny) return undefined
      out.push(idx(q.i, q.j))
    }
    return out
  }
  let tRun: number | undefined
  let run: number[] | undefined
  for (let tOff = Math.ceil(Math.max(margin + 1, RUN_OFFSET * half) / STEP) * STEP; tOff <= 20; tOff += STEP) {
    const cells = lineCells(tOff, Math.min(lo, 0), Math.max(hi, 0))
    if (cells && cells.every((k) => !blocked[k])) {
      tRun = tOff
      run = cells
      break
    }
  }
  // No straight across the taps' extent is free (parts right in front of the row): no run, the trunk alone goes
  // on out of the row and the pads tap it or join it by runs of their own.
  if (tRun === undefined || !run) {
    for (let tOff = Math.ceil((margin + 1) / STEP) * STEP; tOff <= 20 && tRun === undefined; tOff += STEP) {
      const cells = lineCells(tOff, 0, 0)
      if (cells && !blocked[cells[0]!]) {
        tRun = tOff
        run = cells
      }
    }
    if (tRun === undefined || !run) return undefined
    lo = 0
    hi = 0
  }
  // Nothing else runs between the row and the run, beside the stub.
  const w = Math.ceil((half + margin) / STEP)
  const sc = cellOf({ x: c.x + n.x * tRun, y: c.y + n.y * tRun })
  for (let j = Math.min(cc.j, sc.j) - (horizontalRow ? 0 : w); j <= Math.max(cc.j, sc.j) + (horizontalRow ? 0 : w); j++)
    for (let i = Math.min(cc.i, sc.i) - (horizontalRow ? w : 0); i <= Math.max(cc.i, sc.i) + (horizontalRow ? w : 0); i++)
      if (i >= 0 && j >= 0 && i < nx && j < ny && idx(i, j) !== idx(sc.i, sc.j) && !run.includes(idx(i, j))) blocked[idx(i, j)] = 1
  const runPt = (u: number) => ({ x: c.x + n.x * tRun! + ax.x * u, y: c.y + n.y * tRun! + ax.y * u })
  let trunkStart = { x: c.x + n.x * (tRun + 3), y: c.y + n.y * (tRun + 3) }
  const runs: Pt[][] = []
  if (lo < -1) runs.push([runPt(Math.round(lo / STEP) * STEP), runPt(0)])
  if (hi > 1) runs.push([runPt(Math.round(hi / STEP) * STEP), runPt(0)])

  // Goals: each tap pad, reached at a free cell within REACH of it. Pads are reported grouped by part.
  const pads = ends.taps.map((p) => ({ x: p.x, y: p.y }))
  const goal = new Int32Array(nx * ny).fill(-1)
  const near = new Float32Array(nx * ny).fill(Infinity)
  pads.forEach((p, pi) => {
    const R = Math.max(REACH, exits.has(pi) ? dist(p, exits.get(pi)!) + STEP * 2 : 0)
    const a = cellOf({ x: p.x - R, y: p.y - R })
    const z = cellOf({ x: p.x + R, y: p.y + R })
    for (let j = Math.max(0, a.j); j <= Math.min(ny - 1, z.j); j++)
      for (let i = Math.max(0, a.i); i <= Math.min(nx - 1, z.i); i++) {
        const k = idx(i, j)
        const d = dist(ptOf(k), p)
        // A pad the planner said where it can leave (its clear exit) is reached there.
        const exit = exits.get(pi)
        if (exit && dist(ptOf(k), exit) > STEP * 1.5) continue
        if (!blocked[k] && (exit || d <= (forced.includes(pi) ? FORCED_REACH : REACH)) && d < near[k]!) {
          goal[k] = pi
          near[k] = d
        }
      }
  })
  const groupsMap = new Map<string, Pt[]>()
  ends.taps.forEach((p) => {
    const k = partOf.get(portOf(p)!) ?? portOf(p)!
    groupsMap.set(k, [...(groupsMap.get(k) ?? []), { x: p.x, y: p.y }])
  })
  const groups = pads
  // Grow the tree: from every tree cell at once, the cheapest path to a group not yet joined; join it; repeat.
  const inTree = new Uint8Array(nx * ny)
  for (const k of run) inTree[k] = 1
  const joined = new Set<number>()
  const paths: Pt[][] = []
  const order: number[] = []
  // Pads near the run tap it.
  const tapsRun = (line: Pt[]) =>
    pads.forEach((p, pi) => {
      if (joined.has(pi) || forced.includes(pi)) return
      for (let q = 0; q + 1 < line.length; q++)
        if (pointSegDist(p, line[q]!, line[q + 1]!) <= taps) {
          joined.add(pi)
          order.push(pi)
          return
        }
    })
  for (const r of runs) tapsRun(r)
  // Spines: straight branches square off the run, down the open channels between parts, the way a designer draws
  // them. Pads within `taps` beside a spine tap it. Picked greedily: the spine that serves the most pads for its length.
  const perp = (p: Pt) => (p.x - c.x) * n.x + (p.y - c.y) * n.y
  const spines: { u: number; s: number }[] = []
  for (;;) {
    let best: { score: number; u: number; s: number; end: number; cover: number[] } | undefined
    for (let ui = Math.round(Math.min(lo, 0) / STEP); ui <= Math.round(Math.max(hi, 0) / STEP); ui++) {
      const u = ui * STEP
      // Beside the trunk the run carries the whole bundle: a spine there is the trunk itself, carried on past the run.
      if (u !== 0 && Math.abs(u) < half + margin) continue
      for (const s of [1, -1]) {
        // Not beside another spine on this side, and not straight across from one on the other (no crossings).
        if (spines.some((sp) => Math.abs(sp.u - u) < (sp.s === s ? 2 * margin + 1 : CROSS))) continue
        // How far the spine is free from the run.
        // and how open it is along the way (prefix sums of the distance to the nearest obstacle, mm).
        let m = 1
        const openSum = [0]
        for (; m * STEP <= 150; m++) {
          const q = cellOf({ x: c.x + n.x * (tRun + s * m * STEP) + ax.x * u, y: c.y + n.y * (tRun + s * m * STEP) + ax.y * u })
          if (q.i < 0 || q.j < 0 || q.i >= nx || q.j >= ny || blocked[idx(q.i, q.j)]) break
          openSum.push(openSum[m - 1]! + Math.min(far[idx(q.i, q.j)]! * STEP, CHANNEL))
        }
        const reach = (m - 1) * STEP
        if (reach < 2) continue
        const cover: number[] = []
        let furthest = 0
        // Pads in the spine's band past where it is blocked: a spine that strands them is a worse channel.
        let stranded = 0
        pads.forEach((p, pi) => {
          if (joined.has(pi) || forced.includes(pi)) return
          const side = Math.abs(along(p) - at0 - u)
          // A pad in line with the spine can't tap it square: it needs room beside the straight for its exit and jog.
          if (side > taps || side < TAP_SIDE) return
          const off = s * (perp(p) - tRun)
          if (off > reach + REACH) stranded++
          if (off < -1 || off > reach + REACH) return
          cover.push(pi)
          furthest = Math.max(furthest, off)
        })
        if (!cover.length) continue
        const end = Math.min(reach, Math.max(2, furthest + 1))
        const cells = Math.max(1, Math.round(end / STEP))
        // A spine down the middle of a channel beats one along its edge: pads either side tap it.
        const score = cover.length - STRANDED * stranded - end / SPINE_LEN_PER_PAD + openSum[Math.min(cells, openSum.length - 1)]! / cells
        if (score > 0 && (!best || score > best.score)) best = { score, u, s, end: Math.round(end / STEP) * STEP, cover }
      }
    }
    if (!best) break
    spines.push({ u: best.u, s: best.s })
    const a = runPt(best.u)
    const z = { x: a.x + n.x * best.s * best.end, y: a.y + n.y * best.s * best.end }
    if (best.u === 0 && best.s === 1) trunkStart = z
    else paths.push([z, a])
    for (const pi of best.cover) {
      joined.add(pi)
      order.push(pi)
    }
    for (let m = 0; m * STEP <= best.end; m++) {
      const q = cellOf({ x: a.x + n.x * best.s * m * STEP, y: a.y + n.y * best.s * m * STEP })
      inTree[idx(q.i, q.j)] = 1
    }
  }
  // A run ends beside its pad, not pointing at it: the pad taps the run's last straight square from one side.
  const besideEnd = (k: number, d: number, p: Pt) => {
    const q = ptOf(k)
    const [dx, dy] = DIRS[d]!
    const ahead = (p.x - q.x) * dx + (p.y - q.y) * dy
    const side = Math.abs((p.x - q.x) * dy - (p.y - q.y) * dx)
    return side >= TAP_SIDE && ahead <= 0.5 ? ahead : undefined
  }
  // How far the run has gone straight into state st (mm), up to `need`.
  const straightBack = (st: number, need: number, prev: Int32Array) => {
    let len = 0
    for (let q = st; q >= 0 && len < need; q = prev[q]!) {
      const p = prev[q]!
      if (p < 0 || (p & 3) !== (st & 3) || inTree[p >> 2]) return len + STEP
      len += STEP
    }
    return len
  }
  const DIRS = [
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1],
  ] as const
  while (joined.size < groups.length) {
    const N = nx * ny * 4
    const cost = new Float64Array(N).fill(Infinity)
    const prev = new Int32Array(N).fill(-1)
    const heap = new Heap()
    for (let k = 0; k < nx * ny; k++)
      if (inTree[k])
        for (let d = 0; d < 4; d++) {
          cost[k * 4 + d] = 0
          heap.push(k * 4 + d, 0)
        }
    let hit = -1
    while (heap.size) {
      const [st, sc0] = heap.pop()
      if (sc0 > cost[st]!) continue
      const k = st >> 2
      const d = st & 3
      const g = goal[k]!
      const ahead = g >= 0 && !joined.has(g) && !inTree[k] ? besideEnd(k, d, pads[g]!) : undefined
      // The pad's foot sits on the last straight, clear of the corner before it.
      if (ahead !== undefined && straightBack(st, -ahead + FOOT, prev) >= -ahead + FOOT) {
        hit = st
        break
      }
      const i = k % nx
      const j = Math.floor(k / nx)
      for (let e = 0; e < 4; e++) {
        if ((e + 2) % 4 === d && !inTree[k]) continue
        const ii = i + DIRS[e]![0]
        const jj = j + DIRS[e]![1]
        if (ii < 0 || jj < 0 || ii >= nx || jj >= ny) continue
        const kk = idx(ii, jj)
        if (blocked[kk]) continue
        const step = STEP * openCost(kk) + (e !== d && !inTree[k] ? BEND : 0)
        const ns = kk * 4 + e
        const nc = sc0 + step
        if (nc < cost[ns]!) {
          cost[ns] = nc
          prev[ns] = st
          heap.push(ns, nc)
        }
      }
    }
    if (hit < 0) return undefined
    // Back to the tree: the cells from the group to the join, group end first.
    const cells: number[] = []
    for (let st = hit; st >= 0; st = prev[st]!) {
      cells.push(st >> 2)
      if (inTree[st >> 2]) break
    }
    for (const k of cells) inTree[k] = 1
    const gi = goal[hit >> 2]!
    joined.add(gi)
    order.push(gi)
    paths.push(removeCollinear(cells.map(ptOf)))
    // Pads the new run passes near tap it: they need no run of their own.
    tapsRun(paths[paths.length - 1]!)
  }
  // The trunk: from just past the run into the row; the runs either side and every drop are branches.
  return { path: [trunkStart, c], branches: [...runs, ...paths], groups: [...groupsMap].map(([key, pads]) => ({ key, pads })) }
}

const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length

function inShape(p: Pt, s: { center: Pt; width: number; height: number; rotation: number; circle: boolean }, margin: number) {
  if (s.circle) return dist(p, s.center) <= Math.min(s.width, s.height) / 2 + margin
  const r = (-s.rotation * Math.PI) / 180
  const dx = p.x - s.center.x
  const dy = p.y - s.center.y
  const lx = dx * Math.cos(r) - dy * Math.sin(r)
  const ly = dx * Math.sin(r) + dy * Math.cos(r)
  const ex = Math.max(0, Math.abs(lx) - s.width / 2)
  const ey = Math.max(0, Math.abs(ly) - s.height / 2)
  return Math.hypot(ex, ey) <= margin
}

/** Two-pass chamfer distance (in cells) from each cell to the nearest blocked one. */
function chamfer(blocked: Uint8Array, nx: number, ny: number): Float32Array {
  const d = new Float32Array(nx * ny)
  const BIG = 1e9
  for (let k = 0; k < d.length; k++) d[k] = blocked[k] ? 0 : BIG
  const D = Math.SQRT2
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i
      let v = d[k]!
      if (i > 0) v = Math.min(v, d[k - 1]! + 1)
      if (j > 0) v = Math.min(v, d[k - nx]! + 1)
      if (i > 0 && j > 0) v = Math.min(v, d[k - nx - 1]! + D)
      if (i < nx - 1 && j > 0) v = Math.min(v, d[k - nx + 1]! + D)
      d[k] = v
    }
  for (let j = ny - 1; j >= 0; j--)
    for (let i = nx - 1; i >= 0; i--) {
      const k = j * nx + i
      let v = d[k]!
      if (i < nx - 1) v = Math.min(v, d[k + 1]! + 1)
      if (j < ny - 1) v = Math.min(v, d[k + nx]! + 1)
      if (i < nx - 1 && j < ny - 1) v = Math.min(v, d[k + nx + 1]! + D)
      if (i > 0 && j < ny - 1) v = Math.min(v, d[k + nx - 1]! + D)
      d[k] = v
    }
  return d
}

/** A binary min-heap of (state, cost). */
class Heap {
  private s: number[] = []
  private c: number[] = []
  get size() {
    return this.s.length
  }
  push(state: number, cost: number) {
    const s = this.s
    const c = this.c
    let i = s.length
    s.push(state)
    c.push(cost)
    while (i > 0) {
      const p = (i - 1) >> 1
      if (c[p]! <= cost) break
      s[i] = s[p]!
      c[i] = c[p]!
      i = p
    }
    s[i] = state
    c[i] = cost
  }
  pop(): [number, number] {
    const s = this.s
    const c = this.c
    const top: [number, number] = [s[0]!, c[0]!]
    const ls = s.pop()!
    const lc = c.pop()!
    if (s.length) {
      let i = 0
      for (;;) {
        const l = 2 * i + 1
        if (l >= s.length) break
        const r = l + 1
        const m = r < s.length && c[r]! < c[l]! ? r : l
        if (c[m]! >= lc) break
        s[i] = s[m]!
        c[i] = c[m]!
        i = m
      }
      s[i] = ls
      c[i] = lc
    }
    return top
  }
}

/**
 * Collect a group of pads at one point, then run one band to the row: the point is where the field says the group's
 * total cost is least (a weighted Fermat point on the heat field):
 *   cost(x) = Σ_i d_i(x)  +  α · m · φ_row(x)
 * d_i = heat distance from pad i (one prefactored query each), φ_row = distance to the row, m = lanes in the group,
 * α < 1 = a band of m lanes is cheaper than m separate strands (same as the same-bus discount).
 * Groups: pads joined while closer than GROUP mm (single linkage). A group only collects if that beats its nets
 * going their own way (Σ φ_row at the pads).
 *   bun probes/heat-field/fermat.ts   → out/fermat-p7.json
 */
import { makeGrid, rasterize, edt, cellAt, astar, ptOf, toPolyline, turnSteps, DIRS, type Pt } from "./field"
import { shapesOf, LAYERS } from "./board"
import { makeHeatSolver } from "./heat-direct"

const out = `${import.meta.dir}/out`
const { srj } = await Bun.file(`${out}/p7.srj.json`).json()
const T0 = performance.now()
const h = 1, pitch = 0.4, trace = 0.2, clearance = 0.15
const alpha = +(process.env.ALPHA ?? 0.5), bendCost = 2
const ROOM = process.env.ROOM !== "0", SHARE = process.env.SHARE !== "0"
// a tap (one line, pad to its group) costs more per mm than a band: it is uncoupled and blocks room beside the band
const TAPW = +(process.env.TAPW ?? 1.5)
// a collecting point keeps this far from the bus's pads (cells nearer are not points)
const PADKEEP = +(process.env.PADKEEP ?? 1.5)
// grid anchored so the row's centre is a cell centre: the trunk's last straight lands square on it
const rowPins: Pt[] = srj.connections.map((cn: any) => cn.pointsToConnect[0])
const rcx = rowPins.reduce((a, p) => a + p.x, 0) / rowPins.length
const offX = (((rcx - h / 2 - srj.bounds.minX) % h) + h) % h
const g = makeGrid({ ...srj.bounds, minX: srj.bounds.minX + offX - h }, h, 1)
const blocked = rasterize(g, shapesOf(srj, LAYERS(srj.layerCount)), trace / 2 + clearance, srj.outline, (srj.minBoardEdgeClearance ?? 0.2) + trace / 2)
const free = new Uint8Array(g.n); for (let k = 0; k < g.n; k++) free[k] = blocked[k] ? 0 : 1
const D = edt(g, blocked)
const c = new Float32Array(g.n)
for (let k = 0; k < g.n; k++) c[k] = 1 + (free[k] ? 2 * Math.max(0, 1 - D[k]! / 1.5) ** 2 : 0)
const near = (p: Pt, r: number) => {
  const outC: number[] = [], R = Math.ceil(r / h), k0 = cellAt(g, p), i0 = k0 % g.nx, j0 = Math.floor(k0 / g.nx)
  for (let dj = -R; dj <= R; dj++) for (let di = -R; di <= R; di++) {
    const i = i0 + di, j = j0 + dj
    if (i >= 0 && j >= 0 && i < g.nx && j < g.ny && Math.hypot(di, dj) * h <= r && free[j * g.nx + i]) outC.push(j * g.nx + i)
  }
  return outC
}
const nets = srj.connections.map((cn: any) => ({ name: cn.name, pad: cn.pointsToConnect[1] as Pt, pin: cn.pointsToConnect[0] as Pt }))
const S = makeHeatSolver({ g, free, c })
const rowCells = nets.flatMap((n: any) => near(n.pin, 1.2))
const phiRow = S.distance(rowCells).phi
// band weight: the first lane costs 1/mm, each extra lane alpha/mm (a band is cheaper than separate strands)
const w = (m: number) => 1 + alpha * (m - 1)
const padCells = nets.map((n: any) => near(n.pad, 1.2))
const dPad = padCells.map((cs: number[]) => S.distance(cs).phi)
let queries = 1 + nets.length
const N = g.n
// Hierarchical: a group is a collecting point with its lanes. Merging A and B finds the point x where
//   w(mA)·dA(x) + w(mB)·dB(x) + w(mA+mB)·φ_row(x)
// is least (dA, dB = field distance from each group's point: one query per new group). A merge is kept while it
// saves cost against A and B each running their own band to the row. Singletons are the pads themselves.
const padMaskF = new Uint8Array(g.n); for (const n of nets) padMaskF[cellAt(g, n.pad)] = 1
const padDist = edt(g, padMaskF)
interface Grp { id: number; members: number[]; point: number; lanes: number; sub: number; score: number; dist: Float64Array; children: number[] }
const all: Grp[] = []
const fin = (a: Float64Array) => Float64Array.from(a, (v) => (Number.isFinite(v) ? v : 1e9))
let live: Grp[] = nets.map((_: any, i: number) => {
  const pc = padCells[i]!
  const point = pc.reduce((b: number, k: number) => (phiRow[k]! < phiRow[b]! ? k : b), pc[0]!)
  const G: Grp = { id: all.length, members: [i], point, lanes: 1, sub: 0, score: TAPW * phiRow[point]!, dist: fin(dPad[i]!), children: [] }
  all.push(G); return G
})
const pairCache = new Map<string, { score: number; best: number; join: number }>()
const merges: { a: number; b: number; saving: number }[] = []
const ONE = process.env.ONE !== "0"
let saving = true
for (;;) {
  let bp: [Grp, Grp] | undefined, bestSave = saving ? 1e-6 : Infinity, br: any, lp: [Grp, Grp] | undefined, bestLoss = -Infinity, lr: any
  for (let x = 0; x < live.length; x++) for (let y = x + 1; y < live.length; y++) {
    const A = live[x]!, B = live[y]!, kk = `${A.id},${B.id}`
    let r = pairCache.get(kk)
    if (!r) {
      const wa = A.children.length ? w(A.lanes) : TAPW, wb = B.children.length ? w(B.lanes) : TAPW, wm = w(A.lanes + B.lanes)
      // a collecting point needs room for the band that leaves it
      const need = ROOM ? ((A.lanes + B.lanes - 1) * pitch) / 2 : 0
      let best = -1, v = Infinity
      for (let k = 0; k < N; k++) {
        if (!free[k] || D[k]! < need || padDist[k]! < PADKEEP) continue
        const c2 = wa * A.dist[k]! + wb * B.dist[k]! + wm * phiRow[k]!
        if (c2 < v) { v = c2; best = k }
      }
      r = { score: A.sub + B.sub + v, best, join: v - wm * phiRow[best]! }
      pairCache.set(kk, r)
    }
    const save = A.score + B.score - r.score
    if (save > bestSave) { bestSave = save; bp = [A, B]; br = r }
    // a tap tree has one trunk: once no merge saves, the least costly merge still joins the last roots
    if (!saving && save > bestLoss) { bestLoss = save; lp = [A, B]; lr = r }
  }
  if (!bp && !saving && lp) { bp = lp; br = lr; bestSave = bestLoss }
  if (!bp && saving && ONE && live.length > 1) { saving = false; continue }
  if (!bp) break
  const [A, B] = bp
  queries++
  const M: Grp = { id: all.length, members: [...A.members, ...B.members], point: br.best, lanes: A.lanes + B.lanes, sub: A.sub + B.sub + br.join, score: br.score, dist: fin(S.distance([br.best]).phi), children: [A.id, B.id] }
  all.push(M)
  merges.push({ a: A.id, b: B.id, saving: +bestSave.toFixed(1) })
  live = live.filter((g2) => g2 !== A && g2 !== B)
  live.push(M)
}
console.error(`merges ${merges.length}, roots: ${live.map((r) => r.lanes).join(", ")}`)
// route the tree: each node's band from its point to its parent's point (roots to the row), lanes = its members
const parentOf = new Map<number, Grp>()
for (const G of all) for (const ch of G.children) parentOf.set(ch, G)
const occ = new Int16Array(g.n)
const edges: { lanes: number; nodes: number[]; tap: boolean }[] = []
const routeTo = (starts: number[], goals: number[], hval: Float64Array) => {
  const goal = new Uint8Array(g.n); for (const k of goals) goal[k] = 1
  // cells an earlier band uses are cheaper (bands share a channel instead of running side by side)
  const cn = new Float32Array(g.n)
  for (let k = 0; k < g.n; k++) cn[k] = SHARE && occ[k]! > 0 ? Math.max(0.3, c[k]! - alpha) : c[k]!
  const hs = SHARE ? 1 - alpha : 1
  const hv = new Float64Array(hval.length); for (let k = 0; k < hv.length; k++) hv[k] = hval[k]! * hs
  const res = astar({ g, pass: free, c: cn, starts, goal: (n) => goal[n] === 1, hval: hv, bend45: bendCost / 2, bend90: bendCost })
  if (res) for (const n of res.nodes) occ[n] = 1
  return res?.nodes
}
const usedIds = new Set<number>()
const edgeOf = new Map<number, number[]>()
const walk = (G: Grp) => {
  if (usedIds.has(G.id)) return
  usedIds.add(G.id)
  const P = parentOf.get(G.id)
  const starts = G.children.length ? [G.point] : padCells[G.members[0]!]!
  const nodes = P ? routeTo(starts, [P.point], P.dist) : routeTo(starts, rowCells, phiRow)
  if (nodes) { edges.push({ lanes: G.lanes, nodes, tap: !G.children.length }); edgeOf.set(G.id, nodes) }
  for (const ch of G.children) walk(all[ch]!)
}
for (const r of live) walk(r)
const ms = Math.round(performance.now() - T0)
const poly = (nodes: number[]) => toPolyline(g, nodes).map((q) => ({ x: +q.x.toFixed(2), y: +q.y.toFixed(2) }))
await Bun.write(`${out}/fermat-tree-p7.json`, JSON.stringify({
  ms, factorMs: Math.round(S.factorMs), queries, alpha, merges,
  points: all.filter((G) => G.children.length).map((G) => ({ ...ptOf(g, G.point), lanes: G.lanes })),
  edges: edges.map((e) => ({ lanes: e.lanes, tap: e.tap, pts: poly(e.nodes) })),
  roots: live.map((r) => ({ lanes: r.lanes, members: r.members })),
}))
console.log(JSON.stringify({ ms, factorMs: Math.round(S.factorMs), queries, merges: merges.length, roots: live.map((r) => r.lanes), tapMm: Math.round(edges.filter((e) => e.tap).reduce((s, e) => s + e.nodes.length, 0) * h) }))

// ---- the tree as a guide our router reads: one trunk square into the row, branches landing on straights ----
{
  const rc = { x: rcx, y: rowPins.reduce((a, p) => a + p.y, 0) / rowPins.length }
  const tc = { x: nets.reduce((a: number, n: any) => a + n.pad.x, 0) / nets.length, y: nets.reduce((a: number, n: any) => a + n.pad.y, 0) / nets.length }
  const nrm = { x: 0, y: Math.sign(tc.y - rc.y) || -1 }
  const half = (nets.length * pitch) / 2
  let stub = Math.max(half * 0.7, 2)
  let Sc = cellAt(g, { x: rc.x, y: rc.y + nrm.y * stub })
  while (!free[Sc] && stub < half * 3) { stub += h; Sc = cellAt(g, { x: rc.x, y: rc.y + nrm.y * stub }) }
  const intoRow = DIRS.findIndex(([dx, dy]) => dx === 0 && dy === -nrm.y)
  const finalRun = Math.ceil(half / h)
  const runCells: number[] = []
  for (let q = finalRun; q >= 0; q--) runCells.push(cellAt(g, { x: rc.x, y: rc.y + nrm.y * (stub + q * h) }))
  const Sfar = runCells[0]!
  const bandDir = new Int8Array(g.n).fill(-1)
  const joinOk = new Uint8Array(g.n)
  const occ2 = new Int16Array(g.n)
  const marked: { nodes: number[]; dirs: number[] }[] = []
  const rebuild = () => {
    occ2.fill(0); joinOk.fill(0); bandDir.fill(-1)
    for (const m of marked) markBand(m.nodes, m.dirs, false)
  }
  const markBand = (nodes: number[], dirs: number[], record = true) => {
    if (record) marked.push({ nodes, dirs })
    // a cell already on a line stays that line's (the new line only ends there: its join); the join cell and its
    // neighbours take no further joins
    const end = nodes.at(-1)!
    if (occ2[end]) { const [ei, ej] = ij(end); for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) joinOk[(ej + dj) * g.nx + ei + di] = 0 }
    for (let q = 0; q < nodes.length; q++) { if (occ2[nodes[q]!]) continue; occ2[nodes[q]!] = 1; bandDir[nodes[q]!] = dirs[q]! }
    // joins only on straights, clear of the band's ends and corners (2 cells each side)
    for (let q = 2; q < nodes.length - 2; q++) {
      if (bandDir[nodes[q]!] !== dirs[q]) continue
      let ok = true
      for (let r = q - 2; r <= q + 2; r++) if (dirs[r] !== dirs[q]) ok = false
      if (ok) joinOk[nodes[q]!] = 1
    }
  }
  const band = (starts: number[], goal: (n: number, d: number) => boolean, hval: Float64Array) => {
    const cn = new Float32Array(g.n)
    for (let k = 0; k < g.n; k++) cn[k] = occ2[k]! > 0 ? Math.max(0.3, c[k]! - alpha) : c[k]!
    const hv = Float64Array.from(hval, (v) => v * (1 - alpha))
    return astar({ g, pass: free, c: cn, starts, goal, hval: hv, bend45: bendCost / 2, bend90: bendCost })
  }
  // guide bands pay more per bend than plan bands: a guide is a few long 45° straights, not every step of the plan
  const GB = +(process.env.GBEND ?? 6)
  // a guide line never runs along or across another: it may only end on one (a join), so other lines' cells pass
  // only where a join is allowed
  // and a line of m lanes keeps half its band's width (plus a tap's room) off obstacles
  const HALO = process.env.HALO !== "0"
  let curLanes = 1
  const gpass = (extra: number[] = []) => {
    const need = HALO ? Math.min(+(process.env.HALOCAP ?? 3), (curLanes * pitch) / 2 + 0.5) : 0
    const m = new Uint8Array(g.n)
    for (let k = 0; k < g.n; k++) m[k] = free[k] && D[k]! >= need && padDist[k]! >= PADKEEP && (!occ2[k] || joinOk[k]) ? 1 : 0
    for (const k of extra) m[k] = free[k]!
    return m
  }
  const band2 = (starts: number[], goal: (n: number, d: number) => boolean, hval: Float64Array) => {
    const cn = new Float32Array(g.n)
    for (let k = 0; k < g.n; k++) cn[k] = c[k]!
    return astar({ g, pass: gpass(starts), c: cn, starts, goal, hval: Float64Array.from(hval, (v) => v * (1 - alpha)), bend45: GB / 2, bend90: GB })
  }
  const phiS = S.distance([Sfar]).phi
  const SIMPLIFY = process.env.SIMPLIFY !== "0"
  // a band as few long 45° straights: from each vertex, reach the farthest later cell of the band by one straight
  // or one 45° elbow whose legs are both at least MINSEG long, over free cells only
  const MINSEG = +(process.env.MINSEG ?? 3)
  const ij = (k: number) => [k % g.nx, Math.floor(k / g.nx)] as const
  const dirOf = (dx: number, dy: number) => DIRS.findIndex(([a, b]) => a === Math.sign(dx) && b === Math.sign(dy))
  let simplifyEnd = -1
  const walkCells = (k0: number, dx: number, dy: number, steps: number): number[] | undefined => {
    const [i0, j0] = ij(k0), sx = Math.sign(dx), sy = Math.sign(dy), outc: number[] = []
    for (let q = 1; q <= steps; q++) {
      const i = i0 + sx * q, j = j0 + sy * q, k = j * g.nx + i
      if (!free[k] || (occ2[k] && k !== simplifyEnd)) return undefined
      if (sx && sy && (!free[j * g.nx + i - sx] || !free[(j - sy) * g.nx + i])) return undefined
      outc.push(k)
    }
    return outc
  }
  // altEnds: other cells of the same parent line where the join may land instead (so its last leg can be long)
  const simplify = (nodes: number[], endDir = -1, endLen = 0, altEnds: number[] = []): { nodes: number[]; dirs: number[] } => {
    const last = nodes.length - 1
    const on: number[] = [nodes[0]!], od: number[] = []
    let i = 0
    const legsTo = (from: number, to: number) => {
      const [ai, aj] = ij(from), [bi, bj] = ij(to)
      const dx = bi - ai, dy = bj - aj, adx = Math.abs(dx), ady = Math.abs(dy)
      const legs: [number, number, number][][] = []
      if (dx === 0 && dy === 0) return legs
      if (dx === 0 || dy === 0 || adx === ady) legs.push([[dx, dy, Math.max(adx, ady)]])
      else {
        const dg = Math.min(adx, ady), st = Math.max(adx, ady) - dg
        const D1: [number, number, number] = [Math.sign(dx), Math.sign(dy), dg]
        const S1: [number, number, number] = adx > ady ? [Math.sign(dx), 0, st] : [0, Math.sign(dy), st]
        if (dg * h * Math.SQRT2 >= MINSEG && st * h >= MINSEG) legs.push([D1, S1], [S1, D1])
      }
      return legs
    }
    while (i < last) {
      let took = false
      for (let j = last; j > i && !took; j--) {
        const targets = j === last ? [nodes[j]!, ...altEnds] : [nodes[j]!]
        for (const tgt of targets) {
          if (took) break
          simplifyEnd = tgt
          for (const L of legsTo(nodes[i]!, tgt)) {
            let cur = nodes[i]!, cells: number[] = [], dirs: number[] = [], ok = true
            for (const [sx, sy, n] of L) {
              const w2 = walkCells(cur, sx, sy, n)
              if (!w2) { ok = false; break }
              cells.push(...w2); dirs.push(...w2.map(() => dirOf(sx, sy))); cur = w2.at(-1)!
            }
            // the leg into the old band's next part must not turn more than 90°
            if (ok && od.length && turnSteps(od.at(-1)!, dirs[0]!) > 2) ok = false
            // a join onto another line: 45-90° to it, heading the same way, last leg long enough for its corner
            if (ok && j === last && occ2[tgt] && bandDir[tgt]! >= 0) {
              const t = turnSteps(dirs.at(-1)!, bandDir[tgt]!)
              const lastLeg = L.at(-1)!, legMm = lastLeg[2] * h * (lastLeg[0] && lastLeg[1] ? Math.SQRT2 : 1)
              if (t < 1 || t > 2 || (legMm < MINSEG && tgt !== nodes[j])) ok = false
            }
            // a fixed ending (the trunk's run square into the row) keeps its direction and length
            if (ok && endDir >= 0 && j >= last - endLen) {
              let run = 0
              for (let q = dirs.length - 1; q >= 0 && dirs[q] === endDir; q--) run++
              if (run < Math.min(endLen, j - i) || dirs.at(-1) !== endDir) ok = false
            }
            if (!ok) continue
            on.push(...cells); od.push(...dirs); i = j; took = true; break
          }
        }
      }
      if (!took) { // keep the plan's own step
        const [ai, aj] = ij(nodes[i]!), [bi, bj] = ij(nodes[i + 1]!)
        on.push(nodes[i + 1]!); od.push(dirOf(bi - ai, bj - aj)); i++
      }
    }
    return { nodes: on, dirs: [od[0] ?? 0, ...od] }
  }
  // a tap reaches a straight of the guide (not a corner) and its way in runs ~15% over the straight-line distance
  const REACH = (+(process.env.MAXU ?? 14) - 1) / 1.15
  let path: Pt[] | undefined
  const branches: Pt[][] = []
  const failed: string[] = []
  const kept: { lanes: number; members: number }[] = []
  // heavy paths: from each chain head (the root, or a lighter child) follow the child with most lanes down to the
  // deepest collecting point. One chain = one guide line: the tree's own bands (each point to its parent's point)
  // laid end to end, then the head joins its parent's line on a straight. The free end is trimmed back while every
  // pad of the chain stays within tap reach of the guide.
  const heavy = (G: Grp) => G.children.map((c2) => all[c2]!).filter((c2) => c2.children.length).sort((a, b) => b.lanes - a.lanes)[0]
  const chainOf = (T: Grp) => { const ch = [T]; for (let x = heavy(T); x; x = heavy(x)) ch.push(x); return ch }
  const pad2 = (k: number, i: number) => { const [a1, b1] = ij(k), p = nets[i].pad; const q = ptOf(g, k); return Math.hypot(q.x - p.x, q.y - p.y) }
  const trimEnd = (nodes: number[], members: number[]) => {
    // nodes run free end -> join; drop free-end cells while every member pad is within REACH of guide or the rest
    const dG = edt(g, joinOk)
    let s0 = 0
    for (; s0 < nodes.length - 3; s0++) {
      const rest = nodes.slice(s0 + 1)
      const ok = members.every((i) => dG[cellAt(g, nets[i].pad)]! <= REACH || rest.some((k) => pad2(k, i) <= REACH))
      if (!ok) break
    }
    return nodes.slice(s0)
  }
  // one line through the chain's points, deepest first, never turning more than 90° (direction carried across points)
  const routeChain = (ch: Grp[], goal: (n: number, d: number) => boolean) => {
    // the root's own point is where everything meets the run into the row: the trunk's run stands for it
    const wps = (path && parentOf.has(ch[0]!.id) ? ch : ch.slice(1)).map((x) => x.point).reverse()
    let nodes: number[] = [wps[0]!], dirs: number[] = [], state: number | undefined
    const leg = (g2: (n: number, d: number) => boolean, hv: Float64Array) => {
      const cn = new Float32Array(g.n)
      for (let k = 0; k < g.n; k++) cn[k] = c[k]!
      return astar({ g, pass: gpass([nodes.at(-1)!, ...wps]), c: cn, starts: state === undefined ? [nodes.at(-1)!] : [], startStates: state === undefined ? [] : [state], goal: g2, hval: Float64Array.from(hv, (v) => v * (1 - alpha)), bend45: GB / 2, bend90: GB })
    }
    for (const [q, wp] of wps.entries()) {
      if (q === 0) continue
      if (wp === nodes.at(-1)) continue
      const r = leg((n) => n === wp, all.find((x) => x.point === wp)!.dist)
      if (!r) return undefined
      nodes.push(...r.nodes.slice(1)); dirs.push(...(dirs.length ? r.dirs.slice(1) : r.dirs)); state = r.nodes.at(-1)! * 8 + r.dirs.at(-1)!
    }
    const r = leg(goal, phiS)
    if (!r) return undefined
    nodes.push(...r.nodes.slice(1)); dirs.push(...(dirs.length ? r.dirs.slice(1) : r.dirs))
    const outn: number[] = []
    for (const k of nodes) { const at = outn.indexOf(k); if (at >= 0) outn.length = at; outn.push(k) }
    return outn
  }
  const sharp = (nodes: number[]) => {
    for (let q = 2; q < nodes.length; q++) {
      const [a1, b1] = ij(nodes[q - 2]!), [a2, b2] = ij(nodes[q - 1]!), [a3, b3] = ij(nodes[q]!)
      if (turnSteps(dirOf(a2 - a1, b2 - b1), dirOf(a3 - a2, b3 - b2)) > 2) return true
    }
    return false
  }
  const queue: Grp[] = [[...live].sort((a, b) => b.lanes - a.lanes)[0]!]
  for (const r of live) if (r !== queue[0]) queue.push(r)
  const lineOf = new Map<number, Set<number>>()
  let trunkCells: Set<number> | undefined
  const joinOn = (cells: Set<number> | undefined) => (n: number, d: number) =>
    joinOk[n] === 1 && (!cells || cells.has(n)) && bandDir[n]! >= 0 && turnSteps(d, bandDir[n]!) >= 1 && turnSteps(d, bandDir[n]!) <= 2
  const lineCellsAt = (k: number) => { if (trunkCells?.has(k)) return trunkCells; for (const v of lineOf.values()) if (v.has(k)) return v; return undefined }
  const stitch = (a: number[], b: number[]) => (a.at(-1) === b[0] ? [...a, ...b.slice(1)] : [...a, ...b])
  // STRAIGHT trunk (default): one straight square into the row, as long as the board lets it run; every line of the
  // tree, the root's included, joins it. Its far end is trimmed to the last join afterwards.
  const STRAIGHT = process.env.TRUNK !== "chain"
  const spine: number[] = []
  if (STRAIGHT) {
    for (let q = 0; q < 120; q++) {
      const k = cellAt(g, { x: rc.x, y: rc.y + nrm.y * (stub + q * h) })
      if (!free[k]) break
      spine.push(k)
    }
    spine.reverse()
    markBand(spine, spine.map(() => intoRow))
    trunkCells = new Set(spine)
    path = [] // filled after the branches, once the far end is known
  }
  const EXTEND = process.env.EXTEND !== "0"
  const lines: { mark: { nodes: number[]; dirs: number[] }; bi: number; set: Set<number> }[] = []
  const reverseDir = (d: number) => (d + 4) % 8
  // a stretch crosses no line and keeps the pad keep-out (it ends in free room, not on a line)
  const spass = (n0: number) => { const m = gpass([n0]); for (let k = 0; k < g.n; k++) if (occ2[k] && k !== n0) m[k] = 0; return m }
  const stretchOver = (pads: number[]) => {
    const left = new Set(pads)
    while (left.size) {
      const dG = edt(g, joinOk)
      // the farthest uncovered pad first
      const i = [...left].sort((a, b) => dG[cellAt(g, nets[b].pad)]! - dG[cellAt(g, nets[a].pad)]!)[0]!
      if (dG[cellAt(g, nets[i].pad)]! <= REACH) { left.delete(i); continue }
      const over = dG[cellAt(g, nets[i].pad)]! - REACH
      let best: { L: (typeof lines)[number]; ext: number[]; cost: number } | undefined
      curLanes = 1
      for (const L of lines) {
        const n0 = L.mark.nodes[0]!
        const r = astar({ g, pass: spass(n0), c, starts: [], startStates: [n0 * 8 + reverseDir(L.mark.dirs[0]!)], goal: (n) => pad2(n, i) <= REACH * 0.8 && padDist[n]! >= PADKEEP, bend45: GB / 2, bend90: GB, maxExpand: 2e5 })
        if (!r) continue
        const cost = r.nodes.length * h
        // a stretch is worth it while it is not much longer than the gap a new line would have to close
        if (cost > 1.5 * over + 6) continue
        if (!best || cost < best.cost) best = { L, ext: r.nodes, cost }
      }
      if (!best) return false
      const { L, ext } = best
      const at = marked.indexOf(L.mark)
      marked.splice(at, 1); rebuild()
      // only the new stretch is straightened: the line's own cells stay put (other lines may join them)
      const head = ext.slice().reverse()
      const dirsOf2 = (ns: number[]) => { const dd = ns.map((k, q) => (q ? dirOf(ij(k)[0] - ij(ns[q - 1]!)[0], ij(k)[1] - ij(ns[q - 1]!)[1]) : 0)); dd[0] = dd[1] ?? 0; return dd }
      let hs = SIMPLIFY ? simplify(head) : { nodes: head, dirs: dirsOf2(head) }
      const whole0 = [...hs.nodes.slice(0, -1), ...L.mark.nodes]
      if (sharp(whole0)) hs = { nodes: head, dirs: dirsOf2(head) }
      const whole = [...hs.nodes.slice(0, -1), ...L.mark.nodes]
      const sm = { nodes: whole, dirs: [...hs.dirs.slice(0, -1), ...L.mark.dirs] }
      L.mark = { nodes: sm.nodes, dirs: sm.dirs }
      marked.splice(at, 0, L.mark); rebuild()
      for (const k of sm.nodes) L.set.add(k)
      branches[L.bi] = toPolyline(g, sm.nodes).map((q) => ({ x: +q.x.toFixed(3), y: +q.y.toFixed(3) }))
      stretched++
      left.delete(i)
    }
    return true
  }
  let stretched = 0
  while (queue.length) {
    const T = queue.shift()!
    const ch = chainOf(T)
    curLanes = T.lanes
    const members = T.members
    const dG0 = edt(g, joinOk)
    const i68 = nets.findIndex((n: any) => n.name === "source_trace_68")
    if (process.env.DBG && members.includes(i68)) console.log("chain with 68", T.lanes, ch.map((x) => x.lanes), "dG0", dG0[cellAt(g, nets[i68].pad)], !!path)
    if (path && !members.some((i) => dG0[cellAt(g, nets[i].pad)]! > REACH)) continue
    // first try to stretch a line already drawn over the far pads; a new line only for what that can't cover
    if (path && EXTEND) {
      const farPads = members.filter((i) => dG0[cellAt(g, nets[i].pad)]! > REACH)
      if (stretchOver(farPads)) continue
    }
    let full: number[] | undefined, runTail: number[] = []
    if (!path) {
      // the trunk lands on the far half of the final run into the row, turning at most 90° onto it
      const runIdx = new Map(runCells.map((k, q) => [k, q]))
      const lastOk = Math.floor((runCells.length - 1) / 2)
      full = routeChain(ch, (n, d) => (runIdx.get(n) ?? 99) <= lastOk && turnSteps(d, intoRow) <= 2 && !(turnSteps(d, intoRow) === 0 && runIdx.get(n)! > 0))
      if (full) { const q = runIdx.get(full.at(-1)!)!; runTail = runCells.slice(q + 1) }
    }
    else {
      const P = parentOf.get(T.id)
      const ride = P ? lineOf.get(P.id) : trunkCells
      full = routeChain(ch, joinOn(ride)) ?? routeChain(ch, joinOn(undefined))
      // where the band's full width does not fit, the line keeps only a tap's room off obstacles
      if (!full) { curLanes = 1; full = routeChain(ch, joinOn(ride)) ?? routeChain(ch, joinOn(undefined)) }
    }
    if (!full) { failed.push(`${path ? "branch" : "trunk"} from group of ${T.lanes}`); continue }
    const dirsOf = (ns: number[]) => { const dd = ns.map((k, q) => (q ? dirOf(ij(k)[0] - ij(ns[q - 1]!)[0], ij(k)[1] - ij(ns[q - 1]!)[1]) : 0)); dd[0] = dd[1] ?? 0; return dd }
    let sm: { nodes: number[]; dirs: number[] }
    if (!path) {
      const whole = [...full, ...runTail]
      sm = SIMPLIFY ? simplify(whole, intoRow, runTail.length + 1) : { nodes: whole, dirs: dirsOf(whole) }
      if (sharp(sm.nodes)) sm = { nodes: whole, dirs: dirsOf(whole) }
      runTail = []
    } else {
      const endK = full.at(-1)!, [ei, ej] = ij(endK)
      const alt = [...(lineCellsAt(endK) ?? [])].filter((k) => k !== endK && joinOk[k] && Math.hypot(ij(k)[0] - ei, ij(k)[1] - ej) <= 10)
        .sort((a, b) => Math.hypot(ij(a)[0] - ei, ij(a)[1] - ej) - Math.hypot(ij(b)[0] - ei, ij(b)[1] - ej))
      sm = SIMPLIFY ? simplify(full, -1, 0, alt) : { nodes: full, dirs: dirsOf(full) }
      if (sharp(sm.nodes)) sm = { nodes: full, dirs: dirsOf(full) }
    }
    {
      // trim the free end of the straightened line while every pad still reaches a straight (2 cells clear of a corner)
      const dG = edt(g, joinOk)
      const st = sm.nodes.map((_, q) => { for (let r = q - 2; r <= q + 2; r++) if (r < 0 || r >= sm.dirs.length || sm.dirs[r] !== sm.dirs[q]) return false; return true })
      let s0 = 0
      for (; s0 < sm.nodes.length - 4; s0++) {
        const ok = members.every((i) => dG[cellAt(g, nets[i].pad)]! <= REACH || sm.nodes.some((k, q) => q > s0 + 2 && st[q] && pad2(k, i) <= REACH))
        if (!ok) break
      }
      sm = { nodes: sm.nodes.slice(s0), dirs: sm.dirs.slice(s0) }
    }
    if (!path) {
      const nodes = [...sm.nodes, ...runTail], dirs = [...sm.dirs, ...runTail.map(() => intoRow)]
      markBand(nodes, dirs)
      trunkCells = new Set(nodes)
      path = [...toPolyline(g, nodes).map((q) => ({ x: +q.x.toFixed(3), y: +q.y.toFixed(3) })), { x: +rc.x.toFixed(3), y: +rc.y.toFixed(3) }]
    } else {
      markBand(sm.nodes, sm.dirs)
      branches.push(toPolyline(g, sm.nodes).map((q) => ({ x: +q.x.toFixed(3), y: +q.y.toFixed(3) })))
    }
    kept.push({ lanes: T.lanes, members: members.length })
    const mine = new Set(sm.nodes)
    if (path && branches.length) lines.push({ mark: marked.at(-1)!, bi: branches.length - 1, set: mine })
    for (const x of ch) lineOf.set(x.id, mine)
    // light children of every point on this chain start chains of their own, biggest first
    const light = ch.flatMap((x) => x.children.map((c2) => all[c2]!).filter((c2) => c2.children.length && !ch.includes(c2)))
    queue.push(...light.sort((a, b) => b.lanes - a.lanes))
  }
  console.error(`kept groups: ${kept.map((k) => k.lanes).join(", ")}; stretched ${stretched}`)
  if (STRAIGHT) {
    // the trunk runs from the farthest cell a line joins (plus room for the join's corner) to the row
    const ends = new Set(branches.map((b) => cellAt(g, b.at(-1)!)))
    let far = spine.findIndex((k) => ends.has(k))
    // past the farthest join the trunk runs on by its own half width, so a 45° join meets its lanes on it
    far = Math.max(0, far < 0 ? spine.length - finalRun - 1 : far - 2 - finalRun)
    const keep = spine.slice(far)
    const sm0 = marked.find((m) => m.nodes === spine)!
    sm0.nodes = keep; sm0.dirs = keep.map(() => intoRow); rebuild()
    path = [...toPolyline(g, keep).map((q) => ({ x: +q.x.toFixed(3), y: +q.y.toFixed(3) })), { x: +rc.x.toFixed(3), y: +rc.y.toFixed(3) }]
  }
  // the router's own hints: a pad it could not tap gets a one-lane branch through the clear exit it named
  const forced: { name: string; x: number; y: number }[] = await Bun.file(`${out}/field-forced.json`).exists() ? await Bun.file(`${out}/field-forced.json`).json() : []
  curLanes = 1
  for (const f of forced) {
    // a straight through the exit, square to pad -> exit, so the pad's foot lands mid-straight
    const net = nets.find((n: any) => n.name === f.name)!
    const ex = f.x - net.pad.x, ey = f.y - net.pad.y, el = Math.hypot(ex, ey) || 1
    let res: any
    for (let d = 0; d < 8 && !res; d++) {
      const [dx, dy] = DIRS[d]!, L = Math.hypot(dx, dy)
      if (Math.abs((dx * ex + dy * ey) / (L * el)) > 0.3) continue
      const pre: number[] = []
      let ok = true
      for (let q = -3; q <= 2; q++) { const k = cellAt(g, { x: f.x + (dx / L) * q * h, y: f.y + (dy / L) * q * h }); if (!free[k]) { ok = false; break } if (pre.at(-1) !== k) pre.push(k) }
      if (!ok) continue
      const cn = new Float32Array(g.n); for (let k = 0; k < g.n; k++) cn[k] = occ2[k]! > 0 ? Math.max(0.3, c[k]! - alpha) : c[k]!
      const r2 = astar({ g, pass: gpass(pre), c: cn, starts: [], startStates: [pre.at(-1)! * 8 + d], goal: (nn, dd) => joinOk[nn] === 1 && bandDir[nn]! >= 0 && turnSteps(dd, bandDir[nn]!) >= 1 && turnSteps(dd, bandDir[nn]!) <= 2, hval: Float64Array.from(phiS, (v) => v * (1 - alpha)), bend45: bendCost / 2, bend90: bendCost })
      if (r2) res = { nodes: [...pre.slice(0, -1), ...r2.nodes], dirs: [...pre.slice(0, -1).map(() => d), ...r2.dirs] }
    }
    if (!res) { failed.push(`forced branch for ${f.name}`); continue }
    markBand(res.nodes, res.dirs)
    branches.push(toPolyline(g, res.nodes).map((q) => ({ x: +q.x.toFixed(3), y: +q.y.toFixed(3) })))
  }
  // a tap longer than the bus's uncoupled reach becomes a one-lane branch of its own, from the pad
  const MAXU = +(process.env.MAXU ?? 14)
  for (let pass2 = 0; pass2 < 12; pass2++) {
    const dG = edt(g, joinOk)
    for (const [i, n] of nets.entries()) {
      if (dG[cellAt(g, n.pad)]! <= REACH) continue
      if (EXTEND && stretchOver([i])) break
      const res = band2(padCells[i]!, (nn, d) => joinOk[nn] === 1 && bandDir[nn]! >= 0 && turnSteps(d, bandDir[nn]!) >= 1 && turnSteps(d, bandDir[nn]!) <= 2, phiS)
      if (!res) { failed.push(`tap branch for ${n.name}`); continue }
      markBand(res.nodes, res.dirs)
      branches.push(toPolyline(g, res.nodes).map((q) => ({ x: +q.x.toFixed(3), y: +q.y.toFixed(3) })))
      break
    }
  }
  await Bun.write(`${out}/field-guide-p7.json`, JSON.stringify({ path, branches, failed }, null, 1))
  console.log(JSON.stringify({ guide: { trunkPts: path?.length, branches: branches.length, failed } }))
}
if (process.env.DBG) {
  const G2 = await Bun.file(`${out}/field-guide-p7.json`).json()
  const p = { x: -63.78, y: 26.25 }
  let best = 1e9, bp: any
  for (const [bi, b] of [G2.path, ...G2.branches].entries()) for (let q = 0; q + 1 < b.length; q++) {
    const a = b[q], c2 = b[q + 1], vx = c2.x - a.x, vy = c2.y - a.y, L = vx * vx + vy * vy
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / L))
    const d = Math.hypot(a.x + t * vx - p.x, a.y + t * vy - p.y)
    if (d < best) { best = d; bp = { bi, a, c2 } }
  }
  console.log("nearest", best.toFixed(2), JSON.stringify(bp))
}

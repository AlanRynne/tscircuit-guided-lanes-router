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
import { makeGrid, rasterize, edt, cellAt, astar, ptOf, type Pt } from "./field"
import { shapesOf, LAYERS } from "./board"
import { makeHeatSolver } from "./heat-direct"
import { guideTree } from "./plan2"

const out = `${import.meta.dir}/out`
const { srj } = await Bun.file(`${out}/p7.srj.json`).json()
const T0 = performance.now()
const h = 1, pitch = 0.4, trace = 0.2, clearance = 0.15
const alpha = +(process.env.ALPHA ?? 0.5), GROUP = +(process.env.GROUP ?? 30), bendCost = 2
const g = makeGrid(srj.bounds, h, 1)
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
// groups by single linkage
const parent = nets.map((_: any, i: number) => i)
const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])))
for (let a = 0; a < nets.length; a++) for (let b = a + 1; b < nets.length; b++)
  if (Math.hypot(nets[a].pad.x - nets[b].pad.x, nets[a].pad.y - nets[b].pad.y) < GROUP) parent[find(a)] = find(b)
const groups = new Map<number, number[]>()
nets.forEach((_: any, i: number) => { const r = find(i); groups.set(r, [...(groups.get(r) ?? []), i]) })
const result: any[] = []
let queries = 0
for (const members of groups.values()) {
  const m = members.length
  const dist = members.map((i) => { queries++; return S.distance(near(nets[i].pad, 1.2)).phi })
  let best = -1, bestCost = Infinity
  for (let k = 0; k < g.n; k++) {
    if (!free[k] || !Number.isFinite(phiRow[k]!)) continue
    let s = alpha * m * phiRow[k]!
    for (const d of dist) { s += d[k]!; if (s >= bestCost) break }
    if (s < bestCost) { bestCost = s; best = k }
  }
  const alone = members.reduce((s, i) => s + Math.min(...near(nets[i].pad, 1.2).map((k) => phiRow[k]!)), 0)
  result.push({ members, at: ptOf(g, best), cost: +bestCost.toFixed(1), alone: +alone.toFixed(1), collects: bestCost < alone, best })
}
// paths: band from each collecting point to the row, each pad to its group's point (sharing is cheaper: they bundle)
const paths: (number[] | undefined)[] = []
const occ = new Int16Array(g.n)
const route = (starts: number[], goals: number[], hval?: Float64Array) => {
  const goal = new Uint8Array(g.n); for (const k of goals) goal[k] = 1
  const cn = new Float32Array(g.n); for (let k = 0; k < g.n; k++) cn[k] = Math.max(0.3, c[k]! - (occ[k]! > 0 ? alpha : 0))
  const res = astar({ g, pass: free, c: cn, starts, goal: (n) => goal[n] === 1, hval, bend45: bendCost / 2, bend90: bendCost })
  if (res) for (const n of res.nodes) occ[n]++
  return res?.nodes
}
const trunks: { group: number; nodes: number[]; lanes: number }[] = []
for (const [gi, R] of result.entries()) {
  if (!R.collects) continue
  const t = route([R.best], rowCells, phiRow)
  if (t) trunks.push({ group: gi, nodes: t, lanes: R.members.length })
}
for (const [gi, R] of result.entries()) {
  const d = R.collects ? (queries++, S.distance([R.best]).phi) : undefined
  for (const i of R.members) {
    if (R.collects) {
      const branch = route(near(nets[i].pad, 1.2), [R.best], d)
      const trunk = trunks.find((t) => t.group === gi)
      paths[i] = branch && trunk ? [...branch, ...trunk.nodes.slice(1)] : branch
    } else paths[i] = route(near(nets[i].pad, 1.2), near(nets[i].pin, 1.2), phiRow)
  }
}
const guide = guideTree(g, paths, { maxU: 14, pads: nets.map((n: any) => n.pad), keep: rowCells })
const ms = Math.round(performance.now() - T0)
await Bun.write(`${out}/fermat-p7.json`, JSON.stringify({ groups: result.map((r) => ({ ...r, best: undefined })), guide, ms, factorMs: Math.round(S.factorMs), queries, g, free: [...free] }))
console.log(JSON.stringify({ ms, factorMs: Math.round(S.factorMs), queries, groups: result.map((r) => ({ n: r.members.length, at: r.at, cost: r.cost, alone: r.alone, collects: r.collects })) }))

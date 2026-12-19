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
for (;;) {
  let bp: [Grp, Grp] | undefined, bestSave = 1e-6, br: any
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
  }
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
const walk = (G: Grp) => {
  if (usedIds.has(G.id)) return
  usedIds.add(G.id)
  const P = parentOf.get(G.id)
  const starts = G.children.length ? [G.point] : padCells[G.members[0]!]!
  const nodes = P ? routeTo(starts, [P.point], P.dist) : routeTo(starts, rowCells, phiRow)
  if (nodes) edges.push({ lanes: G.lanes, nodes, tap: !G.children.length })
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
  const markBand = (nodes: number[], dirs: number[]) => {
    for (let q = 0; q < nodes.length; q++) { occ2[nodes[q]!] = 1; bandDir[nodes[q]!] = dirs[q]! }
    // joins only on straights, clear of the band's ends and corners (2 cells each side)
    for (let q = 2; q < nodes.length - 2; q++) {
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
  const order: Grp[] = []
  const seen = new Set<number>()
  const visit = (G: Grp) => { if (seen.has(G.id) || !G.children.length) return; seen.add(G.id); order.push(G); for (const ch of G.children) visit(all[ch]!) }
  for (const r of [...live].sort((a, b) => b.lanes - a.lanes)) visit(r)
  const phiS = S.distance([Sfar]).phi
  let path: Pt[] | undefined
  const branches: Pt[][] = []
  const failed: string[] = []
  for (const G of order) {
    if (!path) {
      const res = band([G.point], (n, d) => n === Sfar && d === intoRow, phiS)
      if (!res) { failed.push(`trunk from group of ${G.lanes}`); continue }
      const nodes = [...res.nodes, ...runCells.slice(1)], dirs = [...res.dirs, ...runCells.slice(1).map(() => intoRow)]
      markBand(nodes, dirs)
      path = [...toPolyline(g, nodes).map((q) => ({ x: +q.x.toFixed(3), y: +q.y.toFixed(3) })), { x: +rc.x.toFixed(3), y: +rc.y.toFixed(3) }]
      continue
    }
    const res = band([G.point], (n, d) => joinOk[n] === 1 && bandDir[n]! >= 0 && turnSteps(d, bandDir[n]!) >= 1 && turnSteps(d, bandDir[n]!) <= 2, phiS)
    if (!res) { failed.push(`branch from group of ${G.lanes}`); continue }
    markBand(res.nodes, res.dirs)
    branches.push(toPolyline(g, res.nodes).map((q) => ({ x: +q.x.toFixed(3), y: +q.y.toFixed(3) })))
  }
  // the router's own hints: a pad it could not tap gets a one-lane branch through the clear exit it named
  const forced: { name: string; x: number; y: number }[] = await Bun.file(`${out}/field-forced.json`).exists() ? await Bun.file(`${out}/field-forced.json`).json() : []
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
      const r2 = astar({ g, pass: free, c: cn, starts: [], startStates: [pre.at(-1)! * 8 + d], goal: (nn, dd) => joinOk[nn] === 1 && bandDir[nn]! >= 0 && turnSteps(dd, bandDir[nn]!) >= 1 && turnSteps(dd, bandDir[nn]!) <= 2, hval: Float64Array.from(phiS, (v) => v * (1 - alpha)), bend45: bendCost / 2, bend90: bendCost })
      if (r2) res = { nodes: [...pre.slice(0, -1), ...r2.nodes], dirs: [...pre.slice(0, -1).map(() => d), ...r2.dirs] }
    }
    if (!res) { failed.push(`forced branch for ${f.name}`); continue }
    markBand(res.nodes, res.dirs)
    branches.push(toPolyline(g, res.nodes).map((q) => ({ x: +q.x.toFixed(3), y: +q.y.toFixed(3) })))
  }
  // a tap longer than the bus's uncoupled reach becomes a one-lane branch of its own, from the pad
  const MAXU = +(process.env.MAXU ?? 14)
  for (let pass2 = 0; pass2 < 3; pass2++) {
    const dG = edt(g, occ2)
    for (const [i, n] of nets.entries()) {
      if (dG[cellAt(g, n.pad)]! <= MAXU - 2) continue
      const res = band(padCells[i]!, (nn, d) => joinOk[nn] === 1 && bandDir[nn]! >= 0 && turnSteps(d, bandDir[nn]!) >= 1 && turnSteps(d, bandDir[nn]!) <= 2, phiS)
      if (!res) { failed.push(`tap branch for ${n.name}`); continue }
      markBand(res.nodes, res.dirs)
      branches.push(toPolyline(g, res.nodes).map((q) => ({ x: +q.x.toFixed(3), y: +q.y.toFixed(3) })))
      break
    }
  }
  await Bun.write(`${out}/field-guide-p7.json`, JSON.stringify({ path, branches, failed }, null, 1))
  console.log(JSON.stringify({ guide: { trunkPts: path?.length, branches: branches.length, failed } }))
}

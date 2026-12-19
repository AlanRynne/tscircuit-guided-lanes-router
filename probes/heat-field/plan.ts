/**
 * The heat field as a global route planner: one corridor per net or bus, all at once, before any routing.
 *
 * Each net is a centreline with a width (lines × pitch). Its free space is where the board's clearance field leaves
 * room for half that width (its own pads carved open). Rounds of negotiated congestion (PathFinder-style):
 * every net is searched on its own heat field, cost per mm = 1 + room cost + present overlap + history;
 * overlap with other nets' copper gets dearer each round, and history keeps cells that stayed contested dear.
 *   bun probes/heat-field/plan.ts p7|srj20   → out/plan-<board>.json
 */
import { type Grid, type Pt, makeGrid, rasterize, edt, cellAt, ptOf, astar, heatDistance, toPolyline } from "./field"
import { shapesOf, LAYERS } from "./board"

export interface Net { name: string; lines: number; conns: string[]; A: Pt[]; B: Pt[] }
export interface PlanOpts { h: number; nl: number; pitch: number; trace: number; clearance: number; via: number; viaCost: number; bendCost: number; rounds: number; openCost: number; openRoom: number }
export interface Corridor { name: string; lines: number; width: number; path: { x: number; y: number; layer: number }[]; cost: number; vias: number; overlapCells: number }

export function planBoard(srj: any, nets: Net[], o: PlanOpts) {
  const layers = LAYERS(srj.layerCount).slice(0, o.nl)
  const g: Grid = makeGrid(srj.bounds, o.h, o.nl)
  const shapes = shapesOf(srj, LAYERS(srj.layerCount)).map((s, i) => ({ ...s, i }))
  const grow = o.trace / 2 + o.clearance
  const t0 = performance.now()
  // per net: free space with its own pads open, clearance field, start / goal regions
  const per = nets.map((net) => {
    const own = new Set(net.conns)
    const ownIdx = srj.obstacles.map((ob: any, i: number) => ((ob.connectedTo ?? []).some((c: string) => own.has(c)) ? i : -1)).filter((i: number) => i >= 0)
    const ownSet = new Set(ownIdx)
    const blocked = rasterize(g, shapes.filter((s) => !ownSet.has(s.i)), grow, srj.outline, (srj.minBoardEdgeClearance ?? 0.2) + o.trace / 2)
    const D = edt(g, blocked)
    const half = ((net.lines - 1) * o.pitch) / 2
    const pass = new Uint8Array(g.nl * g.n)
    for (let k = 0; k < pass.length; k++) pass[k] = D[k]! >= half ? 1 : 0
    const region = (pts: Pt[]) => {
      const m = new Uint8Array(g.n)
      const r = Math.ceil((half + 1.0) / g.h)
      for (const p of pts) {
        const k0 = cellAt(g, p); if (k0 < 0) continue
        const i0 = k0 % g.nx, j0 = Math.floor(k0 / g.nx)
        for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) {
          const i = i0 + di, j = j0 + dj
          if (i >= 0 && j >= 0 && i < g.nx && j < g.ny && Math.hypot(di, dj) <= r) m[j * g.nx + i] = 1
        }
      }
      return m
    }
    const inA = region(net.A), inB = region(net.B)
    // pads are on the top layer: start / goal there, the regions open for the centreline
    for (let c = 0; c < g.n; c++) if ((inA[c] || inB[c]) && !blocked[c]) pass[c] = 1
    for (let c = 0; c < g.n; c++) if (inA[c] || inB[c]) pass[c] = 1
    const viaOk = new Uint8Array(g.n)
    if (g.nl > 1) for (let c = 0; c < g.n; c++) { let ok = true; for (let l = 0; l < g.nl; l++) if (D[l * g.n + c]! < half + o.via / 2) ok = false; viaOk[c] = ok ? 1 : 0 }
    const room = new Float32Array(g.nl * g.n)
    for (let k = 0; k < room.length; k++) room[k] = o.openCost * Math.max(0, 1 - (D[k]! - half) / o.openRoom) ** 2
    return { net, half, pass, D, inA, inB, viaOk, room }
  })
  const setupMs = performance.now() - t0
  const hist = new Float32Array(g.nl * g.n)
  let paths: (number[] | undefined)[] = nets.map(() => undefined)
  const rounds: { round: number; overlap: number; failed: number; ms: number }[] = []
  let best: { paths: typeof paths; overlap: number; failed: number } | undefined
  // footprint of a net's corridor: cells within its half width + half a pitch of its centreline
  const footprint = (p: number[], half: number) => {
    const m = new Uint8Array(g.nl * g.n)
    for (const nd of p) m[nd] = 1
    const d = edt(g, m)
    const f = new Uint8Array(g.nl * g.n)
    for (let k = 0; k < f.length; k++) f[k] = d[k]! <= half + o.pitch / 2 ? 1 : 0
    return f
  }
  const order = per.map((_, i) => i).sort((a, b) => per[b]!.net.lines - per[a]!.net.lines || per[a]!.net.name.localeCompare(per[b]!.net.name))
  let feet: (Uint8Array | undefined)[] = nets.map(() => undefined)
  for (let r = 0; r < o.rounds; r++) {
    const tr = performance.now()
    const pres = r === 0 ? 0.5 : 2 * 1.8 ** r
    for (const i of order) {
      const P = per[i]!
      // others' copper: distance to it, so this net's centreline pays where its band would touch theirs
      const occ = new Uint8Array(g.nl * g.n)
      for (let j = 0; j < nets.length; j++) if (j !== i && feet[j]) { const f = feet[j]!; for (let k = 0; k < occ.length; k++) if (f[k]) occ[k] = 1 }
      const dOcc = edt(g, occ)
      const c = new Float32Array(g.nl * g.n)
      for (let k = 0; k < c.length; k++) {
        const pen = dOcc[k]! < P.half + o.pitch ? 1 : 0
        c[k] = 1 + P.room[k]! + pres * pen + hist[k]!
      }
      const goals: number[] = []
      for (let cc = 0; cc < g.n; cc++) if (P.inB[cc] && P.pass[cc]) goals.push(cc)
      const starts: number[] = []
      for (let cc = 0; cc < g.n; cc++) if (P.inA[cc] && P.pass[cc]) starts.push(cc)
      const field = heatDistance({ g, free: P.pass, c, sources: goals, via: g.nl > 1 ? P.viaOk : undefined, viaLen: P.net.lines * o.viaCost, m: 2, tol: 1e-3 })
      const goalSet = new Uint8Array(g.nl * g.n); for (const k of goals) goalSet[k] = 1
      const res = astar({
        g, pass: P.pass, c, starts, goal: (n) => goalSet[n] === 1, hval: field.phi,
        bend45: o.bendCost / 2, bend90: o.bendCost,
        via: g.nl > 1 ? P.viaOk : undefined, viaCost: P.net.lines * o.viaCost, viaRun: Math.ceil(2 / g.h),
      })
      paths[i] = res?.nodes
      feet[i] = res ? footprint(res.nodes, P.half) : undefined
    }
    // contested cells: inside two or more footprints (outside the nets' own pad regions)
    const cnt = new Uint8Array(g.nl * g.n)
    for (const f of feet) if (f) for (let k = 0; k < cnt.length; k++) cnt[k]! += f[k]!
    let overlap = 0
    for (let k = 0; k < cnt.length; k++) if (cnt[k]! > 1) { overlap++; hist[k]! += 0.6 }
    const failed = paths.filter((p) => !p).length
    rounds.push({ round: r, overlap, failed, ms: Math.round(performance.now() - tr) })
    console.error(`round ${r}: overlap ${overlap} cells (${(overlap * g.h * g.h).toFixed(0)} mm²), failed ${failed}, ${Math.round(performance.now() - tr)} ms`)
    if (!best || failed < best.failed || (failed === best.failed && overlap < best.overlap)) best = { paths: [...paths], overlap, failed }
    if (overlap === 0 && failed === 0) break
  }
  paths = best!.paths
  const cnt = new Uint8Array(g.nl * g.n)
  const feetB = paths.map((p, i) => (p ? footprint(p, per[i]!.half) : undefined))
  for (const f of feetB) if (f) for (let k = 0; k < cnt.length; k++) cnt[k]! += f[k]!
  const corridors: Corridor[] = paths.map((p, i) => {
    const P = per[i]!
    if (!p) return { name: P.net.name, lines: P.net.lines, width: P.half * 2 + o.trace, path: [], cost: Infinity, vias: 0, overlapCells: 0 }
    const poly = toPolyline(g, p)
    let vias = 0
    for (let k = 1; k < p.length; k++) if (Math.floor(p[k]! / g.n) !== Math.floor(p[k - 1]! / g.n)) vias++
    let ov = 0
    const f = feetB[i]!
    for (let k = 0; k < f.length; k++) if (f[k] && cnt[k]! > 1) ov++
    return { name: P.net.name, lines: P.net.lines, width: P.half * 2 + o.trace, path: poly.map((q) => ({ x: +q.x.toFixed(3), y: +q.y.toFixed(3), layer: q.layer ?? 0 })), cost: 0, vias: vias * P.net.lines, overlapCells: ov }
  })
  return { corridors, rounds, setupMs: Math.round(setupMs), totalMs: Math.round(performance.now() - t0), layers }
}

function netsOfBuses(srj: any): Net[] {
  return srj.buses.map((b: any) => {
    const conns = b.connectionNames.map((n: string) => srj.connections.find((c: any) => c.name === n)).filter(Boolean)
    return { name: b.name ?? b.busId, lines: conns.length, conns: b.connectionNames, A: conns.map((c: any) => c.pointsToConnect[0]), B: conns.map((c: any) => c.pointsToConnect[c.pointsToConnect.length - 1]) }
  })
}
function netsOfConnections(srj: any): Net[] {
  return srj.connections.map((c: any) => ({ name: c.name, lines: 1, conns: [c.name], A: [c.pointsToConnect[0]], B: [c.pointsToConnect[c.pointsToConnect.length - 1]] }))
}

if (import.meta.main) {
  const which = process.argv[2] ?? "p7"
  const out = `${import.meta.dir}/out`
  const base = { h: 0.5, via: 0.6, viaCost: 1.5, bendCost: 3, rounds: +(process.env.ROUNDS ?? 6), openCost: 2, openRoom: 1.5 }
  let res, srj: any
  if (which === "p7") {
    srj = (await Bun.file(`${out}/p7.srj.json`).json()).srj
    // p7 is a one-layer board for this bus (the drawn tree uses no vias): one net per line, pad to row pin
    res = planBoard(srj, netsOfConnections(srj), { ...base, nl: 1, pitch: 0.4, trace: 0.2, clearance: 0.15 })
  } else {
    srj = await Bun.file(`/mnt/project-files/buslanes-match/input.json`).json()
    res = planBoard(srj, netsOfBuses(srj), { ...base, nl: 2, pitch: 0.25, trace: 0.1, clearance: 0.15, h: +(process.env.H ?? 0.4) })
  }
  await Bun.write(`${out}/plan-${which}.json`, JSON.stringify({ ...res, bounds: srj.bounds }))
  console.log(JSON.stringify({ rounds: res.rounds, setupMs: res.setupMs, totalMs: res.totalMs, failed: res.corridors.filter((c) => !c.path.length).map((c) => c.name), vias: res.corridors.reduce((s, c) => s + c.vias, 0) }))
}

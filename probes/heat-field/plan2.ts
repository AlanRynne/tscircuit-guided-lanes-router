/**
 * Whole-board route plan on the prefactored heat field: one corridor per net or bus, all at once, before routing.
 *
 * 1 mm grid. The field's free space is the board minus every obstacle (pads included) grown by clearance; each net
 * starts and ends in the free cells round its own pads. Rounds of negotiated congestion (PathFinder-style):
 *   - metric c = 1 + room (dearer near obstacles) + present overlap × pres + history; factored once per round
 *   - one heat query per goal part (nets that end on the same part share it), φ = cost-to-go
 *   - each net: octilinear A* (bend costs, via moves on 2-layer boards) on its own free space (room for its width),
 *     φ as the heuristic, other nets' bands priced
 *   bun probes/heat-field/plan2.ts p7|srj20   → out/plan-<board>.json
 */
import { type Grid, type Pt, makeGrid, rasterize, edt, cellAt, astar, toPolyline } from "./field"
import { shapesOf, LAYERS } from "./board"
import { makeHeatSolver } from "./heat-direct"

export interface Net { name: string; lines: number; A: Pt[]; B: Pt[]; goalKey: string }
export interface PlanOpts { h: number; nl: number; pitch: number; trace: number; clearance: number; via: number; viaCost: number; bendCost: number; rounds: number; openCost: number; openRoom: number; reach: number }

export function planBoard(srj: any, nets: Net[], o: PlanOpts) {
  const T0 = performance.now()
  const g: Grid = makeGrid(srj.bounds, o.h, o.nl)
  const N = g.nl * g.n
  const blocked = rasterize(g, shapesOf(srj, LAYERS(srj.layerCount)), o.trace / 2 + o.clearance, srj.outline, (srj.minBoardEdgeClearance ?? 0.2) + o.trace / 2)
  const free = new Uint8Array(N); for (let k = 0; k < N; k++) free[k] = blocked[k] ? 0 : 1
  const D = edt(g, blocked)
  const near = (pts: Pt[], r: number) => {
    const out: number[] = []
    const seen = new Uint8Array(g.n)
    const R = Math.ceil(r / g.h)
    for (const p of pts) {
      const k0 = cellAt(g, p), i0 = k0 % g.nx, j0 = Math.floor(k0 / g.nx)
      for (let dj = -R; dj <= R; dj++) for (let di = -R; di <= R; di++) {
        const i = i0 + di, j = j0 + dj
        if (i < 0 || j < 0 || i >= g.nx || j >= g.ny || Math.hypot(di, dj) * g.h > r) continue
        const c = j * g.nx + i
        if (!seen[c] && free[c]) { seen[c] = 1; out.push(c) } // pads are on top (layer 0)
      }
    }
    return out
  }
  const per = nets.map((net) => {
    const half = ((net.lines - 1) * o.pitch) / 2
    const starts = near(net.A, o.reach + half), goals = near(net.B, o.reach + half)
    const pass = new Uint8Array(N)
    for (let k = 0; k < N; k++) pass[k] = free[k] && D[k]! >= half ? 1 : 0
    for (const k of [...starts, ...goals]) pass[k] = 1
    const viaOk = new Uint8Array(g.n)
    if (g.nl > 1) for (let c = 0; c < g.n; c++) { let ok = true; for (let l = 0; l < g.nl; l++) if (D[l * g.n + c]! < half + o.via / 2) ok = false; viaOk[c] = ok ? 1 : 0 }
    return { net, half, starts, goals, pass, viaOk }
  })
  const viaAny = new Uint8Array(g.n)
  if (g.nl > 1) for (let c = 0; c < g.n; c++) { let ok = true; for (let l = 0; l < g.nl; l++) if (D[l * g.n + c]! < o.via / 2) ok = false; viaAny[c] = ok ? 1 : 0 }
  const room = new Float32Array(N)
  for (let k = 0; k < N; k++) room[k] = free[k] ? o.openCost * Math.max(0, 1 - D[k]! / o.openRoom) ** 2 : 0
  const setupMs = performance.now() - T0

  const stamp = (nodes: number[], r: number, into: Int16Array, sgn: number) => {
    const R = Math.ceil(r / g.h)
    const mark = new Uint8Array(N)
    for (const nd of nodes) {
      const l = Math.floor(nd / g.n), c = nd - l * g.n, i0 = c % g.nx, j0 = Math.floor(c / g.nx)
      for (let dj = -R; dj <= R; dj++) for (let di = -R; di <= R; di++) {
        const i = i0 + di, j = j0 + dj
        if (i < 0 || j < 0 || i >= g.nx || j >= g.ny || Math.hypot(di, dj) * g.h > r) continue
        const k = l * g.n + j * g.nx + i
        if (!mark[k]) { mark[k] = 1; into[k] += sgn }
      }
    }
  }
  const hist = new Float32Array(N)
  const cap = Math.max(1, Math.floor(g.h / o.pitch + 1e-9))
  // a band centred on a cell holds as many lanes as the room there allows (both sides of the centreline)
  const capAt = new Int16Array(N)
  for (let k = 0; k < N; k++) capAt[k] = process.env.CAPMODE === "cell" ? cap : Math.max(1, Math.floor((2 * D[k]! + o.trace) / o.pitch))
  const bundle = +(process.env.BUNDLE ?? 0.5)
  const occ = new Int16Array(N)
  const paths: (number[] | undefined)[] = nets.map(() => undefined)
  const rounds: { round: number; overlapMm2: number; failed: number; factorMs: number; queryMs: number; searchMs: number; ms: number }[] = []
  let best: { paths: (number[] | undefined)[]; overlap: number; failed: number } | undefined
  const snaps: any[] = []
  let firstPhi: Float64Array | undefined
  const order = per.map((_, i) => i).sort((a, b) => per[b]!.net.lines - per[a]!.net.lines)
  for (let r = 0; r < o.rounds; r++) {
    const tr = performance.now()
    const pres = r === 0 ? 0 : 1.5 * 1.7 ** r
    const c = new Float32Array(N)
    for (let k = 0; k < N; k++) c[k] = 1 + room[k]! + pres * Math.min(occ[k]!, 3) * 0.5 + hist[k]!
    const S = makeHeatSolver({ g, free, c, via: g.nl > 1 ? viaAny : undefined, viaLen: o.viaCost * 2 })
    let queryMs = 0, searchMs = 0
    const fields = new Map<string, Float64Array>()
    for (const i of order) {
      const P = per[i]!
      // this net's view of the others: their bands, without its own last one
      if (paths[i]) stamp(paths[i]!, P.half, occ, -1)
      let phi = fields.get(P.net.goalKey)
      if (!phi) {
        const q0 = performance.now()
        const goalsAll = per.filter((x) => x.net.goalKey === P.net.goalKey).flatMap((x) => x.goals)
        phi = S.distance(goalsAll).phi
        // the field is cost on the plain metric; on the bus's own cells a mm costs as little as 0.3, so the heuristic
        // is scaled down to stay a lower bound (otherwise the search ignores the cheap shared corridors)
        const hs = Math.max(0.3, 1 - bundle)
        for (let k = 0; k < phi.length; k++) phi[k] = phi[k]! * hs
        fields.set(P.net.goalKey, phi)
        queryMs += performance.now() - q0
      }
      const s0 = performance.now()
      const mask = new Uint8Array(N); for (let k = 0; k < N; k++) mask[k] = occ[k]! > 0 ? 1 : 0
      const dOcc = edt(g, mask)
      const cn = new Float32Array(N)
      // a cell holds `cap` lanes; joining a cell or running beside one that the bus already uses is a little cheaper
      // (bands form), a full cell is dear (they spread)
      for (let k = 0; k < N; k++) {
        const oc = occ[k]!
        let v = 1 + room[k]! + hist[k]!
        if (oc >= capAt[k]!) v += r === 0 ? 0.5 : pres
        else if (oc > 0) v -= bundle
        else if (dOcc[k]! <= g.h * 1.5) v -= bundle / 2
        cn[k] = Math.max(0.3, v)
      }
      const goalSet = new Uint8Array(N); for (const k of P.goals) goalSet[k] = 1
      const res = astar({
        g, pass: P.pass, c: cn, starts: P.starts, goal: (n) => goalSet[n] === 1, hval: phi,
        bend45: o.bendCost / 2, bend90: o.bendCost,
        via: g.nl > 1 ? P.viaOk : undefined, viaCost: P.net.lines * o.viaCost, viaRun: Math.ceil(2 / g.h),
      })
      searchMs += performance.now() - s0
      paths[i] = res?.nodes
      if (res) stamp(res.nodes, P.half, occ, +1)
    }
    let overlap = 0
    for (let k = 0; k < N; k++) if (occ[k]! > capAt[k]!) { overlap++; hist[k]! += 0.5 }
    const failed = paths.filter((p) => !p).length
    rounds.push({ round: r, overlapMm2: Math.round(overlap * g.h * g.h), failed, factorMs: Math.round(S.factorMs), queryMs: Math.round(queryMs), searchMs: Math.round(searchMs), ms: Math.round(performance.now() - tr) })
    console.error(JSON.stringify(rounds.at(-1)))
    snaps.push({ round: r, paths: paths.map((p) => (p ? toPolyline(g, p).map((q) => ({ x: +q.x.toFixed(2), y: +q.y.toFixed(2), layer: q.layer ?? 0 })) : [])), overlap: [...occ].map((v, k) => (v > capAt[k]! ? k : -1)).filter((k) => k >= 0) })
    if (r === 0) firstPhi = [...fields.values()][0]
    if (!best || failed < best.failed || (failed === best.failed && overlap < best.overlap)) best = { paths: [...paths], overlap, failed }
    if (overlap === 0 && failed === 0) break
  }
  const guide = guideTree(g, best!.paths)
  const corridors = best!.paths.map((p, i) => {
    const P = per[i]!
    if (!p) return { name: P.net.name, lines: P.net.lines, width: 0, path: [] as any[], vias: 0 }
    let vias = 0
    for (let k = 1; k < p.length; k++) if (Math.floor(p[k]! / g.n) !== Math.floor(p[k - 1]! / g.n)) vias++
    return { name: P.net.name, lines: P.net.lines, width: P.half * 2 + o.trace, path: toPolyline(g, p).map((q) => ({ x: +q.x.toFixed(2), y: +q.y.toFixed(2), layer: q.layer ?? 0 })), vias: vias * P.net.lines }
  })
  return { corridors, rounds, setupMs: Math.round(setupMs), totalMs: Math.round(performance.now() - T0), overlapMm2: Math.round(best!.overlap * g.h * g.h), grid: `${g.nx}x${g.ny}x${g.nl}`, guide, cap, bundle, snaps, g, free: [...free], room: [...room].map((v) => +v.toFixed(2)), phi: firstPhi ? [...firstPhi].map((v) => (Number.isFinite(v) ? +v.toFixed(2) : -1)) : [] }
}

const partOf = (srj: any, p: Pt) => {
  let best: any, bd = Infinity
  for (const ob of srj.obstacles) { const d = Math.hypot(ob.center.x - p.x, ob.center.y - p.y); if (d < bd) { bd = d; best = ob } }
  return best?.componentId ?? best?.circuitJsonMetadata?.pcb_component_id ?? `${Math.round(p.x)},${Math.round(p.y)}`
}

if (import.meta.main) {
  const which = process.argv[2] ?? "p7"
  const out = `${import.meta.dir}/out`
  const base = { h: 1, via: 0.6, viaCost: 1.5, bendCost: 2, rounds: +(process.env.ROUNDS ?? 8), openCost: 2, openRoom: 1.5, reach: 1.2 }
  let srj: any, nets: Net[], opts: PlanOpts
  if (which === "p7") {
    srj = (await Bun.file(`${out}/p7.srj.json`).json()).srj
    // one net per line, pad to its row pin; p7's drawn tree uses one layer
    nets = srj.connections.map((c: any) => ({ name: c.name, lines: 1, A: [c.pointsToConnect[1]], B: [c.pointsToConnect[0]], goalKey: partOf(srj, c.pointsToConnect[0]) }))
    opts = { ...base, nl: 1, pitch: 0.4, trace: 0.2, clearance: 0.15 }
  } else {
    srj = await Bun.file(`/mnt/project-files/buslanes-match/input.json`).json()
    nets = srj.buses.map((b: any) => {
      const cs = b.connectionNames.map((n: string) => srj.connections.find((c: any) => c.name === n))
      const B = cs.map((c: any) => c.pointsToConnect.at(-1))
      return { name: b.busId ?? b.name, lines: cs.length, A: cs.map((c: any) => c.pointsToConnect[0]), B, goalKey: partOf(srj, B[0]) }
    })
    opts = { ...base, nl: 2, pitch: 0.25, trace: 0.1, clearance: 0.1 }
  }
  const res = planBoard(srj, nets, opts)
  await Bun.write(`${out}/plan-${which}.json`, JSON.stringify({ ...res, bounds: srj.bounds }))
  console.log(JSON.stringify({ grid: res.grid, setupMs: res.setupMs, totalMs: res.totalMs, overlapMm2: res.overlapMm2, failed: res.corridors.filter((c) => !c.path.length).map((c) => c.name), vias: res.corridors.reduce((s, c) => s + c.vias, 0), goalFields: new Set(nets.map((n) => n.goalKey)).size }))
}

/**
 * The guide tree read off a plan: every step two or more nets take together is a guide edge (its weight = lanes);
 * chains between junctions become guide polylines (vertices only where the direction changes). What is left of each
 * net (its pad stub) is a tap.
 */
export function guideTree(g: Grid, paths: (number[] | undefined)[]) {
  const ew = new Map<string, number>()
  const adj = new Map<number, Set<number>>()
  for (const p of paths) {
    if (!p) continue
    const seen = new Set<string>()
    for (let k = 1; k < p.length; k++) {
      const a = Math.min(p[k - 1]!, p[k]!), b = Math.max(p[k - 1]!, p[k]!), key = `${a},${b}`
      if (seen.has(key)) continue
      seen.add(key); ew.set(key, (ew.get(key) ?? 0) + 1)
    }
  }
  for (const [key, w] of ew) {
    if (w < 2) continue
    const [a, b] = key.split(",").map(Number) as [number, number]
    if (!adj.has(a)) adj.set(a, new Set()); if (!adj.has(b)) adj.set(b, new Set())
    adj.get(a)!.add(b); adj.get(b)!.add(a)
  }
  const pt = (n: number) => { const c = n % g.n; return { x: +(g.x0 + ((c % g.nx) + 0.5) * g.h).toFixed(2), y: +(g.y0 + (Math.floor(c / g.nx) + 0.5) * g.h).toFixed(2), layer: Math.floor(n / g.n) } }
  const w = (a: number, b: number) => ew.get(`${Math.min(a, b)},${Math.max(a, b)}`) ?? 0
  const used = new Set<string>()
  const chains: { pts: { x: number; y: number; layer: number }[]; lanes: number; lengthMm: number }[] = []
  const isNode = (n: number) => adj.get(n)!.size !== 2 || (() => { const [x, y] = [...adj.get(n)!]; return w(n, x!) !== w(n, y!) })()
  const walk = (s: number, nb: number) => {
    const nodes = [s, nb]; used.add(`${Math.min(s, nb)},${Math.max(s, nb)}`)
    let lanes = w(s, nb), prev = s, cur = nb
    while (!isNode(cur)) {
      const nx = [...adj.get(cur)!].find((q) => q !== prev)!
      const key = `${Math.min(cur, nx)},${Math.max(cur, nx)}`
      if (used.has(key)) break
      used.add(key); lanes = Math.max(lanes, w(cur, nx)); nodes.push(nx); prev = cur; cur = nx
    }
    const P = nodes.map(pt)
    const out = [P[0]!]
    for (let k = 1; k < P.length - 1; k++) {
      const a = P[k - 1]!, b = P[k]!, c = P[k + 1]!
      if (Math.sign(b.x - a.x) !== Math.sign(c.x - b.x) || Math.sign(b.y - a.y) !== Math.sign(c.y - b.y)) out.push(b)
    }
    out.push(P.at(-1)!)
    let len = 0; for (let k = 1; k < P.length; k++) len += Math.hypot(P[k]!.x - P[k - 1]!.x, P[k]!.y - P[k - 1]!.y)
    chains.push({ pts: out, lanes, lengthMm: +len.toFixed(1) })
  }
  for (const [n, nb] of adj) if (isNode(n)) for (const m of nb) if (!used.has(`${Math.min(n, m)},${Math.max(n, m)}`)) walk(n, m)
  for (const [n, nb] of adj) for (const m of nb) if (!used.has(`${Math.min(n, m)},${Math.max(n, m)}`)) walk(n, m)
  // taps: each net's part off the guide
  const taps = paths.map((p) => {
    if (!p) return []
    const off: { x: number; y: number }[] = []
    for (let k = 0; k < p.length; k++) {
      const onG = (k > 0 && w(p[k - 1]!, p[k]!) >= 2) || (k < p.length - 1 && w(p[k]!, p[k + 1]!) >= 2)
      if (onG) break
      off.push(pt(p[k]!))
    }
    if (off.length < p.length) off.push(pt(p[off.length]!))
    return off
  })
  return { chains, taps, junctions: [...adj.keys()].filter((n) => adj.get(n)!.size > 2).map(pt) }
}

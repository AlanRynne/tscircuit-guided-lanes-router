/**
 * Last test for the field approach (Alan, 26 Dec): a tree with a line budget. A straight trunk into the row, then at
 * most BUDGET lines, each a straight (or one 90° L) leaving a straight already in the tree at 90°, picked greedily for
 * the most pads it lets tap square-on: foot within maxUncoupled, clear of the straight's ends, tap ray clear of other
 * pads. Ties go to the shorter line. Writes out/field-guide-p7.json for route-field.tsx.
 *   bun probes/heat-field/budget.ts
 */
const out = `${import.meta.dir}/out`
const { srj } = await Bun.file(`${out}/p7.srj.json`).json()
const BUDGET = +(process.env.BUDGET ?? 5)
const MAXU = +(process.env.MAXU ?? 14)
const CL = 0.15 + 0.1 // clearance + half trace
const HALF = +(process.env.HALF ?? 0.6) // a line keeps this much more room off obstacles (a few lanes beside it)
const END = 1.5 // a foot keeps this far from a straight's ends
type P = { x: number; y: number }
// a fine raster of top-layer obstacles, inflated by CL, each cell holding the obstacle's index + 1
const R = 0.1, B = srj.bounds
const nx = Math.ceil((B.maxX - B.minX) / R), ny = Math.ceil((B.maxY - B.minY) / R)
const own = new Int32Array(nx * ny)
const obs = srj.obstacles.filter((o: any) => o.layers.includes("top"))
obs.forEach((o: any, idx: number) => {
  const hw = o.width / 2 + CL, hh = o.height / 2 + CL
  const i0 = Math.max(0, Math.floor((o.center.x - hw - B.minX) / R)), i1 = Math.min(nx - 1, Math.ceil((o.center.x + hw - B.minX) / R))
  const j0 = Math.max(0, Math.floor((o.center.y - hh - B.minY) / R)), j1 = Math.min(ny - 1, Math.ceil((o.center.y + hh - B.minY) / R))
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) own[j * nx + i] = idx + 1
})
import { edt } from "./field"
const blockedMask = new Uint8Array(nx * ny); for (let k = 0; k < nx * ny; k++) blockedMask[k] = own[k] ? 1 : 0
const CLR = edt({ nx, ny, nl: 1, h: R, x0: B.minX, y0: B.minY, n: nx * ny } as any, blockedMask)
const clr = (p: P) => { const i = Math.floor((p.x - B.minX) / R), j = Math.floor((p.y - B.minY) / R); return i < 0 || j < 0 || i >= nx || j >= ny ? 0 : CLR[j * nx + i]! }
const at = (p: P) => {
  const i = Math.floor((p.x - B.minX) / R), j = Math.floor((p.y - B.minY) / R)
  if (i < 1 || j < 1 || i >= nx - 1 || j >= ny - 1) return -1
  return own[j * nx + i]!
}
const clearAt = (p: P, m: number) => {
  for (const [dx, dy] of [[0, 0], [m, 0], [-m, 0], [0, m], [0, -m], [m * 0.7, m * 0.7], [-m * 0.7, m * 0.7], [m * 0.7, -m * 0.7], [-m * 0.7, -m * 0.7]]) if (at({ x: p.x + dx!, y: p.y + dy! }) !== 0) return false
  return true
}
const nets = srj.connections.map((c: any) => ({ name: c.name, pin: c.pointsToConnect[0] as P, pad: c.pointsToConnect[1] as P }))
const ownSet = nets.map((n: any) => new Set(obs.map((o: any, i: number) => (o.connectedTo?.includes(n.name) ? i + 1 : 0)).filter((v: number) => v)))
interface Seg { a: P; b: P } // a straight; for a branch line, b is toward the join
const len = (s: Seg) => Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y)
// pad i taps segment s square-on?
const foot = (s: Seg, p: P) => {
  const L = len(s), ux = (s.b.x - s.a.x) / L, uy = (s.b.y - s.a.y) / L
  const t = (p.x - s.a.x) * ux + (p.y - s.a.y) * uy
  return { t, L, f: { x: s.a.x + ux * t, y: s.a.y + uy * t }, d: Math.abs((p.x - s.a.x) * uy - (p.y - s.a.y) * ux) }
}
const PITCH = 0.4, TAPROOM = +(process.env.TAPROOM ?? 1.8)
// a pad must sit outside the band of lanes on the straight (half its width) plus room for the tap's foot
const taps = (s: Seg, i: number, lanes = 1) => {
  const p = nets[i].pad
  const { t, L, f, d } = foot(s, p)
  if (t < END || t > L - END || d > MAXU - 1 || d < (lanes * PITCH) / 2 + TAPROOM) return false
  // the tap ray, pad to foot, crosses nothing but the pad itself
  const n = Math.ceil(d / 0.1)
  for (let q = 1; q <= n; q++) {
    const pt = { x: p.x + ((f.x - p.x) * q) / n, y: p.y + ((f.y - p.y) * q) / n }
    const o = at(pt)
    if (o > 0 && !ownSet[i]!.has(o)) return false
    if (o < 0) return false
  }
  return true
}
// walk from p along unit (ux,uy) while clear; return the length walked
const walk = (p: P, ux: number, uy: number, max = 120) => {
  let l = 0
  while (l < max) { const q = { x: p.x + ux * (l + 0.25), y: p.y + uy * (l + 0.25) }; if (!clearAt(q, HALF)) break; l += 0.25 }
  return l
}
const segsCross = (s: Seg, o: Seg, skip: P) => {
  // proper intersection, or closer than 1 mm side by side; the join point itself is allowed
  const near = (p: P, q: P) => Math.hypot(p.x - q.x, p.y - q.y) < 1.2
  for (let q = 0; q <= 40; q++) {
    const p = { x: s.a.x + ((s.b.x - s.a.x) * q) / 40, y: s.a.y + ((s.b.y - s.a.y) * q) / 40 }
    if (near(p, skip)) continue
    const { t, L, d } = foot(o, p)
    if (t >= -0.5 && t <= L + 0.5 && d < 1.0) return true
  }
  return false
}
// trunk: straight from the row centre away from the pads' side, as far as it is clear
const rc = { x: nets.reduce((a: number, n: any) => a + n.pin.x, 0) / nets.length, y: nets[0].pin.y }
const down = Math.sign(nets.reduce((a: number, n: any) => a + n.pad.y, 0) / nets.length - rc.y) || -1
const t0 = { x: rc.x, y: rc.y + down * 1.5 }
const tl = walk(t0, 0, down)
const trunk: Seg = { a: { x: rc.x, y: t0.y + down * tl }, b: { x: rc.x, y: rc.y } }
// the router taps each pad onto its NEAREST straight, so a pad counts only if its nearest straight takes it.
// Each straight is as wide as its line's lanes (trunk: every lane).
interface Line { segs: Seg[]; pts: P[]; lanes: number; parent: number }
// passage width: along a line carrying n lanes, the free half-width must hold the band (hard), and a tight fit costs
const NARROW_W = +(process.env.NARROW_W ?? 10)
const widthCheck = (ln: { segs: Seg[]; pts: P[] }, n: number) => {
  const need = ((n - 1) * PITCH) / 2
  let narrow = 0
  const join = ln.pts.at(-1)!
  for (const sg of ln.segs) {
    const L = len(sg)
    for (let t = 0; t <= L; t += 0.5) {
      const p = { x: sg.a.x + ((sg.b.x - sg.a.x) * t) / L, y: sg.a.y + ((sg.b.y - sg.a.y) * t) / L }
      if (Math.hypot(p.x - join.x, p.y - join.y) < need + 1.5) continue // the join itself sits on the parent's band
      const c = clr(p)
      if (c < need) return { ok: false, narrow: Infinity }
      narrow += Math.max(0, need + 1 - c) * 0.5
    }
  }
  return { ok: true, narrow }
}
// the trunk carries, at each point, the lanes of every line that joined farther from the row
const trunkCheck = (joins: { p: P; n: number }[]) => {
  const L = len(trunk)
  for (let t = 0; t <= L; t += 0.5) {
    const p = { x: trunk.a.x + ((trunk.b.x - trunk.a.x) * t) / L, y: trunk.a.y + ((trunk.b.y - trunk.a.y) * t) / L }
    const n = joins.filter((j) => down * (j.p.y - p.y) >= 0).reduce((a, j) => a + j.n, 0)
    if (!n) continue
    // the router keeps each lane on its final slot all along the trunk, so any lane there may sit at the band's edge
    const need = ((process.env.TRUNKSLOT === "count" ? n : nets.length) - 1) * PITCH / 2
    if (joins.some((j) => Math.hypot(j.p.x - p.x, j.p.y - p.y) < 1.0)) continue
    if (Math.abs(p.y - rc.y) < need + 1.5) continue // the fan into the row
    if (clr(p) < need) return false
  }
  return true
}
const totals = (ls: { parent: number }[], own: number[]) => { const t = own.slice(); for (let i = ls.length - 1; i > 0; i--) t[ls[i]!.parent]! += t[i]!; return t }
const segDist = (s: Seg, p: P) => { const { t, L, d } = foot(s, p); return t < 0 ? Math.hypot(p.x - s.a.x, p.y - s.a.y) : t > L ? Math.hypot(p.x - s.b.x, p.y - s.b.y) : d }
const evalTree = (lines: Line[]) => {
  const ok = new Set<number>(), perLine = lines.map(() => 0)
  for (let i = 0; i < nets.length; i++) {
    let bd = Infinity, bl = -1, bs: Seg | undefined
    lines.forEach((ln, li) => { for (const sg of ln.segs) { const d = segDist(sg, nets[i].pad); if (d < bd) { bd = d; bl = li; bs = sg } } })
    if (bs && taps(bs, i, lines[bl]!.lanes)) { ok.add(i); perLine[bl]++ }
  }
  return { ok, perLine }
}
const lines: Line[] = [{ segs: [trunk], pts: [trunk.a, trunk.b], lanes: nets.length, parent: -1 }]
const tree = lines
let covered = evalTree(lines).ok
const T0 = performance.now()
for (let step = 0; step < BUDGET; step++) {
  let best: { segs: Seg[]; pts: P[]; c: Set<number>; l: number; lanes: number; parent: number } | undefined
  const allSegs = lines.flatMap((t) => t.segs)
  for (const s of allSegs) {
    const L = len(s), ux = (s.b.x - s.a.x) / L, uy = (s.b.y - s.a.y) / L
    for (let t = 3; t <= L - 3; t += 1) {
      const j = { x: s.a.x + ux * t, y: s.a.y + uy * t }
      for (const side of [1, -1]) {
        const px = -uy * side, py = ux * side
        const l1max = walk({ x: j.x + px * 1, y: j.y + py * 1 }, px, py) + 1
        if (l1max < 4) continue
        // straight branches, and Ls turning 90° at every 2 mm
        for (let l1 = 4; l1 <= l1max; l1 += 2) {
          const k = { x: j.x + px * l1, y: j.y + py * l1 }
          const cands: { segs: Seg[]; pts: P[] }[] = [{ segs: [{ a: k, b: j }], pts: [k, j] }]
          for (const turn of [1, -1]) {
            const qx = -py * turn, qy = px * turn
            const l2 = walk({ x: k.x + qx * 1, y: k.y + qy * 1 }, qx, qy) + 1
            if (l2 >= 4) { const e = { x: k.x + qx * l2, y: k.y + qy * l2 }; cands.push({ segs: [{ a: e, b: k }, { a: k, b: j }], pts: [e, k, j] }) }
          }
          for (const cd of cands) {
            if (cd.segs.some((ns) => allSegs.some((o) => o !== s && segsCross(ns, o, j)))) continue
            // the new line's width: the pads it would take (fixed point, a few rounds)
            let lanes = 1, c = covered
            for (let it = 0; it < 4; it++) {
              const ev = evalTree([...lines, { ...cd, lanes, parent: 0 }])
              c = ev.ok
              const mine = ev.perLine.at(-1)!
              if (mine <= lanes) break
              lanes = mine
            }
            if (c.size <= covered.size) continue
            // hard: the line and every line it feeds into still hold their bands; soft: tight spots cost
            const parent = lines.findIndex((ln) => ln.segs.includes(s))
            const wc = widthCheck(cd, lanes)
            if (!wc.ok) continue
            let okUp = true
            for (let a = parent; a > 0 && okUp; a = lines[a]!.parent) okUp = widthCheck(lines[a]!, lines[a]!.lanes + lanes).ok
            if (!okUp) continue
            {
              // the trunk with this line's lanes added at its ancestor's join
              let top = lines.length, a = parent
              const joinsT = lines.slice(1).map((ln, q) => ({ ln, q: q + 1 })).filter(({ ln }) => ln.parent === 0).map(({ ln, q }) => ({ q, p: ln.pts.at(-1)!, n: ln.lanes }))
              if (parent === 0) joinsT.push({ q: top, p: cd.pts.at(-1)!, n: lanes })
              else { while (lines[a]!.parent > 0) a = lines[a]!.parent; const jj = joinsT.find((j) => j.q === a); if (jj) jj.n += lanes }
              if (!trunkCheck(joinsT)) continue
            }
            const l = cd.segs.reduce((a, x) => a + len(x), 0) + NARROW_W * wc.narrow
            if (!best || c.size > best.c.size || (c.size === best.c.size && l < best.l)) best = { ...cd, c, l, lanes, parent }
          }
        }
      }
    }
  }
  if (!best) break
  // trim the free end back to the first foot it serves (+ room before it), keeping every pad it served
  const first = best.segs[0]!
  const before = best.c
  for (let cut = len(first) - 2; cut > 0; cut -= 0.5) {
    const L = len(first), ux = (first.b.x - first.a.x) / L, uy = (first.b.y - first.a.y) / L
    const na = { x: first.a.x + ux * cut, y: first.a.y + uy * cut }
    const trial = [{ a: na, b: first.b }, ...best.segs.slice(1)]
    const ok = evalTree([...lines, { segs: trial, pts: [na, ...best.pts.slice(1)], lanes: best.lanes, parent: best.parent }]).ok
    if ([...before].every((i) => ok.has(i))) { best.segs[0] = trial[0]!; best.pts[0] = na; break }
  }
  lines.push({ segs: best.segs, pts: best.pts, lanes: best.lanes, parent: best.parent })
  { const ev = evalTree(lines); covered = ev.ok; const tt = totals(lines, ev.perLine); for (let q = 1; q < lines.length; q++) lines[q]!.lanes = Math.max(1, tt[q]!) }
  console.error(`line ${step + 1}: ${best.lanes} lanes, pads (${covered.size}/${nets.length}), ${best.l.toFixed(1)} mm`)
}
// trunk from the farthest join (+ 3 mm) to the row
const joins = tree.slice(1).map((t) => t.pts.at(-1)!).filter((p) => Math.abs(p.x - rc.x) < 1e-6)
const far = joins.length ? Math.min(...joins.map((p) => down * (p.y - rc.y))) : tl
const ty = rc.y + down * Math.max(...joins.map((p) => down * (p.y - rc.y)), 0) + down * 3
const r3 = (p: P) => ({ x: +p.x.toFixed(3), y: +p.y.toFixed(3) })
const path = [r3({ x: rc.x, y: Math.abs(ty - rc.y) > tl + 1.5 ? trunk.a.y : ty }), r3(rc)]
const branches = tree.slice(1).map((t) => t.pts.map(r3))
const uncovered = nets.map((n: any, i: number) => (covered.has(i) ? "" : n.name)).filter(Boolean)
await Bun.write(`${out}/field-guide-p7.json`, JSON.stringify({ path, branches, failed: [], uncovered }, null, 1))
console.log(JSON.stringify({ ms: Math.round(performance.now() - T0), lines: branches.length, covered: covered.size, of: nets.length, uncovered, far }))
if (process.env.PROF) { const o: string[] = []; for (let y = 35; y >= -10; y -= 1) o.push(`${y}:${clr({ x: rc.x, y }).toFixed(1)}`); console.log(o.join(" ")) }
if (process.env.PROF) {
  const ev = evalTree(lines); const tt = totals(lines, ev.perLine)
  console.log(lines.map((ln, q) => `${q}: parent ${ln.parent} own ${ev.perLine[q]} total ${tt[q]} join ${JSON.stringify(ln.pts.at(-1))}`).join("\n"))
  const joinsT = lines.slice(1).map((ln, q) => ({ p: ln.pts.at(-1)!, n: tt[q + 1]!, par: ln.parent })).filter((j) => j.par === 0)
  console.log("trunkCheck final", trunkCheck(joinsT), JSON.stringify(trunk))
}

// prefactored heat solver vs the iterative one on mixer p7: same field? how fast?
import { makeGrid, rasterize, cellAt, heatDistance, edt } from "./field"
import { shapesOf, LAYERS, busEnds } from "./board"
import { makeHeatSolver } from "./heat-direct"
const { srj } = await Bun.file(`${import.meta.dir}/out/p7.srj.json`).json()
const bus = busEnds(srj, "STRIPS")[0]!
const row = { x: bus.a.reduce((s, p) => s + p.x, 0) / bus.a.length, y: bus.a.reduce((s, p) => s + p.y, 0) / bus.a.length }
for (const h of (process.env.HS ?? "1,0.5").split(",").map(Number)) {
  const g = makeGrid(srj.bounds, h, 1)
  const blocked = rasterize(g, shapesOf(srj, LAYERS(srj.layerCount)), 0.25, srj.outline, 0.3)
  const free = new Uint8Array(g.n); for (let k = 0; k < g.n; k++) free[k] = blocked[k] ? 0 : 1
  const src = cellAt(g, row); free[src] = 1
  const S = makeHeatSolver({ g, free })
  const d = S.distance([src])
  const it = heatDistance({ g, free, sources: [src] })
  let sum = 0, cnt = 0, mx = 0
  for (let k = 0; k < g.n; k++) if (Number.isFinite(d.phi[k]!) && Number.isFinite(it.phi[k]!)) { const e = Math.abs(d.phi[k]! - it.phi[k]!); sum += e; cnt++; mx = Math.max(mx, e) }
  const t0 = performance.now()
  for (const p of bus.b) S.distance([cellAt(g, p)])
  const per = (performance.now() - t0) / bus.b.length
  console.log(JSON.stringify({ h, grid: `${g.nx}x${g.ny}`, N: S.N, band: S.bandwidth, factorMs: Math.round(S.factorMs), queryMs: +d.ms.toFixed(1), perPadMs: +per.toFixed(1), all32Ms: Math.round(per * 32), iterativeMs: Math.round(it.stats.ms), meanDiffMm: +(sum / cnt).toFixed(3), maxDiffMm: +mx.toFixed(2) }))
  if (h === 1) await Bun.write(`${import.meta.dir}/out/t2-h1.json`, JSON.stringify({ g, free: [...free], phiD: [...d.phi].map(v => Number.isFinite(v) ? +v.toFixed(2) : -1), phiI: [...it.phi].map(v => Number.isFinite(v) ? +v.toFixed(2) : -1) }))
}

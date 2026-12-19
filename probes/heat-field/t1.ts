import { makeGrid, rasterize, heatClearance, edt } from "./field"
import { shapesOf, LAYERS } from "./board"
const { srj } = await Bun.file(`${import.meta.dir}/out/${process.argv[2] ?? "p7"}.srj.json`).json()
const h = +(process.argv[3] ?? 0.5)
const layers = LAYERS(srj.layerCount)
const g = makeGrid(srj.bounds, h, 1)
const blocked = rasterize(g, shapesOf(srj, layers), 0.1 + 0.2, srj.outline)
const t0 = performance.now()
const hc = heatClearance(g, blocked)
console.log("grid", g.nx, g.ny, "heat", hc.stats, Math.round(performance.now() - t0), "ms")
const ex = edt(g, blocked)
let s = 0, n = 0, mx = 0; const errs: number[] = []
for (let k = 0; k < g.n; k++) if (!blocked[k] && ex[k]! < 10) { const e = hc.D[k]! - ex[k]!; s += Math.abs(e); n++; errs.push(Math.abs(e)) }
errs.sort((a, b) => a - b)
console.log("D heat vs exact (cells within 10 mm): mean abs err", (s / n).toFixed(3), "mm, p95", errs[Math.floor(n * 0.95)]!.toFixed(3), "max", errs[n - 1]!.toFixed(3))

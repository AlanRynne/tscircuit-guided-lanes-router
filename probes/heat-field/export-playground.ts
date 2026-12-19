/** Data and the field code for the playground page (playground/). */
import { shapesOf, LAYERS, busEnds } from "./board"
const dir = import.meta.dir
const { srj } = await Bun.file(`${dir}/out/p7.srj.json`).json()
const layers = LAYERS(srj.layerCount)
const shapes = shapesOf(srj, layers).filter((s) => s.layers.includes(0)).map((s) => ({ ...s, layers: [0], x: +s.x.toFixed(3), y: +s.y.toFixed(3) }))
const bus = busEnds(srj, "STRIPS")[0]!
const guide = await Bun.file(`${dir}/out/p7-heat-guide.json`).json()
await Bun.write(`${dir}/playground/p7.json`, JSON.stringify({ bounds: srj.bounds, outline: srj.outline, shapes, row: bus.a.map((p: any) => ({ x: p.x, y: p.y })), taps: bus.b.map((p: any) => ({ x: +p.x.toFixed(3), y: +p.y.toFixed(3) })), guide: { path: guide.path, branches: guide.branches } }))
const r = await Bun.build({ entrypoints: [`${dir}/playground-entry.ts`], outdir: `${dir}/playground`, naming: "heat.js", format: "esm", minify: false, target: "browser" })
console.log(r.success, r.logs)

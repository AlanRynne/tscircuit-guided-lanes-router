import { convertCircuitJsonToPcbSvg } from "circuit-to-svg"
import { Resvg } from "@resvg/resvg-js"
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
/** PCB PNG of a window (board mm), inner-layer pours hidden so top/bottom copper is visible. */
export function shot(cj: any[], path: string, view?: { minX: number; minY: number; maxX: number; maxY: number }, width = 1400) {
  const vis = cj.filter((e) => !(e.type === "pcb_copper_pour" && String(e.layer).startsWith("inner")))
  const w = view ? width : 1600, h = view ? Math.round((width * (view.maxY - view.minY)) / (view.maxX - view.minX)) : 1200
  const svg = convertCircuitJsonToPcbSvg(vis as any, { width: w, height: h, ...(view ? { viewport: view } : {}) } as any)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, new Resvg(svg, { fitTo: { mode: "width", value: w }, background: "#000" }).render().asPng())
}
if (import.meta.main) {
  const [file, out, ...v] = process.argv.slice(2)
  const cj = JSON.parse(await Bun.file(file).text())
  shot(cj, out, v.length ? { minX: +v[0], minY: +v[1], maxX: +v[2], maxY: +v[3] } : undefined)
}

import { convertCircuitJsonToPcbSvg } from "circuit-to-svg"
import { Resvg } from "@resvg/resvg-js"
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"

/** Write the board's PCB view as SVG, and as PNG when `png` is set. */
export function writePcbSnapshot(circuitJson: any[], svgPath: string, png?: { path: string; width?: number }) {
  const svg = convertCircuitJsonToPcbSvg(circuitJson as any)
  mkdirSync(dirname(svgPath), { recursive: true })
  writeFileSync(svgPath, svg)
  if (png) {
    const r = new Resvg(svg, { fitTo: { mode: "width", value: png.width ?? 1600 }, background: "#000" })
    mkdirSync(dirname(png.path), { recursive: true })
    writeFileSync(png.path, r.render().asPng())
  }
  return svg
}

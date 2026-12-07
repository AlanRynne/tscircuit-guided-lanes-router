import { chromium } from "playwright"
import { readFileSync } from "node:fs"
/** Crop a board SVG to a window in board mm (board centred at 0,0, size bw x bh), top copper see-through. */
export async function crop(svgPath: string, out: string, bw: number, bh: number, win: { x0: number; x1: number; y0: number; y1: number }, width = 1600, title?: string, only?: "top" | "bottom") {
  let svg = readFileSync(svgPath, "utf8")
  const m = svg.match(/class="pcb-board" d="M ([\d.]+) ([\d.]+) L ([\d.]+) [\d.]+ L [\d.]+ ([\d.]+)/)!
  const [xl, yb, xr, yt] = [+m[1]!, +m[2]!, +m[3]!, +m[4]!]
  const sx = (xr - xl) / bw
  const X = (x: number) => xl + (x + bw / 2) * sx
  const Y = (y: number) => yb - (y + bh / 2) * sx
  const vb = `${X(win.x0)} ${Y(win.y1)} ${(win.x1 - win.x0) * sx} ${(win.y1 - win.y0) * sx}`
  const h = Math.round((width * (win.y1 - win.y0)) / (win.x1 - win.x0))
  svg = svg.replace(/<svg([^>]*) width="\d+" height="\d+"/, `<svg$1 width="${width}" height="${h}" viewBox="${vb}"`)
  // Top copper drawn see-through so the bottom lanes under it show.
  svg = svg.replace(/(<path class="pcb-trace"[^>]*data-pcb-layer="top")/g, '$1 opacity="0.75"')
  svg = svg.replace(/(<path class="pcb-trace"[^>]*data-pcb-layer="bottom")/g, '$1 stroke-dasharray="none"')
  if (only) svg = svg.replace(new RegExp(`<path class="pcb-trace"[^>]*data-pcb-layer="${only === "top" ? "bottom" : "top"}"[^>]*/>`, "g"), "")
  if (title) svg = svg.replace("</svg>", `<text x="${X(win.x0) + 0.4 * sx}" y="${Y(win.y1) + 0.5 * sx}" fill="#ddd" font-size="${0.32 * sx}" font-family="sans-serif">${title}</text></svg>`)
  const b = await chromium.launch()
  const pg = await b.newPage({ viewport: { width, height: h }, deviceScaleFactor: 1 })
  await pg.setContent(`<html><body style="margin:0;background:#000">${svg}</body></html>`)
  await pg.screenshot({ path: out })
  await b.close()
}
if (import.meta.main) {
  const [svg, out, bw, bh, x0, x1, y0, y1, only, ...t] = process.argv.slice(2)
  await crop(svg!, out!, +bw!, +bh!, { x0: +x0!, x1: +x1!, y0: +y0!, y1: +y1! }, 1600, t.join(" ") || undefined, only === "all" ? undefined : (only as any))
}

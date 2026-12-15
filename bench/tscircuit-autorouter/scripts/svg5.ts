// Side-by-side SVGs for a hand-guided job: /tmp/hand/<id>.{def,ours}.svg (guide drawn green).
import { readFileSync, writeFileSync } from "fs"
import { convertSrjToGraphicsObject } from "/tmp/ext/ar/lib/utils/convertSrjToGraphicsObject"
import { getSvgFromGraphicsObject } from "graphics-debug"
const [id, crop] = process.argv.slice(2)
const base = id.split("#")[0]
const srj = JSON.parse(readFileSync(`/tmp/jobs/${base}.json`, "utf8"))
const h = JSON.parse(readFileSync(`/tmp/hand/${id}.json`, "utf8"))
const d = JSON.parse(readFileSync(`/tmp/routes/${base}.def.json`, "utf8"))
let view = srj
if (crop) {
  const pts: any[] = [...srj.connections.flatMap((c: any) => c.pointsToConnect), ...h.traces.flatMap((t: any) => t.route), ...d.traces.flatMap((t: any) => t.route)]
  const bb = { minX: Math.min(...pts.map((p) => p.x)) - 2, maxX: Math.max(...pts.map((p) => p.x)) + 2, minY: Math.min(...pts.map((p) => p.y)) - 2, maxY: Math.max(...pts.map((p) => p.y)) + 2 }
  view = { ...srj, bounds: bb, obstacles: srj.obstacles.filter((o: any) => o.center.x + o.width / 2 > bb.minX && o.center.x - o.width / 2 < bb.maxX && o.center.y + o.height / 2 > bb.minY && o.center.y - o.height / 2 < bb.maxY) }
}
writeFileSync(`/tmp/hand/${id}.def.svg`, getSvgFromGraphicsObject(convertSrjToGraphicsObject({ ...view, traces: d.traces }) as any, { backgroundColor: "white" } as any))
const g: any = convertSrjToGraphicsObject({ ...view, traces: h.traces }); g.lines = g.lines ?? []
for (const p of [h.guide, ...(h.branches ?? [])]) g.lines.push({ points: p, strokeColor: "rgba(0,170,80,0.9)", strokeWidth: 0.2, strokeDash: "0.8 0.5" })
writeFileSync(`/tmp/hand/${id}.ours.svg`, getSvgFromGraphicsObject(g, { backgroundColor: "white" } as any))
const r = JSON.parse(readFileSync(`/tmp/res/${base}.def.json`, "utf8"))
console.log(JSON.stringify({ id, ours: h.r, def: { vias: r.vias, len: r.len, ms: r.ms, drc: r.drc } }))

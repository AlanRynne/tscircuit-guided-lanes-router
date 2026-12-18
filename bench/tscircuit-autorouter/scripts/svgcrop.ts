// Like svgauto.ts, but cropped to the routed bus (+4 mm).
import { readFileSync, writeFileSync } from "fs"
import { convertSrjToGraphicsObject } from "/tmp/ext/ar/lib/utils/convertSrjToGraphicsObject"
import { getSvgFromGraphicsObject } from "graphics-debug"
const [id, name, src] = process.argv.slice(2)
const srj = JSON.parse(readFileSync(`/tmp/jobs/${id}.json`, "utf8"))
const h = JSON.parse(readFileSync(src ?? `/tmp/ap/${id}.json`, "utf8"))
const hb = process.env.BBOX_FROM ? JSON.parse(readFileSync(process.env.BBOX_FROM, "utf8")) : h
const pts = [...(hb.guide ?? []), ...hb.traces.flatMap((t: any) => t.route)]
const m = 4, b = { minX: Math.min(...pts.map((p: any) => p.x)) - m, maxX: Math.max(...pts.map((p: any) => p.x)) + m, minY: Math.min(...pts.map((p: any) => p.y)) - m, maxY: Math.max(...pts.map((p: any) => p.y)) + m }
const inb = (o: any) => o.center.x + o.width / 2 > b.minX && o.center.x - o.width / 2 < b.maxX && o.center.y + o.height / 2 > b.minY && o.center.y - o.height / 2 < b.maxY
const s2 = { ...srj, bounds: b, obstacles: srj.obstacles.filter(inb), connections: [], traces: h.traces, outline: undefined }
const g: any = convertSrjToGraphicsObject(s2); g.lines = g.lines ?? []
if (h.guide) g.lines.push({ points: h.guide, strokeColor: "rgba(0,170,80,0.9)", strokeWidth: 0.15, strokeDash: "0.6 0.4" })
g.rects = (g.rects ?? []).filter((r: any) => !(r.width > (b.maxX - b.minX) * 0.9))
writeFileSync(`/tmp/ap/shots/${name}.svg`, getSvgFromGraphicsObject(g, { backgroundColor: "white" } as any))

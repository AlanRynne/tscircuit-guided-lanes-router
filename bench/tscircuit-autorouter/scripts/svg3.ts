import { readFileSync, writeFileSync, existsSync } from "fs"
import { convertSrjToGraphicsObject } from "/tmp/ext/ar/lib/utils/convertSrjToGraphicsObject"
import { getSvgFromGraphicsObject } from "graphics-debug"
const [id, out] = process.argv.slice(2)
const srj = JSON.parse(readFileSync(`/tmp/jobs/${id}.json`, "utf8"))
const R: any = { ours: JSON.parse(readFileSync(`/tmp/routes/${id}.ours.json`, "utf8")), def: existsSync(`/tmp/routes/${id}.def.json`) ? JSON.parse(readFileSync(`/tmp/routes/${id}.def.json`, "utf8")) : { traces: [] } }
const pts: any[] = []
for (const c of srj.connections) pts.push(...c.pointsToConnect)
for (const w of ["ours", "def"]) for (const t of R[w].traces) pts.push(...t.route)
const m = 2
const bb = { minX: Math.min(...pts.map((p) => p.x)) - m, maxX: Math.max(...pts.map((p) => p.x)) + m, minY: Math.min(...pts.map((p) => p.y)) - m, maxY: Math.max(...pts.map((p) => p.y)) + m }
const inBox = (o: any) => o.center.x + o.width / 2 > bb.minX && o.center.x - o.width / 2 < bb.maxX && o.center.y + o.height / 2 > bb.minY && o.center.y - o.height / 2 < bb.maxY
for (const w of ["ours", "def"]) {
  const g: any = convertSrjToGraphicsObject({ ...srj, bounds: bb, obstacles: srj.obstacles.filter(inBox), traces: R[w].traces })
  writeFileSync(`${out}.${w}.svg`, getSvgFromGraphicsObject(g, { backgroundColor: "white" } as any))
}

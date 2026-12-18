import { readFileSync, writeFileSync } from "fs"
import { convertSrjToGraphicsObject } from "/tmp/ext/ar/lib/utils/convertSrjToGraphicsObject"
import { getSvgFromGraphicsObject } from "graphics-debug"
const [s] = process.argv.slice(2)
const id = `dataset-srj12-bus-routing__circuits~sample${s}~sample${s}.circuit.simple-route__B0`
const srj = JSON.parse(readFileSync(`/tmp/jobs/${id}.json`, "utf8"))
const h = JSON.parse(readFileSync(`/tmp/hand/${s}.json`, "utf8"))
const d = JSON.parse(readFileSync(`/tmp/routes/${id}.def.json`, "utf8"))
const g1: any = convertSrjToGraphicsObject({ ...srj, traces: d.traces })
writeFileSync(`/tmp/hand/${s}.def.svg`, getSvgFromGraphicsObject(g1, { backgroundColor: "white" } as any))
const g2: any = convertSrjToGraphicsObject({ ...srj, traces: h.traces }); g2.lines = g2.lines ?? []
g2.lines.push({ points: h.guide, strokeColor: "rgba(0,170,80,0.9)", strokeWidth: 0.2, strokeDash: "0.8 0.5" })
writeFileSync(`/tmp/hand/${s}.ours.svg`, getSvgFromGraphicsObject(g2, { backgroundColor: "white" } as any))
const r = JSON.parse(readFileSync(`/tmp/res/${id}.def.json`, "utf8"))
console.log(JSON.stringify({ s, ours: h.r, def: { vias: r.vias, len: r.len, ms: r.ms, drc: r.drc } }))

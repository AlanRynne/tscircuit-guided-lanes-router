// Route one bus with a hand-drawn guide and score it with tscircuit-autorouter's relaxed DRC.
// bun scripts/hand.ts <jobId>   (guide from guides/hand-guides.json; job SRJ from /tmp/jobs, see README)
import { readFileSync, writeFileSync, mkdirSync } from "fs"
import { solveGuidedLanes } from "/home/user/tscircuit-guided-lanes-router/src/index"
import { evaluateRelaxedDrc } from "/tmp/ext/ar/lib/testing/evaluate-relaxed-drc"
const [id] = process.argv.slice(2)
const srj = JSON.parse(readFileSync(`/tmp/jobs/${id.split("#")[0]}.json`, "utf8"))
const entry = JSON.parse(readFileSync(new URL("../guides/hand-guides.json", import.meta.url), "utf8"))[id]
const bus = srj.buses[0].busId
const t0 = performance.now()
mkdirSync("/tmp/hand", { recursive: true })
try {
  const { traces } = solveGuidedLanes(srj, { bundles: [{ bus, path: entry.path, maxUncoupled: "15mm", ...(entry.extra ?? {}) }] } as any)
  const ms = Math.round(performance.now() - t0)
  const errs = evaluateRelaxedDrc({ inputSrj: srj, srjWithPointPairs: srj, routedTraces: traces }).errors as any[]
  const vias = traces.reduce((k: number, t: any) => k + t.route.filter((p: any) => p.route_type === "via").length, 0)
  const len = traces.reduce((k: number, t: any) => { let L = 0; for (let i = 1; i < t.route.length; i++) L += Math.hypot(t.route[i].x - t.route[i - 1].x, t.route[i].y - t.route[i - 1].y); return k + L }, 0)
  const routed = new Set(traces.map((t: any) => t.connection_name)).size
  const r = { id, ok: errs.length === 0 && routed === srj.connections.length, routed, lines: srj.connections.length, drc: errs.length, drcFirst: errs.slice(0, 2).map((e) => e.message), vias, len: Math.round(len * 10) / 10, ms }
  writeFileSync(`/tmp/hand/${id}.json`, JSON.stringify({ traces, guide: entry.path, r }))
  console.log(JSON.stringify(r))
} catch (e: any) { console.log(JSON.stringify({ id, ok: false, code: e.code, err: String(e.message).slice(0, 400) })) }

/**
 * Route a mixer problem's lane phase with guided-lanes, tscircuit's default router and tscircuit's bus-lanes router; compare.
 * bun mixer/compare.tsx p1 [only]   (only: a label prefix, e.g. "guided", "tscircuit d", "tscircuit b")
 * The guided-lanes picture has the guides each bus was routed on drawn on top (yellow).
 */
import React from "react"
import { RootCircuit } from "@tscircuit/core"
import { runAllRoutingChecks } from "@tscircuit/checks"
import { guidedLanes } from "../src"
import { dir, dist, pointSegDist, turnDeg } from "../src/geometry"
import { writePcbSnapshot } from "../tests/fixtures/snapshot"
import { problems } from "./problems"
import { overlayGuides } from "../scripts/guides-snapshot"
import type { BundleInput } from "../src"

const id = process.argv[2] ?? "p1"
const only = process.argv[3]
const P = problems[id]
const guides: BundleInput[] = []
const variants: [string, any][] = [
  ["guided-lanes", P.phases((i, bundles) => <autoroutingphase key={i} name={`lanes${i}`} phaseIndex={i} algorithmFn={guidedLanes({ bundles, onReport: (r) => { guides.push(...(r.guides ?? bundles)); console.log(JSON.stringify(r.bundles.map((b) => [b.bundle, b.warnings, b.tree && { path: b.tree.path, branches: b.tree.branches }]))); for (const b of r.bundles) console.log(`METRICS ${b.bundle}: length ${b.totalLength.toFixed(1)} mm, bends ${b.bends}, longest line ${b.longestLine.toFixed(1)} mm, detour max ${Math.max(...b.lanes.map((l) => l.detour)).toFixed(2)} mean ${(b.lanes.reduce((a, l) => a + l.detour, 0) / b.lanes.length).toFixed(2)}, grouped mean ${(100 * b.lanes.reduce((a, l) => a + l.grouped, 0) / b.lanes.length).toFixed(0)}% min ${(100 * Math.min(...b.lanes.map((l) => l.grouped))).toFixed(0)}%`) } })} />)],
  ["tscircuit default", P.phases((i) => <autoroutingphase key={i} name={`lanes${i}`} phaseIndex={i} />)],
  ["tscircuit bus-lanes", P.phases((i) => <autoroutingphase key={i} name={`lanes${i}`} phaseIndex={i} autorouter="bus-lanes" />)],
]
const rows: Record<string, any>[] = []
for (const [label, phase] of variants) {
  if (only && !label.startsWith(only)) continue
  const t0 = performance.now()
  const c = new RootCircuit()
  c.add(P.board(phase))
  let crashed = ""
  await c.renderUntilSettled().catch((e: any) => (crashed = String(e?.message ?? e)))
  const ms = Math.round(performance.now() - t0)
  const cj = c.getCircuitJson() as any[]
  const names = new Map(cj.filter((e) => e.type === "source_trace").map((e) => [e.source_trace_id, e.name ?? ""]))
  const wanted = [...names].filter(([, n]) => P.lines.includes(String(n))).map(([sid]) => sid)
  const traces = cj.filter((e) => e.type === "pcb_trace" && wanted.includes(e.source_trace_id))
  let length = 0, top = 0, vias = 0, bends = 0
  for (const t of traces) {
    const r = t.route as any[]
    for (let i = 0; i < r.length - 1; i++) {
      if (r[i].route_type === "via") vias++
      if (r[i].route_type !== "wire" || r[i + 1].route_type !== "wire" || r[i].layer !== r[i + 1].layer) continue
      const d = dist(r[i], r[i + 1])
      length += d
      if (r[i].layer === "top") top += d
    }
    if (r[r.length - 1]?.route_type === "via") vias++
    const w = r.filter((q) => q.route_type === "wire")
    for (let i = 1; i < w.length - 1; i++) {
      if (dist(w[i - 1], w[i]) < 1e-6 || dist(w[i], w[i + 1]) < 1e-6) continue
      if (Math.abs(turnDeg(dir(w[i - 1], w[i]), dir(w[i], w[i + 1]))) > 1) bends++
    }
  }
  const segs = traces.flatMap((t) => (t.route as any[]).flatMap((a, i, r) => { const b = r[i + 1]; return a.route_type === "wire" && b?.route_type === "wire" && a.layer === b.layer ? [{ id: t.source_trace_id, a, b, layer: a.layer }] : [] }))
  let grouped = 0
  for (const s0 of segs) {
    const L = dist(s0.a, s0.b), n = Math.max(1, Math.ceil(L / 0.5))
    for (let k = 0; k < n; k++) {
      const t = (k + 0.5) / n, q = { x: s0.a.x + (s0.b.x - s0.a.x) * t, y: s0.a.y + (s0.b.y - s0.a.y) * t }
      if (segs.some((o) => o.id !== s0.id && o.layer === s0.layer && pointSegDist(q, o.a, o.b) <= 1.0)) grouped += L / n
    }
  }
  // A line also counts when its own port ends a trace: a merged net's trace is filed under the source trace of the pad it starts at.
  const portOf = new Map(cj.filter((e) => e.type === "pcb_port").map((e) => [e.pcb_port_id, e.source_port_id]))
  const reached = new Set(cj.filter((e) => e.type === "pcb_trace").flatMap((t) => (t.route as any[]).flatMap((r) => [r.start_pcb_port_id, r.end_pcb_port_id]).filter(Boolean).map((id: string) => portOf.get(id))))
  const routedIds = new Set(traces.map((t) => t.source_trace_id))
  for (const e of cj) if (e.type === "source_trace" && wanted.includes(e.source_trace_id) && e.connected_source_port_ids.some((id: string) => reached.has(id))) routedIds.add(e.source_trace_id)
  const routed = routedIds.size
  const errors = cj.filter((e) => String(e.type).endsWith("_error"))
  const drc = (await runAllRoutingChecks(cj as any)) as any[]
  const tag = `${id}-${label.replace(/\W+/g, "-")}`
  writePcbSnapshot(label === "guided-lanes" ? overlayGuides(cj, guides) : cj, `mixer/out/${tag}.svg`, { path: `screenshots/mixer/${tag}.png`, width: 1600 })
  await Bun.write(`mixer/out/${tag}.json`, JSON.stringify(cj))
  for (const e of errors.slice(0, 6)) console.log(label, "ERR", e.type, String(e.message).slice(0, 200))
  for (const e of drc.slice(0, 6)) console.log(label, "DRC", e.type, String(e.message).slice(0, 160))
  rows.push({ router: label, routed: `${routed}/${wanted.length}`, "length mm": Math.round(length), "on top %": length ? Math.round((100 * top) / length) : 0,
    "grouped %": length ? Math.round((100 * grouped) / length) : 0, vias, bends, errors: errors.length + (crashed ? 1 : 0), drc: drc.length, ms })
}
console.table(rows)

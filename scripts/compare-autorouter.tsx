/**
 * Route a fixture's phase 1 three ways and compare: guided-lanes (as the fixture configures it),
 * tscircuit's default autorouter, and its built-in bus_lanes. Earlier phases are the same in all three.
 * Usage: bun scripts/compare-autorouter.tsx <fixture id>
 */
import { RootCircuit } from "@tscircuit/core"
import { runAllRoutingChecks } from "@tscircuit/checks"
import { allFixtures } from "../examples/fixtures"
import { guidedLanes } from "../src"
import { dir, dist, pointSegDist, turnDeg } from "../src/geometry"
import { writePcbSnapshot } from "../tests/fixtures/snapshot"

const id = process.argv[2] ?? "MATRIX-SKETCH"
const f = allFixtures.find((x) => x.id === id)!
const lanes = guidedLanes({ bundles: f.bundles })
const variants: [string, any][] = [
  ["guided-lanes", <autoroutingphase name="lanes" phaseIndex={1} algorithmFn={lanes} />],
  ["tscircuit default", <autoroutingphase name="lanes" phaseIndex={1} />],
  ["tscircuit bus-lanes", <autoroutingphase name="lanes" phaseIndex={1} autorouter="bus-lanes" />],
]
const rows: Record<string, any>[] = []
for (const [label, phase] of variants) {
  const t0 = performance.now()
  const c = new RootCircuit()
  // The schematic has no effect on the PCB and is most of the render on some boards (CROSS-2L: 26 of 27 s).
  c.schematicDisabled = true
  c.add(f.board(phase, label === "guided-lanes" ? lanes : undefined))
  let crashed = ""
  await c.renderUntilSettled().catch((e: any) => (crashed = String(e?.message ?? e)))
  const ms = Math.round(performance.now() - t0)
  const cj = c.getCircuitJson() as any[]
  // Phase 1's traces: the bundle's members, named L_*.
  const names = new Map(cj.filter((e) => e.type === "source_trace").map((e) => [e.source_trace_id, e.name ?? ""]))
  const wanted = [...names].filter(([, n]) => String(n).startsWith("L_")).map(([sid]) => sid)
  const traces = cj.filter((e) => e.type === "pcb_trace" && wanted.includes(e.source_trace_id))
  let length = 0
  let top = 0
  let vias = 0
  let bends = 0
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
  // Grouped: the share of length that runs within 1 mm of another of these lines on the same layer.
  const segs = traces.flatMap((t) =>
    (t.route as any[]).flatMap((a, i, r) => {
      const b = r[i + 1]
      return a.route_type === "wire" && b?.route_type === "wire" && a.layer === b.layer ? [{ id: t.source_trace_id, a, b, layer: a.layer }] : []
    }),
  )
  let grouped = 0
  for (const s0 of segs) {
    const L = dist(s0.a, s0.b)
    const n = Math.max(1, Math.ceil(L / 0.5))
    for (let k = 0; k < n; k++) {
      const t = (k + 0.5) / n
      const q = { x: s0.a.x + (s0.b.x - s0.a.x) * t, y: s0.a.y + (s0.b.y - s0.a.y) * t }
      if (segs.some((o) => o.id !== s0.id && o.layer === s0.layer && pointSegDist(q, o.a, o.b) <= 1.0)) grouped += L / n
    }
  }
  const routed = new Set(traces.map((t) => t.source_trace_id)).size
  const errors = cj.filter((e) => String(e.type).endsWith("_error"))
  const drc = await runAllRoutingChecks(cj as any)
  const file = `screenshots/compare/${id}-${label.replace(/\W+/g, "-")}.png`
  writePcbSnapshot(cj, `snapshots/compare/${id}-${label.replace(/\W+/g, "-")}.svg`, { path: file, width: 2000 })
  rows.push({
    router: label,
    routed: `${routed}/${wanted.length}`,
    "length mm": Math.round(length),
    "on top %": length ? Math.round((100 * top) / length) : 0,
    "grouped %": length ? Math.round((100 * grouped) / length) : 0,
    vias,
    bends,
    errors: errors.length + (crashed ? 1 : 0),
    drc: drc.length,
    ms,
    note: (crashed || errors[0]?.message || "").slice(0, 60),
  })
}
console.table(rows)

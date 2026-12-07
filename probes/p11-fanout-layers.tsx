/**
 * Phase 3 J probe: what core 0.0.2506 writes for a <fanout> region's exit layers and vias, and what the
 * next phase is handed. Prints, per case, each exit (layer, position), each fanout trace's layers and vias,
 * and any pcb_via elements. Run: bun probes/p11-fanout-layers.tsx
 */
import { RootCircuit } from "@tscircuit/core"
import { PadRow, laneNames, laneTraces } from "../examples/lib"

const N = 8
const cases: Record<string, any> = Object.fromEntries(Object.entries({
  "row, layers top+bottom": { layers: ["top", "bottom"] },
  "row, bottom only": { layers: ["bottom"] },
  "qfn, default": { qfn: true },
  "qfn, layers top+bottom": { qfn: true, layers: ["top", "bottom"] },
  "qfn, bottom only": { qfn: true, layers: ["bottom"] },
  "qfn, top only": { qfn: true, layers: ["top"] },
  "qfn, bottom only, padding 3mm": { qfn: true, layers: ["bottom"], padding: "3mm" },
  "qfn64 16 lines, top+bottom": { qfn: true, n: 16, first: 33, fp: "qfn64_p0.4mm_pw0.2mm_pl0.6mm", layers: ["top", "bottom"], padding: "2.5mm" },
  "corner top_right": { qfn: true, dir: "top_right", padding: "2mm" },
  "corner center_right": { qfn: true, dir: "center_right", padding: "2mm" },
  "qfn64 16 lines, default": { qfn: true, n: 16, first: 33, fp: "qfn64_p0.4mm_pw0.2mm_pl0.6mm", padding: "2.5mm" },
}).filter(([k]) => !process.argv[2] || k.includes(process.argv[2])))
for (const [name, o] of Object.entries(cases)) {
  const N = o.n ?? 8
  let srj: any
  const c = new RootCircuit()
  c.add(
    <board width="70mm" height="40mm">
      <autoroutingphase name="lanes" phaseIndex={1} algorithmFn={async (s: any) => { srj = s; throw new Error("probe") }} />
      <fanout name="FO" pcbX={-20} pcbY={0} padding={o.padding ?? "1.5mm"} busFanoutDirections={{ BUS: o.dir ?? "rightside_center" }} fanoutRoutingLayers={o.layers}>
        {o.qfn ? <chip name="U1" footprint={o.fp ?? "qfn32_p0.4mm_pw0.2mm_pl0.6mm"} /> : <PadRow name="U1" n={N} pitch={0.5} padLength={0.8} padWidth={0.25} x={0} y={0} />}
      </fanout>
      <PadRow name="J2" n={N} x={25} y={0} pitch={1} />
      {o.qfn
        ? Array.from({ length: N }, (_, k) => <trace key={k} name={`L${k + 1}`} from={`.U1 > .pin${k + (o.first ?? 17)}`} to={`.J2 > .pin${k + 1}`} routingPhaseIndex={1} />)
        : laneTraces("L", N, "U1", "J2", undefined, 1)}
      <bus name="BUS" routingPhaseIndex={1} connections={laneNames("L", N)} />
    </board>,
  )
  try { await c.renderUntilSettled() } catch (e) { console.log(name, "render threw", String(e).slice(0, 200)) }
  const cj = c.getCircuitJson() as any[]
  console.log(`\n== ${name}`)
  for (const e of cj.filter((e) => String(e.type).endsWith("_error") && !String(e.message).includes("probe"))) console.log("  error", e.type, String(e.message).slice(0, 200))
  for (const conn of srj?.connections ?? []) {
    const p = conn.pointsToConnect[0]
    console.log("  exit", conn.name, p.pointId, p.layer, p.layers, p.x.toFixed(3), p.y.toFixed(3))
  }
  for (const t of srj?.traces ?? []) {
    const layers = [...new Set(t.route.map((r: any) => r.layer ?? `${r.from_layer}->${r.to_layer}`))]
    const vias = t.route.filter((r: any) => r.route_type === "via")
    console.log("  trace", t.pcb_trace_id, t.connection_name, JSON.stringify(t.connectsTo), layers.join(","), vias.length ? JSON.stringify(vias) : "")
  }
  console.log("  pcb_via", cj.filter((e) => e.type === "pcb_via").length, "pcb_breakout_point", cj.filter((e) => e.type === "pcb_breakout_point").map((b) => JSON.stringify(b)).slice(0, 2))
  console.log("  srj obstacles (fanout keepouts):", (srj?.obstacles ?? []).filter((o: any) => o.isFanoutSourceKeepout).length, "via obstacles:", (srj?.obstacles ?? []).filter((o: any) => /via/.test(o.obstacleId ?? "")).length)
}

/**
 * Probe 13 (two-row pad entry prototype): a 16-line bus from a one-row header into a 2x8 connector whose rows
 * are too tight to pass a trace between pads. Row A lanes stay on top; row B lanes drop to the bottom, pass
 * under row A, and come back up through a via next to their pad (src/dualrow.ts).
 *   bun probes/p13-dual-row.tsx [baseline|inside|outside] [pitch]
 */
import React, { type ReactElement } from "react"
import { RootCircuit } from "@tscircuit/core"
import { runAllRoutingChecks } from "@tscircuit/checks"
import { solveGuidedLanes } from "../src"
import { escapeFarRow, joinEscapes, type DualRowOptions } from "../src/dualrow"
import { writePcbSnapshot } from "../tests/fixtures/snapshot"
import { PadRow, Pads, laneNames, laneTraces } from "../examples/lib"

const mode = (process.argv[2] ?? "inside") as "baseline" | "inside" | "outside"
const C = Number(process.argv[3] ?? 0.5)
const VIA = process.argv[4] ? Number(process.argv[4]) : undefined
const N = 8, ROW = 3.0, PAD_W = C * 0.6
const dual = Array.from({ length: 2 * N }, (_, i) => ({ x: i < N ? -ROW / 2 : ROW / 2, y: ((i % N) - (N - 1) / 2) * C, w: 1.0, h: PAD_W }))
const board = (phase: ReactElement) => (
  <board width="50mm" height="20mm">
    {phase}
    <PadRow name="J1" n={2 * N} pitch={C} padLength={1.2} padWidth={PAD_W} x={-20} y={0} />
    <Pads name="J2" x={15} y={0} pads={dual} />
    {laneTraces("D", 2 * N, "J1", "J2")}
    {mode === "baseline" ? (
      <bus name="DATA" routingPhaseIndex={1} pcbTraceWidth="0.15mm" connections={laneNames("D", 2 * N)} />
    ) : (
      <>
        <bus name="ROW_A" routingPhaseIndex={1} pcbTraceWidth="0.15mm" connections={laneNames("D", N)} />
        <bus name="ROW_B" routingPhaseIndex={1} pcbTraceWidth="0.15mm" connections={laneNames("D", 2 * N).slice(N)} />
      </>
    )}
  </board>
)
const DIP = Number(process.env.DIP ?? -12), JOG = Number(process.env.JOG ?? -6)
const yA = -((N / 2) * C), yB = (N / 2) * C
const bundles: any[] =
  mode === "baseline"
    ? [{ bus: "DATA", pcbTraceSpacing: `${C}mm`, path: [{ x: -17, y: 0 }, { x: 12, y: 0 }] }]
    : [
        // Both rows' lanes run side by side on top; only near the connector does row B drop (DIP = where) and slide under row A.
        { bus: "ROW_A", pcbTraceSpacing: `${C}mm`, path: [{ x: -17, y: yA }, { x: JOG, y: yA }, { x: JOG + Math.abs(yA), y: 0 }, { x: 12, y: 0 }] },
        { bus: "ROW_B", pcbTraceSpacing: `${C}mm`, path: [{ x: -17, y: yB }, { x: DIP, y: yB, layer: "bottom" }, { x: JOG, y: yB }, { x: JOG + yB, y: 0 }, { x: mode === "outside" ? 15 : 12, y: 0 }] },
      ]

let report: any
const c = new RootCircuit()
const algorithmFn = async (srj: any) => {
  let traces: any[] = []
  let error: any
  try {
    let input = srj
    let plan: any
    const o: DualRowOptions = { connections: [], approach: { x: 1, y: 0 }, strategy: mode === "outside" ? "outside" : "inside", layer: "top", under: "bottom", width: 0.15, ...(VIA ? { viaDiameter: VIA, viaHoleDiameter: VIA / 2 } : {}) }
    if (mode !== "baseline") {
      o.connections = srj.buses.flatMap((b: any) => b.connectionNames)
      plan = escapeFarRow(srj, o)
      input = plan.srj
      console.log(`near ${plan.near.length}, far ${plan.far.length}, via ${plan.via.pad}/${plan.via.hole}, columns ${plan.columns}`)
    }
    const r = solveGuidedLanes(input, { bundles, onReport: (x) => (report = x) })
    traces = plan ? joinEscapes(r.traces, plan, o) : r.traces
  } catch (e) {
    error = e
  }
  const l: Record<string, Function[]> = {}
  return {
    start: () => setTimeout(() => (error ? (l.error ?? []).forEach((f) => f({ error })) : (l.complete ?? []).forEach((f) => f({ type: "complete", traces }))), 0),
    stop() {},
    on: (e: string, f: Function) => void (l[e] ??= []).push(f),
    solveSync: () => traces,
  }
}
c.add(board(<autoroutingphase name="lanes" phaseIndex={1} algorithmFn={algorithmFn} />))
await c.renderUntilSettled()
const cj = c.getCircuitJson() as any[]
const errs = cj.filter((e) => String(e.type).endsWith("_error")).map((e) => e.message)
const drc = (await runAllRoutingChecks(cj as any)).map((e: any) => e.message)
console.log(`${mode} @ ${C} mm: ${cj.filter((e) => e.type === "pcb_trace").length} traces, ${cj.filter((e) => e.type === "pcb_via").length} vias; errors ${errs.length}; drc ${drc.length}`)
for (const m of [...new Set([...errs, ...drc])].slice(0, 6)) console.log("  " + m.slice(0, 260))
if (report) for (const b of report.bundles) console.log(`  ${b.label ?? b.bus}: skew ${b.skew?.toFixed(3)} lengths ${b.lanes.map((x: any) => x.length.toFixed(1)).join(" ")}`)
writePcbSnapshot(cj, `/tmp/p13-${mode}-${C}-${VIA ?? "min"}.svg`, { path: `/tmp/p13-${mode}-${C}-${VIA ?? "min"}.png`, width: 1600 })

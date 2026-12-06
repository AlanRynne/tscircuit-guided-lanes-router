import React from "react"
import { RootCircuit } from "@tscircuit/core"
import { guidedLanes, GuidedBus } from "../src"

// tscircuit gives a phase's connections to no later phase: a connection a custom phase leaves unrouted
// stays unrouted (pcb_trace_missing_error), even with a default-router phase after it. Run with:
//   bun probes/p10-handoff.tsx none   # phase routes nothing: every trace in it ends up missing
//   bun probes/p10-handoff.tsx pass   # guidedLanes({ unguided: "pass" }): X goes to the default autorouter
const Header = ({ name, x, y }: { name: string; x: number; y: number }) => (
  <chip name={name} pcbX={x} pcbY={y} footprint={
    <footprint>
      {[0, 1, 2, 3].map((k) => (
        <smtpad key={k} shape="rect" width="1.5mm" height="0.6mm" pcbX={0} pcbY={(k - 1.5) * 1.27} portHints={[`pin${k + 1}`]} />
      ))}
    </footprint>
  } />
)
const seen: string[][] = []
const nothing = async (srj: any) => {
  seen.push(srj.connections.map((c: any) => c.name))
  const ls: Record<string, any[]> = {}
  return {
    input: srj, isRouting: false, solver: {},
    start: () => setTimeout(() => (ls.complete ?? []).forEach((cb) => cb({ type: "complete", traces: [] })), 0),
    stop() {}, on: (e: string, cb: any) => void (ls[e] ??= []).push(cb), solveSync: () => [],
  }
}
const mode = process.argv[2] ?? "pass"
const lanes = guidedLanes({
  bundles: [{ bus: "DATA", path: [{ x: -16, y: -1 }, { x: 0, y: -1 }, { x: 0, y: 4 }, { x: 16, y: 4 }] }],
  unguided: "pass",
  onReport: (r) => console.log("report.unguided", r.unguided),
})
const board = (
  <board width="60mm" height="30mm">
    <Header name="J1" x={-22} y={0} />
    <Header name="J2" x={22} y={5} />
    <autoroutingphase name="lanes" phaseIndex={1} algorithmFn={(mode === "none" ? nothing : lanes) as any} />
    <autoroutingphase name="rest" phaseIndex={2} />
    {[1, 2, 3].map((k) => (
      <trace key={k} name={`D${k}`} from={`.J1 > .pin${k}`} to={`.J2 > .pin${k}`} routingPhaseIndex={1} />
    ))}
    <GuidedBus phase={lanes} name="DATA" routingPhaseIndex={1} pcbTraceWidth="0.2mm" pcbTraceSpacing="0.4mm" connections={["D1", "D2", "D3"]} />
    <trace name="X" from=".J1 > .pin4" to=".J2 > .pin4" routingPhaseIndex={1} />
  </board>
)
const circuit = new RootCircuit()
circuit.add(board)
await circuit.renderUntilSettled()
const cj = circuit.getCircuitJson() as any[]
if (seen.length) console.log("phase 1 received", seen)
console.log("pcb_traces", cj.filter((e) => e.type === "pcb_trace").map((t) => `${t.pcb_trace_id} (${t.source_trace_id})`))
console.log("errors", cj.filter((e) => /error/.test(e.type)).map((e) => `${e.type}: ${(e.message ?? "").slice(0, 100)}`))

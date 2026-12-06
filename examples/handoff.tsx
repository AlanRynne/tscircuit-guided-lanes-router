import React from "react"
import { RootCircuit } from "@tscircuit/core"
import { guidedLanes, GuidedBus } from "../src"

/** A header: n bare pads in a column, 1.27 mm apart. */
const Header = ({ name, x, y }: { name: string; x: number; y: number }) => (
  <chip name={name} pcbX={x} pcbY={y} footprint={
    <footprint>
      {[0, 1, 2, 3].map((k) => (
        <smtpad key={k} shape="rect" width="1.5mm" height="0.6mm" pcbX={0} pcbY={(k - 1.5) * 1.27} portHints={[`pin${k + 1}`]} />
      ))}
    </footprint>
  } />
)
const TestPoint = ({ name, x, y }: { name: string; x: number; y: number }) => (
  <chip name={name} pcbX={x} pcbY={y} footprint={<footprint><smtpad shape="rect" width="1mm" height="1mm" portHints={["pin1"]} /></footprint>} />
)

// The bus is guided; the other traces in the phase (EN beside it, PWR across it) belong to no bundle.
// unguided: "pass" routes the bus, then hands them to tscircuit's default autorouter, with the lanes as fixed copper.
const lanes = guidedLanes({
  bundles: [{ bus: "DATA", path: [{ x: -16, y: -1 }, { x: 0, y: -1 }, { x: 0, y: 4 }, { x: 16, y: 4 }] }],
  unguided: "pass",
  onReport: (r) => console.log(`handed on: ${r.unguided!.connections.length}, routed: ${r.unguided!.routed.length}${r.unguided!.error ? `, error: ${r.unguided!.error}` : ""}`),
})

const board = (
  <board width="60mm" height="30mm">
    <Header name="J1" x={-22} y={0} />
    <Header name="J2" x={22} y={5} />
    <TestPoint name="TP1" x={-4} y={10} />
    <TestPoint name="TP2" x={4} y={-10} />

    <autoroutingphase name="lanes" phaseIndex={1} algorithmFn={lanes} />
    {[1, 2, 3].map((k) => (
      <trace key={k} name={`D${k}`} from={`.J1 > .pin${k}`} to={`.J2 > .pin${k}`} routingPhaseIndex={1} />
    ))}
    <GuidedBus phase={lanes} name="DATA" routingPhaseIndex={1} pcbTraceWidth="0.2mm" pcbTraceSpacing="0.4mm" connections={["D1", "D2", "D3"]} />
    <trace name="EN" from=".J1 > .pin4" to=".J2 > .pin4" routingPhaseIndex={1} />
    <trace name="PWR" from=".TP1 > .pin1" to=".TP2 > .pin1" routingPhaseIndex={1} />
  </board>
)

const circuit = new RootCircuit()
circuit.add(board)
await circuit.renderUntilSettled()
const json = circuit.getCircuitJson() as any[]
console.log(`${json.filter((e) => e.type === "pcb_trace").length} traces, ${json.filter((e) => String(e.type).endsWith("_error")).length} errors`)

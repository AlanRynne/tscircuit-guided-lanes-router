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

// 1. Routing phase: guidedLanes() is the algorithmFn.
const lanes = guidedLanes({
  bundles: [{ bus: "DATA", path: [{ x: -16, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 5 }, { x: 16, y: 5 }] }],
  onReport: (r) => console.log(JSON.stringify(r.bundles[0]!.lanes.map((l: any) => [l.connection, +l.length.toFixed(1)]))),
})

const board = (
  <board width="60mm" height="30mm">
    <Header name="J1" x={-22} y={0} />
    <Header name="J2" x={22} y={5} />

    <autoroutingphase name="lanes" phaseIndex={1} algorithmFn={lanes} />

    {/* 2. The traces, tagged with that phase... */}
    {[1, 2, 3, 4].map((k) => (
      <trace key={k} name={`D${k}`} from={`.J1 > .pin${k}`} to={`.J2 > .pin${k}`} routingPhaseIndex={1} />
    ))}
    {/* 3. ...and the bus that groups them; <GuidedBus> is tscircuit's <bus>, with its pitch also handed to the phase. */}
    <GuidedBus phase={lanes} name="DATA" routingPhaseIndex={1} pcbTraceWidth="0.2mm" pcbTraceSpacing="0.4mm" connections={["D1", "D2", "D3", "D4"]} />
  </board>
)

const circuit = new RootCircuit()
circuit.add(board)
await circuit.renderUntilSettled()
const traces = (circuit.getCircuitJson() as any[]).filter((e) => e.type === "pcb_trace")
console.log(`${traces.length} traces routed`)

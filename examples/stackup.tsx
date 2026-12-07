import React from "react"
import { RootCircuit } from "@tscircuit/core"
import { guidedLanes, GuidedBus, delayPerMm, dielectricAround, viaBarrelLength, type GuidedLanesReport } from "../src"

/**
 * The board's stackup, as the router reads it. Run with `bun examples/stackup.tsx`.
 *
 * tscircuit writes a stackup (`pcb_stackup`) when the <board> has a `fabricatorPreset`: here JLCPCB's
 * 4-layer 1.6 mm build. The router reads it through `circuit`. A board without a preset can give its own
 * with the config's `stackup` (see the README); a config stackup that differs from tscircuit's is refused.
 */

const Header = ({ name, x, y }: { name: string; x: number; y: number }) => (
  <chip name={name} pcbX={x} pcbY={y} footprint={
    <footprint>
      {[0, 1, 2, 3].map((k) => (
        <smtpad key={k} shape="rect" width="1.5mm" height="0.6mm" pcbX={0} pcbY={(k - 1.5) * 1.27} portHints={[`pin${k + 1}`]} />
      ))}
    </footprint>
  } />
)

const circuit = new RootCircuit()
let report: GuidedLanesReport | undefined
const lanes = guidedLanes({
  bundles: [{ bus: "DATA", path: [{ x: -16, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 5 }, { x: 16, y: 5 }] }],
  circuit,
  onReport: (r) => (report = r),
})

circuit.add(
  <board width="60mm" height="30mm" layers={4} fabricatorPreset="jlcpcb_standard">
    <Header name="J1" x={-22} y={0} />
    <Header name="J2" x={22} y={5} />
    <autoroutingphase name="lanes" phaseIndex={1} algorithmFn={lanes} />
    {[1, 2, 3, 4].map((k) => (
      <trace key={k} name={`D${k}`} from={`.J1 > .pin${k}`} to={`.J2 > .pin${k}`} routingPhaseIndex={1} />
    ))}
    <GuidedBus phase={lanes} name="DATA" routingPhaseIndex={1} pcbTraceSpacing="0.6mm" targetImpedance="50ohm" connections={["D1", "D2", "D3", "D4"]} />
  </board>,
)
await circuit.renderUntilSettled()

const s = report!.stackup!
console.log(`stackup from ${s.source}: ${s.copperLayers.join(" / ")}, ${s.thickness.toFixed(3)} mm of copper and dielectric (board ${s.board?.thickness} mm)`)
for (const l of s.layers)
  console.log(l.type === "copper" ? `  ${l.layer.padEnd(7)} copper     ${(l.thickness * 1000).toFixed(1)} µm` : `          dielectric ${l.thickness.toFixed(4)} mm${l.relativePermittivity ? `, Dk ${l.relativePermittivity}` : ""}`)
console.log(`through-via barrel: ${viaBarrelLength(s, "top", "bottom").toFixed(3)} mm`)
console.log(`under the top layer: ${JSON.stringify(dielectricAround(s, "top").below)}`)
// The bus's 50 Ω target sets its width from the stackup (no pcbTraceWidth anywhere).
const imp = report!.bundles[0]!.impedance!
for (const l of imp.layers) console.log(`${imp.target} Ω on ${l.layer}: ${l.width} mm (${l.model}, Z0 ${l.z0.toFixed(1)} Ω, εeff ${l.epsEff.toFixed(2)}, ${delayPerMm(l.layer, s, l.width).toFixed(2)} ps/mm)`)

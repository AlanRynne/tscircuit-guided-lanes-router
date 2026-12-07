/** E probe: hand-placed GND vias next to where SWAP-PAIR's crossover goes. bun probes/swaps/gndvia.tsx X */
import { PadRow } from "../../examples/lib"
const pairStraight = [{ x: -15, y: 0 }, { x: 15, y: 0 }]
import { renderWithLanes } from "../../tests/fixtures/harness"
import { writePcbSnapshot } from "../../tests/fixtures/snapshot"
const X = Number(process.argv[2] ?? 18.3)
const board = (phase: any) => (
  <board width="60mm" height="40mm">
    {phase}
    <PadRow name="U1" n={2} pitch={0.65} padLength={1.2} padWidth={0.35} x={-20} y={0} />
    <PadRow name="U2" n={2} pitch={0.65} padLength={1.2} padWidth={0.35} x={20} y={0} />
    <trace name="DP" from=".U1 > .pin1" to=".U2 > .pin2" routingPhaseIndex={1} />
    <trace name="DM" from=".U1 > .pin2" to=".U2 > .pin1" routingPhaseIndex={1} />
    <differentialpair name="USB" positiveConnection="DP" negativeConnection="DM" pcbTraceGap="0.15mm" maxLengthSkew="0.635mm" maxUncoupledLength="4mm" />
    <net name="GND" />
    <via pcbX={X} pcbY={Number(process.argv[3] ?? 0.9)} fromLayer="top" toLayer="bottom" holeDiameter="0.3mm" outerDiameter="0.6mm" connectsTo="net.GND" />
    <via pcbX={X} pcbY={-Number(process.argv[3] ?? 0.9)} fromLayer="top" toLayer="bottom" holeDiameter="0.3mm" outerDiameter="0.6mm" connectsTo="net.GND" />
  </board>
)
const r = await renderWithLanes(board, [{ pair: "USB", path: pairStraight }])
console.log("errors", r.errors.map((e: any) => e.message.slice(0, 200)), "drc", r.drc.map((e: any) => e.message.slice(0, 200)))
const b = r.report?.bundles[0]
console.log(JSON.stringify(b?.swaps), b?.lanes.map((l: any) => l.length.toFixed(2)))
writePcbSnapshot(r.circuitJson, `/tmp/one/gndvia.svg`, { path: `/tmp/one/gndvia.png`, width: 1600 })

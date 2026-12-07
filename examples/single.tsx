import type { ReactElement } from "react"
import { PadRow, noRouting, type Fixture } from "./lib"

/**
 * Phase 4 (S): single guided nets and power nets. A bundle of one line along a guide: a clock bent round a
 * part, a reset tapped onto a trunk by the search planner, and a ground net joined pad to pad at its own
 * trace width. Each is a `<bus>` of one trace, which names it from a board file; with the circuit in the
 * config, a bundle can name the `<trace>` itself (`trace: "CLK"`, see tests/single-net.test.tsx).
 */

/** A clock from U1 to U2 that must bend round K1 in the middle. */
const clockBoard = (phase: ReactElement) => (
  <board width="80mm" height="40mm">
    {phase}
    <PadRow name="U1" n={4} x={-30} y={0} />
    <PadRow name="U2" n={4} x={30} y={10} />
    <chip name="K1" pcbX={0} pcbY={0} footprint="soic8" />
    <trace name="CLK" from=".U1 > .pin1" to=".U2 > .pin4" routingPhaseIndex={1} thickness="0.25mm" />
    <bus name="CLK_NET" routingPhaseIndex={1} connections={["CLK"]} />
  </board>
)

/** A reset from a button well below the trunk, tapped on by the search planner. */
const resetBoard = (phase: ReactElement) => (
  <board width="80mm" height="40mm">
    {phase}
    <PadRow name="SW1" n={2} x={-20} y={-12} rotation={90} />
    <PadRow name="J1" n={2} x={30} y={0} />
    <chip name="K1" pcbX={-8} pcbY={-6} footprint="soic8" />
    <trace name="RST" from=".SW1 > .pin1" to=".J1 > .pin1" routingPhaseIndex={1} />
    <bus name="RST_NET" routingPhaseIndex={1} connections={["RST"]} />
  </board>
)

/**
 * A ground net: one lane from C1 to the connector at the trace's 0.4 mm, the other ground pads joined to it by
 * `tree.mergeNets`. The net itself sits on a phase that routes nothing, so tscircuit doesn't route it again.
 */
const powerBoard = (phase: ReactElement) => (
  <board width="80mm" height="40mm">
    {phase}
    <autoroutingphase name="gnd" phaseIndex={2} algorithmFn={noRouting} />
    <net name="GND" routingPhaseIndex={2} />
    <PadRow name="C1" n={2} x={-20} y={-8} />
    <PadRow name="C2" n={2} x={-5} y={8} rotation={180} />
    <PadRow name="C3" n={2} x={10} y={-8} />
    <PadRow name="J1" n={2} x={30} y={0} />
    <trace name="GND_LANE" from=".C1 > .pin2" to=".J1 > .pin1" routingPhaseIndex={1} thickness="0.4mm" />
    <bus name="GND_BUS" routingPhaseIndex={1} connections={["GND_LANE"]} />
    {[".C1 > .pin2", ".C2 > .pin2", ".C3 > .pin2", ".J1 > .pin1"].map((p) => (
      <trace key={p} from={p} to="net.GND" routingPhaseIndex={2} />
    ))}
  </board>
)

export const singleFixtures: Fixture[] = [
  {
    id: "S1",
    title: "Single net: a clock bent round a part on a drawn guide, relaxed",
    bundles: [{ bus: "CLK_NET", path: [{ x: -27, y: -1.905 }, { x: -12, y: -1.905 }, { x: -12, y: 6 }, { x: 12, y: 6 }, { x: 12, y: 11.905 }, { x: 27, y: 11.905 }] }],
    board: clockBoard,
  },
  {
    id: "S2",
    title: "Single net: a reset tapped onto a trunk by the search planner",
    bundles: [{ bus: "RST_NET", path: [{ x: -24, y: 0 }, { x: 27, y: 0 }], entry: "taps", maxUncoupled: "20mm", tree: { planner: "search" } }],
    board: resetBoard,
  },
  {
    id: "PWR1",
    title: "Power net: ground joined pad to pad at its 0.4 mm trace width (tree.mergeNets)",
    bundles: [{ bus: "GND_BUS", path: [{ x: -25, y: 0 }, { x: 27, y: 0 }], entry: "taps", maxUncoupled: "10mm", tree: { planner: "guides", mergeNets: true } }],
    board: powerBoard,
  },
]

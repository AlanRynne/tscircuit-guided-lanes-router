import type { ReactElement } from "react"
import type { BundleConfig } from "../src"
import { PadRow, laneNames, laneTraces, type Fixture } from "./lib"

/**
 * Fanout regions: tscircuit's own `<fanout>` group escapes a fine-pitch part first, and the lanes phase
 * starts from the exits it leaves on the region's edge (`entry: "fanout"`).
 *
 * U1 is a row of 8 pads at 0.5 mm, inside the region; J2 is a 1.27 mm header across the board. The
 * fanout runs before every phase, so the bus's traces reach the lanes phase already moved to the exits.
 * Use the region group form, not `<autoroutingphase autorouter="fanout">`: as a phase preset, fanout is
 * followed straight away by tscircuit's default router, which would route the bus itself.
 */
export const FANOUT_N = 8
export const fanoutBoard =
  (o: { layer?: "top" | "bottom"; map?: (k: number) => number } = {}) =>
  (phase: ReactElement) => (
    <board width="70mm" height="30mm">
      {phase}
      <fanout name="FO" pcbX={-20} pcbY={0} padding="1.5mm" busFanoutDirections={{ BUS: "rightside_center" }} fanoutRoutingLayers={o.layer ? [o.layer] : undefined}>
        <PadRow name="U1" n={FANOUT_N} pitch={0.5} padLength={0.8} padWidth={0.25} x={0} y={0} />
      </fanout>
      <PadRow name="J2" n={FANOUT_N} x={25} y={0} layer={o.layer} />
      {laneTraces("L", FANOUT_N, "U1", "J2", o.map, 1)}
      <bus name="BUS" routingPhaseIndex={1} pcbTraceWidth="0.15mm" connections={laneNames("L", FANOUT_N)} />
    </board>
  )

export const fanoutBundle = (layer?: string): BundleConfig => ({ bus: "BUS", entry: "fanout", layer, path: [{ x: -8, y: 0 }, { x: 18, y: 0 }] })

export const fanoutFixtures: Fixture[] = [
  { id: "F1", title: "Fanout exits: a <fanout> region escapes U1, the bus starts at its exits", bundles: [fanoutBundle()], board: fanoutBoard() },
  { id: "F2", title: "Fanout exits on the bottom layer, a bottom-layer bundle", bundles: [fanoutBundle("bottom")], board: fanoutBoard({ layer: "bottom" }) },
]

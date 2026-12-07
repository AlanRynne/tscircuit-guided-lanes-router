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
  (o: { layer?: "top" | "bottom"; headerLayer?: "top" | "bottom"; map?: (k: number) => number } = {}) =>
  (phase: ReactElement) => (
    <board width="70mm" height="30mm">
      {phase}
      <fanout name="FO" pcbX={-20} pcbY={0} padding="1.5mm" busFanoutDirections={{ BUS: "rightside_center" }} fanoutRoutingLayers={o.layer ? [o.layer] : undefined}>
        <PadRow name="U1" n={FANOUT_N} pitch={0.5} padLength={0.8} padWidth={0.25} x={0} y={0} />
      </fanout>
      <PadRow name="J2" n={FANOUT_N} x={25} y={0} layer={o.headerLayer ?? o.layer} />
      {laneTraces("L", FANOUT_N, "U1", "J2", o.map, 1)}
      <bus name="BUS" routingPhaseIndex={1} pcbTraceWidth="0.15mm" connections={laneNames("L", FANOUT_N)} />
    </board>
  )

// The outer lanes jog 2.7 mm from J2's 1.27 mm pitch to the bus's, after leaving their pads: just over the default 5 mm uncoupled.
export const fanoutBundle = (layer?: string): BundleConfig => ({ bus: "BUS", entry: "fanout", layer, maxUncoupled: "6mm", path: [{ x: -8, y: 0 }, { x: 18, y: 0 }] })

export const fanoutFixtures: Fixture[] = [
  { id: "F1", title: "Fanout exits: a <fanout> region escapes U1, the bus starts at its exits", bundles: [fanoutBundle()], board: fanoutBoard() },
  { id: "F2", title: "Fanout exits on the bottom layer, a bottom-layer bundle", bundles: [fanoutBundle("bottom")], board: fanoutBoard({ layer: "bottom" }) },
  {
    id: "F3",
    title: "Fanout exits on the bottom, a top-layer bundle: exits 0.7 mm apart take a via each, on the exit",
    bundles: [fanoutBundle("top")],
    board: fanoutBoard({ layer: "bottom", headerLayer: "top" }),
  },
  {
    id: "F4",
    title: "Fanout exits on the top 0.25 mm apart, a bottom-layer bundle: each stub changes layer where it joins its lane",
    bundles: [fanoutBundle("bottom")],
    board: fanoutBoard({ headerLayer: "bottom" }),
  },
  {
    id: "F5",
    title: "F4 at a 0.3 mm pitch, too tight for a via on each lane: the bus leaves on top and changes layer through a fanned via row",
    bundles: [{ ...fanoutBundle("bottom"), pcbTraceSpacing: "0.3mm", maxUncoupled: "6mm" }],
    board: fanoutBoard({ headerLayer: "bottom" }),
  },
]

/**
 * FANOUT-QFN (benchmark board): a 0.4 mm QFN-64 escaped by tscircuit's <fanout> on the top layer, its 16
 * right-hand pins (33–48) carried as one bus on the bottom layer to a 0.5 mm connector on the bottom. The
 * exits sit 0.4–0.6 mm apart, room for a via each (pad 0.3 mm + 0.1 mm), so each lane changes layer on its exit.
 */
export const QFN_N = 16
export const qfnBoard = (phase: ReactElement) => (
  <board width="70mm" height="40mm">
    {phase}
    <fanout name="FO" pcbX={-20} pcbY={0} padding="2.5mm" busFanoutDirections={{ QBUS: "rightside_center" }}>
      <chip name="U1" footprint="qfn64_p0.4mm_pw0.2mm_pl0.6mm" />
    </fanout>
    <PadRow name="J2" n={QFN_N} pitch={0.5} padLength={1.2} padWidth={0.3} x={25} y={1} layer="bottom" />
    {Array.from({ length: QFN_N }, (_, k) => (
      <trace key={k} name={`Q${k + 1}`} from={`.U1 > .pin${k + 33}`} to={`.J2 > .pin${k + 1}`} routingPhaseIndex={1} />
    ))}
    <bus name="QBUS" routingPhaseIndex={1} pcbTraceWidth="0.15mm" connections={laneNames("Q", QFN_N)} />
  </board>
)
export const qfnBundle: BundleConfig = { bus: "QBUS", entry: "fanout", layer: "bottom", pcbTraceSpacing: "0.5mm", path: [{ x: -11, y: 1 }, { x: 18, y: 1 }] }

fanoutFixtures.push({
  id: "FANOUT-QFN",
  title: "Benchmark: a 0.4 mm QFN-64 behind a <fanout> on top, 16 lines on the bottom layer to a 0.5 mm connector",
  bundles: [qfnBundle],
  board: qfnBoard,
})

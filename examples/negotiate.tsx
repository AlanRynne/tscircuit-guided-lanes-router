import type { ReactElement } from "react"
import { PadRow, laneNames, laneTraces, type Fixture } from "./lib"
import type { BundleConfig } from "../src"

/**
 * Bundle-to-bundle negotiation (Phase 4 Q, src/negotiate.ts).
 *
 * NEG1: bus A's guide dips too close to bus B. Routed one at a time with B first, A's stage 1 runs into B's
 * lanes (A first, A's relaxing pulls the dip out before B routes). Negotiated, B (the costlier, 6 lines)
 * routes first, A's dip is shoved off B's lanes, and A then relaxes straight: the same in either order.
 *
 * NEG2: two 4-line buses turn the same corner, A outside B. Routed one at a time, the result depended on
 * the order (A relaxed one way with B already there, another without); negotiated, it doesn't.
 */
const NEG_LINES = 4

export const neg1Bundles: BundleConfig[] = [
  { bus: "A", path: [{ x: -25, y: 5 }, { x: -12, y: 5 }, { x: -8, y: 1 }, { x: 8, y: 1 }, { x: 12, y: 5 }, { x: 25, y: 5 }] },
  { bus: "B", path: [{ x: -25, y: -1 }, { x: 25, y: -1 }] },
]

const neg1Board = (phase: ReactElement) => (
  <board width="80mm" height="40mm">
    {phase}
    <PadRow name="J1" n={NEG_LINES} x={-30} y={5} />
    <PadRow name="J2" n={NEG_LINES} x={30} y={5} />
    <PadRow name="J3" n={6} x={-30} y={-1} />
    <PadRow name="J4" n={6} x={30} y={-1} />
    {laneTraces("A", NEG_LINES, "J1", "J2")}
    {laneTraces("B", 6, "J3", "J4")}
    <bus name="A" routingPhaseIndex={1} pcbTraceWidth="0.2mm" connections={laneNames("A", NEG_LINES)} />
    <bus name="B" routingPhaseIndex={1} pcbTraceWidth="0.2mm" connections={laneNames("B", 6)} />
  </board>
)

export const neg2Bundles: BundleConfig[] = [
  { bus: "A", path: [{ x: -25, y: 10 }, { x: 15, y: 10 }, { x: 15, y: -20 }] },
  { bus: "B", path: [{ x: -25, y: 4 }, { x: 9, y: 4 }, { x: 9, y: -20 }] },
]

const neg2Board = (phase: ReactElement) => (
  <board width="80mm" height="60mm">
    {phase}
    <PadRow name="J1" n={NEG_LINES} x={-30} y={10} />
    <PadRow name="J2" n={NEG_LINES} x={15} y={-25} rotation={-90} />
    <PadRow name="J3" n={NEG_LINES} x={-30} y={4} />
    <PadRow name="J4" n={NEG_LINES} x={9} y={-25} rotation={-90} />
    {laneTraces("A", NEG_LINES, "J1", "J2")}
    {laneTraces("B", NEG_LINES, "J3", "J4")}
    <bus name="A" routingPhaseIndex={1} pcbTraceWidth="0.2mm" connections={laneNames("A", NEG_LINES)} />
    <bus name="B" routingPhaseIndex={1} pcbTraceWidth="0.2mm" connections={laneNames("B", NEG_LINES)} />
  </board>
)

export const negotiateFixtures: Fixture[] = [
  { id: "NEG1", title: "Negotiation: a guide drawn too close to another bus is shoved off it", bundles: neg1Bundles, board: neg1Board },
  { id: "NEG2", title: "Negotiation: two buses turn one corner, routed the same in either order", bundles: neg2Bundles, board: neg2Board },
]

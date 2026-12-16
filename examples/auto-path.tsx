import type { ReactElement } from "react"
import type { BundleInput } from "../src"
import { Pads, laneNames, laneTraces, type Fixture } from "./lib"

/**
 * Planned guides (`path: "auto"`). Two headers face each other across the board, with a
 * part (U3, a 4×4 grid of pads on other nets) squarely between them. Without a path the bus takes the straight
 * line between the headers and runs into U3 (AUTO-PATH-OFF). With `path: "auto"` the router plans the guide:
 * out of J1, around U3 at 45°, and into J2 (AUTO-PATH). The planned guide is in `report.autoPath`.
 */
export const AUTO_N = 8
const header = Array.from({ length: AUTO_N }, (_, k) => ({ x: 0, y: (AUTO_N - 1) / 2 - k, w: 1.5, h: 0.6 }))
const block = Array.from({ length: 16 }, (_, k) => ({ x: ((k % 4) - 1.5) * 3, y: (Math.floor(k / 4) - 1.5) * 3, w: 1.2, h: 1.2 }))
export const autoPathBoard = (phase: ReactElement) => (
  <board width="60mm" height="36mm">
    {phase}
    <Pads name="J1" x={-24} y={1} pads={header} />
    <Pads name="J2" x={24} y={1} pads={header} />
    <Pads name="U3" x={0} y={0} pads={block} />
    {laneTraces("A", AUTO_N, "J1", "J2", undefined, 1)}
    <bus name="BUS" routingPhaseIndex={1} pcbTraceWidth="0.15mm" connections={laneNames("A", AUTO_N)} />
  </board>
)
export const autoPathBundles = (extra: Partial<BundleInput> = {}): BundleInput[] => [{ bus: "BUS", pcbTraceSpacing: "0.5mm", ...extra }]

export const autoPathOff: Fixture & { expect: string } = {
  id: "AUTO-PATH-OFF",
  title: "No path: the bus takes the straight line between the headers and runs into U3",
  expect: "OBSTACLE_COLLISION",
  bundles: autoPathBundles(),
  board: autoPathBoard,
}
export const autoPathFixtures: Fixture[] = [{ id: "AUTO-PATH", title: 'path: "auto": the router plans the guide around U3', bundles: autoPathBundles({ path: "auto" }), board: autoPathBoard }]

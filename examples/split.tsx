import type { ReactElement } from "react"
import type { BundleConfig } from "../src"
import { PadRow, laneNames, laneTraces, type Fixture } from "./lib"

/**
 * Split bundles (Phase 3 brief I): a 16-line bus between two 0.8 mm-pitch connectors, through a gap between two
 * mounting holes that only 8 lanes fit at the bus pitch. On one layer the fit check refuses it
 * (BUNDLE_DOES_NOT_FIT, with "split the bundle across two layers" among its fixes); with
 * `layers: ["top", "bottom"]` half the lanes drop to the bottom layer in a via row near each connector and both
 * halves run through the gap, one above the other.
 *
 * Numbers: 0.15 mm traces at the default 3w = 0.45 mm pitch. 16 lanes span 6.9 mm of copper; the holes are
 * 4.4 mm apart edge to edge, so with their 0.2 mm clearance the lane centres have 3.85 mm: 9 lanes fit, 8 per
 * layer do. The board's smallest via (0.3 mm pad) fits one straight row at 0.45 mm pitch.
 */
export const SPLIT_N = 16
const HOLE_GAP = 4.4
const HOLE_D = 3

export const splitBoard = (o: { holes?: boolean; map?: (k: number) => number } = {}) => (phase: ReactElement) => (
  <board width="80mm" height="30mm">
    {phase}
    <PadRow name="J1" n={SPLIT_N} pitch={0.8} padLength={1.2} padWidth={0.4} x={-30} y={0} />
    <PadRow name="J2" n={SPLIT_N} pitch={0.8} padLength={1.2} padWidth={0.4} x={30} y={0} />
    {laneTraces("D", SPLIT_N, "J1", "J2", o.map)}
    <bus name="DATA" routingPhaseIndex={1} pcbTraceWidth="0.15mm" connections={laneNames("D", SPLIT_N)} />
    {o.holes !== false && <hole name="H1" diameter={`${HOLE_D}mm`} pcbX={0} pcbY={HOLE_GAP / 2 + HOLE_D / 2} />}
    {o.holes !== false && <hole name="H2" diameter={`${HOLE_D}mm`} pcbX={0} pcbY={-(HOLE_GAP / 2 + HOLE_D / 2)} />}
  </board>
)

export const splitPath = [{ x: -26, y: 0 }, { x: 26, y: 0 }]
export const splitBundles = (extra: Partial<BundleConfig> = {}): BundleConfig[] => [{ bus: "DATA", path: splitPath, ...extra }]

export const splitFixture: Fixture = {
  id: "SPLIT1",
  title: "Split bundle: a 16-line bus on two layers through a gap 8 lanes fit",
  bundles: splitBundles({ layers: ["top", "bottom"] }),
  board: splitBoard(),
}

export const splitOneLayerFixture: Fixture & { expect: string } = {
  id: "SPLIT2",
  title: "The same 16-line bus on one layer: it doesn't fit the gap",
  expect: "BUNDLE_DOES_NOT_FIT",
  // As drawn (`around: false`); by default the router would take the bus round the holes.
  bundles: splitBundles({ around: false }),
  board: splitBoard(),
}

/** SPLIT3: the split bus on a loosely drawn guide (a detour below the holes' line); relaxing pulls it taut. */
export const splitDetourFixture: Fixture = {
  id: "SPLIT3",
  title: "Split bundle on a drawn detour: relax pulls both halves taut",
  bundles: [{ bus: "DATA", layers: ["top", "bottom"], path: [{ x: -26, y: 0 }, { x: -16, y: 0 }, { x: -12, y: -4 }, { x: -7, y: -4 }, { x: -3, y: 0 }, { x: 26, y: 0 }] }],
  board: splitBoard(),
}

/** Lane swaps on a split bus: the far connector's pins are swapped in pairs (2-1, 9-8, 16-15). */
export const splitSwapFixture: Fixture = {
  id: "SWAP-SPLIT",
  title: "Split bus with pins swapped at the far connector: the lanes that drop are picked so neither layer crosses (no extra vias)",
  bundles: splitBundles({ layers: ["top", "bottom"] }),
  board: splitBoard({ map: (k) => ({ 1: 2, 2: 1, 8: 9, 9: 8, 15: 16, 16: 15 })[k] ?? k }),
}

/** The far connector interleaves the two halves (pins 1-8 on odd pins, 9-16 on even): each layer spreads its lanes out. */
export const splitRiffleFixture: Fixture = {
  id: "SWAP-SPLIT-RIFFLE",
  title: "Split bus into a far connector that interleaves the two halves: each layer fans its lanes out to every other pin",
  bundles: splitBundles({ layers: ["top", "bottom"] }),
  board: splitBoard({ map: (k) => (k <= 8 ? 2 * k - 1 : 2 * (k - 8)) }),
}

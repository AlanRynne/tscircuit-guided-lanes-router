import type { ReactElement } from "react"
import type { BundleConfig } from "../src"
import { PadRow, laneNames, laneTraces, type Fixture } from "./lib"

/**
 * Tapered taps (`taper`): a 16-pin 2.54 mm header column (J1) collected by a tap guide that runs up beside it and
 * turns right to a 0.6 mm-pitch connector (J2). Untapered (TAPER-OFF), every lane keeps its final slot from its
 * own pin on, so pin 1's lane runs 9.6 mm out from the pins the whole way up and the stubs cross a strip nothing
 * else can use. Tapered, the lanes run next to the pins and step out as a block before each group of new pins
 * joins: in threes (TAPER-3, the default) or before every pin (TAPER-1).
 *
 * Numbers: 0.2 mm traces at the default 3w = 0.6 mm pitch. A jog of three lanes (1.8 mm) plus a tap's short
 * stub jog and a minimum segment (0.3 mm each) fits between two pins 2.54 mm apart.
 */
export const TAPER_N = 16
const J1X = -30
export const taperBoard = (phase: ReactElement) => (
  <board width="90mm" height="70mm">
    {phase}
    <PadRow name="J1" n={TAPER_N} pitch={2.54} padLength={1.7} padWidth={1.7} x={J1X} y={0} />
    <PadRow name="J2" n={TAPER_N} pitch={0.6} padLength={1.2} padWidth={0.3} x={30} y={28} />
    {laneTraces("L", TAPER_N, "J1", "J2", (k) => k, 1)}
    <bus name="BUS" routingPhaseIndex={1} pcbTraceWidth="0.2mm" connections={laneNames("L", TAPER_N)} />
  </board>
)
/** The guide: up beside J1, 6 mm off its pad centres (the stand-off its 16 lanes need), then right to J2. */
export const taperPath = [{ x: J1X + 6, y: -21 }, { x: J1X + 6, y: 28 }, { x: 27, y: 28 }]
export const taperBundles = (extra: Partial<BundleConfig> = {}): BundleConfig[] => [
  { bus: "BUS", entry: "taps", path: taperPath, tree: { planner: "guides" }, maxUncoupled: "14mm", ...extra },
]

export const taperFixtures: Fixture[] = [
  { id: "TAPER-OFF", title: "Tapered taps off (taper: false): every lane keeps its final slot along the header", bundles: taperBundles({ taper: false }), board: taperBoard },
  { id: "TAPER-3", title: "Tapered taps (the default, taper: 3): lanes run by the pins and step out in threes", bundles: taperBundles(), board: taperBoard },
  { id: "TAPER-1", title: "Tapered taps, taper: 1: the lanes step out before every pin", bundles: taperBundles({ taper: 1 }), board: taperBoard },
]

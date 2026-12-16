import type { ReactElement } from "react"
import type { BundleConfig } from "../src"
import { PadRow, laneNames, laneTraces, type Fixture } from "./lib"

/**
 * Taps at big through-hole pads. An 8-pin 2.54 mm through-hole header column (J1, 1.7 mm pads) is collected
 * by a tap bus squeezed between the header and a part beside it (U2), the way srj18 sample002's Arduino header
 * bus is. Eight 0.15 mm lanes at 0.3 mm pitch leave the lane nearest the pads 1.22 mm from their centres:
 * not enough for a square exit out of the 0.85 mm pad, a minimum segment and a 45° jog of a pitch, so the
 * router refused the bus (SEGMENT_TOO_SHORT) at any stand-off that U2 leaves room for. Such a tap now leaves
 * its pad at 45° straight onto its lane.
 */
export const BIG_PAD_N = 8
export const J1X = -20
/** Where the guide runs beside J1: 2.27 mm off the pad centres, so the innermost lane is 1.22 mm off. */
export const BIG_PAD_STANDOFF = 2.27
const pinY = (k: number) => (k - (BIG_PAD_N - 1) / 2) * 2.54
export const bigPadBoard = (phase: ReactElement) => (
  <board width="60mm" height="44mm">
    {phase}
    <chip
      name="J1"
      pcbX={J1X}
      pcbY={0}
      footprint={
        <footprint>
          {Array.from({ length: BIG_PAD_N }, (_, k) => (
            <platedhole key={k} portHints={[`pin${k + 1}`]} pcbX={0} pcbY={pinY(k)} shape="circle" holeDiameter="1mm" outerDiameter="1.7mm" />
          ))}
        </footprint>
      }
    />
    {/* A part beside the header: the bus can't stand off further than this. */}
    <PadRow name="U2" n={6} pitch={2.54} padLength={1.6} padWidth={1.2} x={J1X + 4.4} y={-2} />
    <PadRow name="J2" n={BIG_PAD_N} pitch={0.65} padLength={1.2} padWidth={0.25} x={18} y={16} />
    {laneTraces("L", BIG_PAD_N, "J1", "J2", (k) => k, 1)}
    <bus name="BUS" routingPhaseIndex={1} pcbTraceWidth="0.15mm" connections={laneNames("L", BIG_PAD_N)} />
  </board>
)
export const bigPadPath = (standoff = BIG_PAD_STANDOFF) => [
  { x: J1X + standoff, y: pinY(0) - 3 },
  { x: J1X + standoff, y: 16 },
  { x: 14.5, y: 16 },
]
export const bigPadBundles = (extra: Partial<BundleConfig> = {}, standoff?: number): BundleConfig[] => [
  { bus: "BUS", entry: "taps", pcbTraceSpacing: "0.3mm", path: bigPadPath(standoff), maxUncoupled: "15mm", ...extra },
]

export const bigPadFixtures: Fixture[] = [
  { id: "BIG-PAD-TAPS", title: "Taps at big through-hole pads: lanes 1.22 mm from 1.7 mm pads leave them at 45°", bundles: bigPadBundles(), board: bigPadBoard },
]

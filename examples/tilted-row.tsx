import type { ReactElement } from "react"
import type { BundleConfig } from "../src"
import { PadRow, laneNames, laneTraces, type Fixture } from "./lib"

/**
 * Round pads in a row off the 45° grid. A bus takes six pins of a staggered two-row through-hole header (J1):
 * four on the lower row and the next two on the upper row, half a pitch on. Fitted as one row, those six pins
 * tilt about 12°, so their row's normal is no 45° direction and the router refused the bus
 * (AMBIGUOUS_PAD_EXIT, "the pad exits at 102.x°"). A round or square pad can be left in any direction, so the
 * exit now snaps to the 45° direction nearest that normal (straight up here), as srj13 example-20's J13 does.
 */
export const TILT_N = 6
const P = 2.54
/** J1's pins: four on the lower row, then two on the upper row, staggered half a pitch. */
export const tiltPins = [0, 1, 2, 3].map((k) => ({ x: k * P, y: 0 })).concat([3.5, 4.5].map((k) => ({ x: k * P, y: P })))
export const tiltBoard = (phase: ReactElement) => (
  <board width="50mm" height="40mm">
    {phase}
    <chip
      name="J1"
      pcbX={-6}
      pcbY={-12}
      footprint={
        <footprint>
          {tiltPins.map((p, k) => (
            <platedhole key={k} portHints={[`pin${k + 1}`]} pcbX={p.x} pcbY={p.y} shape="circle" holeDiameter="0.9mm" outerDiameter="1.5mm" />
          ))}
        </footprint>
      }
    />
    <PadRow name="J2" n={TILT_N} pitch={1.27} rotation={90} x={2} y={12} />
    {laneTraces("L", TILT_N, "J1", "J2", (k) => TILT_N + 1 - k, 1)}
    <bus name="BUS" routingPhaseIndex={1} pcbTraceWidth="0.2mm" connections={laneNames("L", TILT_N)} />
  </board>
)
export const tiltBundles = (extra: Partial<BundleConfig> = {}): BundleConfig[] => [{ bus: "BUS", path: "auto", maxUncoupled: "15mm", ...extra }]

export const tiltFixtures: Fixture[] = [
  { id: "TILTED-ROW", title: "Round pads in a row off the 45° grid: the exit snaps to the nearest 45° direction", bundles: tiltBundles(), board: tiltBoard },
]

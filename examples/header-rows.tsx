import type { ReactElement } from "react"
import type { BundleConfig } from "../src"
import { PadRow, laneNames, type Fixture } from "./lib"

/**
 * A bus into both rows of a through-hole 2x4 pin header (J1, 2.54 mm pitch, 1.5 mm pads): all four pins of the
 * lower row and the middle two of the upper row, with the guide leaving upwards. The lower row's pins sit behind
 * the upper row's, and a through-hole pad is on every layer, so no lane can pass under it: the lower row's lanes
 * thread the 1.04 mm gaps between the upper row's pads, on the same layer (src/thread.ts), as a person routes a
 * header. The upper row's two outer pins are on other nets.
 *
 * ROW2-TH-TIGHT is the same bus into a 2.0 mm header with 1.7 mm pads: its 0.3 mm gaps take no lane, so the
 * router refuses and says the pad sits behind another row (a `pad-row` refusal), offering a breakout or other pins
 * rather than sub-buses. The pad in the way is one of the bus's own (the upper row's middle pins), so the code is
 * ENTRY_PITCH_TOO_SMALL, as README "When nothing fits" says; OBSTACLE_COLLISION is for a pad of another net.
 */
export const HEADER_N = 6
/** The bus's pins in lane order across the header, left to right: lower 1, lower 2, upper 2, lower 3, upper 3, lower 4. */
const header = (pitch: number) => {
  const col = (k: number) => (k - 1.5) * pitch
  const lower = [0, 1, 2, 3].map((k) => ({ x: col(k), y: -pitch / 2 }))
  const upper = [0, 1, 2, 3].map((k) => ({ x: col(k), y: pitch / 2 }))
  // pin1-4 lower row, pin5-6 the upper row's middle pins (on the bus), pin7-8 its outer pins (other nets).
  return [...lower, upper[1]!, upper[2]!, upper[0]!, upper[3]!]
}
/** Lane k (1-based, as wired) goes to J2.pin(order[k-1]): J2's pins in the order the lanes arrive. */
const ORDER = [6, 5, 3, 1, 4, 2]
export const headerBoard =
  (o: { pitch?: number; pad?: number } = {}) =>
  (phase: ReactElement) => {
    const pitch = o.pitch ?? 2.54
    const pins = header(pitch)
    return (
      <board width="40mm" height="40mm">
        {phase}
        <chip
          name="J1"
          pcbX={0}
          pcbY={-10}
          footprint={
            <footprint>
              {pins.map((p, k) => (
                <platedhole key={k} portHints={[`pin${k + 1}`]} pcbX={p.x} pcbY={p.y} shape="circle" holeDiameter="1mm" outerDiameter={`${o.pad ?? 1.5}mm`} />
              ))}
            </footprint>
          }
        />
        <PadRow name="J2" n={HEADER_N} pitch={1.27} rotation={90} x={-4} y={12} />
        {Array.from({ length: HEADER_N }, (_, i) => (
          <trace key={i} name={`L${i + 1}`} from={`.J1 > .pin${i + 1}`} to={`.J2 > .pin${ORDER[i]}`} routingPhaseIndex={1} />
        ))}
        <bus name="BUS" routingPhaseIndex={1} pcbTraceWidth="0.15mm" connections={laneNames("L", HEADER_N)} />
      </board>
    )
  }
export const headerBundles = (extra: Partial<BundleConfig> = {}): BundleConfig[] => [{ bus: "BUS", path: "auto", maxUncoupled: "15mm", ...extra } as BundleConfig]

export const headerFixtures: (Fixture & { expect?: string })[] = [
  { id: "ROW2-TH", title: "Both rows of a through-hole header: the lower row's lanes thread between the upper row's pads", bundles: headerBundles(), board: headerBoard() },
  {
    id: "ROW2-TH-TIGHT",
    title: "A 2.0 mm header with 1.7 mm pads: no lane fits between the pads, so the router says the pad sits behind another row",
    expect: "ENTRY_PITCH_TOO_SMALL",
    bundles: headerBundles(),
    board: headerBoard({ pitch: 2.0, pad: 1.7 }),
  },
]

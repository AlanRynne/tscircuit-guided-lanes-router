import type { ReactElement } from "react"
import type { BundleInput } from "../src"
import { Pads, type Fixture } from "./lib"

/**
 * Fanout step (`fanout: "auto"`, src/chip-fanout.ts). U1 is a 24-pin QFN-style chip, 6 pins a side at 0.5 mm
 * pitch, numbered anticlockwise from the top of its left side; J1 is a 1 mm-pitch header to its right.
 *
 * - CHIP-FANOUT-OFF: 2 pins from each of U1's four sides, `path: "auto"` alone. No exit suits pins facing four
 *   ways, so the planner refuses the end.
 * - CHIP-FANOUT: the same bus with `fanout: "auto"`. tscircuit's autorouter escapes the 8 pins to the right edge of
 *   a box round U1, and the lanes run from there to J1.
 * - CHIP-FANOUT-CORNER: 3 top pins and 2 right-side pins to a header up and to the right. The lanes route
 *   without a fanout, so fanout: "auto" makes none.
 */
const side = 6
const pitch = 0.5
const off = 2.1
const along = (k: number) => (k - (side - 1) / 2) * pitch
const qfn = [
  ...Array.from({ length: side }, (_, k) => ({ x: -off, y: -along(k), w: 0.8, h: 0.28 })),
  ...Array.from({ length: side }, (_, k) => ({ x: along(k), y: -off, w: 0.28, h: 0.8 })),
  ...Array.from({ length: side }, (_, k) => ({ x: off, y: along(k), w: 0.8, h: 0.28 })),
  ...Array.from({ length: side }, (_, k) => ({ x: -along(k), y: off, w: 0.28, h: 0.8 })),
]
const header = (n: number) => Array.from({ length: n }, (_, k) => ({ x: 0, y: (n - 1) / 2 - k, w: 1.5, h: 0.6 }))

/** U1 pin `pins[i]` to J1 pin `i + 1` (J1's pin 1 at the top), one bus. */
export const chipFanoutBoard =
  (pins: number[], j1: { x: number; y: number }) =>
  (phase: ReactElement): ReactElement => (
    <board width="44mm" height="30mm">
      {phase}
      <Pads name="U1" x={-10} y={-4} pads={qfn} />
      <Pads name="J1" x={j1.x} y={j1.y} pads={header(pins.length)} />
      {pins.map((pin, i) => (
        <trace key={i} name={`Q${i + 1}`} from={`.U1 > .pin${pin}`} to={`.J1 > .pin${i + 1}`} routingPhaseIndex={1} />
      ))}
      <bus name="BUS" routingPhaseIndex={1} pcbTraceWidth="0.15mm" connections={pins.map((_, i) => `Q${i + 1}`)} />
    </board>
  )

/** Two pins a side; J1 takes them in their order round the chip, so the escapes need not cross. */
export const FOUR_SIDE_PINS = [3, 24, 23, 16, 15, 10, 9, 4]
/** Top side's right-hand three (21, 20, 19) and the right side's top two (18, 17). */
export const TWO_SIDE_PINS = [21, 20, 19, 18, 17]

const bundles = (extra: Partial<BundleInput> = {}): BundleInput[] => [{ bus: "BUS", pcbTraceSpacing: "0.5mm", path: "auto", ...extra }]

export const chipFanoutOff: Fixture & { expect: string } = {
  id: "CHIP-FANOUT-OFF",
  title: 'Pins on all four sides of a QFN, path: "auto" alone: pins on the far side have no exit that faces the lane',
  expect: "AMBIGUOUS_PAD_EXIT",
  bundles: bundles(),
  board: chipFanoutBoard(FOUR_SIDE_PINS, { x: 12, y: -4 }),
}
export const chipFanoutFixtures: Fixture[] = [
  { id: "CHIP-FANOUT", title: 'fanout: "auto": the autorouter escapes the QFN\'s four sides to one edge, the lanes run on from there', bundles: bundles({ fanout: "auto" }), board: chipFanoutBoard(FOUR_SIDE_PINS, { x: 12, y: -4 }) },
  { id: "CHIP-FANOUT-CORNER", title: 'fanout: "auto" on pins round one corner of the QFN: the lanes route without one, so none is made', bundles: bundles({ fanout: "auto" }), board: chipFanoutBoard(TWO_SIDE_PINS, { x: 12, y: 6 }) },
]

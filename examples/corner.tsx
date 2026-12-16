import type { ReactElement } from "react"
import type { BundleInput } from "../src"
import { Pads, type Fixture } from "./lib"

/**
 * Corner ends: a bus whose pins sit on more than one side of a chip. U1 is a 24-pin QFN-style chip (6 pins a
 * side at 0.5 mm pitch, numbered anticlockwise from the top of its left side). No single exit suits pins on
 * different sides, so each pin that doesn't face along the guide gets its own lead first (src/corner.ts):
 *
 * - CORNER: 3 pins on U1's top side and 2 on its right side, to header J1 up and to the right. The right-side
 *   pins leave sideways, turn and run up beside the chip; `path: "auto"` plans the guide.
 * - CORNER-WRAP: 2 pins from each of U1's four sides to J1 on the right. Side pins turn along the chip; the
 *   left side's pins, facing away from J1, run out, along the top or bottom, round the corner and back along
 *   the chip like rings.
 * - CORNER-PEEL: 5 pins along U1's top side and the top pin of its right side (one line peeling off round the
 *   corner), on a drawn guide.
 */
const side = 6
const pitch = 0.5
const off = 2.1
const along = (k: number) => (k - (side - 1) / 2) * pitch
const u1Pads = [
  // pins 1-6: left side, top to bottom
  ...Array.from({ length: side }, (_, k) => ({ x: -off, y: -along(k), w: 0.8, h: 0.28 })),
  // pins 7-12: bottom, left to right
  ...Array.from({ length: side }, (_, k) => ({ x: along(k), y: -off, w: 0.28, h: 0.8 })),
  // pins 13-18: right side, bottom to top
  ...Array.from({ length: side }, (_, k) => ({ x: off, y: along(k), w: 0.8, h: 0.28 })),
  // pins 19-24: top, right to left
  ...Array.from({ length: side }, (_, k) => ({ x: -along(k), y: off, w: 0.28, h: 0.8 })),
]
const header = (n: number) => Array.from({ length: n }, (_, k) => ({ x: 0, y: (n - 1) / 2 - k, w: 1.5, h: 0.6 }))

/** U1 pins `pins[i]` to J1 pin `i + 1` (J1's pin 1 at the top), all in one bus. */
const cornerBoard =
  (pins: number[], j1: { x: number; y: number }) =>
  (phase: ReactElement): ReactElement => (
    <board width="44mm" height="30mm">
      {phase}
      <Pads name="U1" x={-10} y={-4} pads={u1Pads} />
      <Pads name="J1" x={j1.x} y={j1.y} pads={header(pins.length)} />
      {pins.map((pin, i) => (
        <trace key={i} name={`C${i + 1}`} from={`.U1 > .pin${pin}`} to={`.J1 > .pin${i + 1}`} routingPhaseIndex={1} />
      ))}
      <bus name="BUS" routingPhaseIndex={1} pcbTraceWidth="0.15mm" connections={pins.map((_, i) => `C${i + 1}`)} />
    </board>
  )

const bundles = (extra: Partial<BundleInput> = {}): BundleInput[] => [{ bus: "BUS", pcbTraceSpacing: "0.5mm", ...extra }]

/** Top side's three right-hand pins (21, 20, 19 from left to right) and the right side's top two (18, 17). */
export const CORNER_PINS = [21, 20, 19, 18, 17]
/**
 * Two pins a side, wired so no lanes cross: J1's pins take them in the order round the chip, starting from the
 * left side's upper pin (which wraps over the top, outermost) and ending with its lower one (under the bottom).
 */
export const WRAP_PINS = [3, 24, 23, 16, 15, 10, 9, 4]
/** The top side (24 … 20, left to right) and the right side's top pin (18), peeling off round the corner. */
export const PEEL_PINS = [24, 23, 22, 21, 20, 18]

export const cornerFixtures: Fixture[] = [
  {
    id: "CORNER",
    title: 'Pins on two sides of a chip corner: the side pins turn up beside the chip (path: "auto")',
    bundles: bundles({ path: "auto" }),
    board: cornerBoard(CORNER_PINS, { x: 12, y: 6 }),
  },
  {
    id: "CORNER-WRAP",
    title: 'Pins on all four sides: side pins turn along the chip, far-side pins wrap round a corner (path: "auto")',
    // The far-side leads run round the chip outside the bundle: let them run up to 15 mm.
    bundles: bundles({ path: "auto", maxUncoupled: "15mm" }),
    board: cornerBoard(WRAP_PINS, { x: 12, y: -4 }),
  },
  {
    id: "CORNER-PEEL",
    title: "Five pins along the top and one peeling off round the corner, on a drawn guide",
    bundles: bundles({
      path: [
        { x: -10.5, y: 0 },
        { x: -10.5, y: 4 },
        { x: -6.5, y: 8 },
        { x: 10, y: 8 },
      ],
    }),
    board: cornerBoard(PEEL_PINS, { x: 12, y: 8 }),
  },
]

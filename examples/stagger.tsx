import type { ReactElement } from "react"
import { PadRow, groundPour, type Fixture } from "./lib"
import { Switch } from "./matrix"

/**
 * One half of a column-staggered split keyboard (each column ¼ key higher than the one before, as
 * ergonomic boards stagger them), 3 rows × 5 columns, every switch wired directly to the half's MCU.
 * The only guide is a straight line into U1; `tree: "auto"` finds the rest. With `runs: "45"` the
 * planner can cut across the stagger diagonally instead of climbing it in steps.
 *
 * Pin 2 of every switch is ground, connected by a copper pour on the bottom layer.
 */
export const STAGGER_ROWS = 3
export const STAGGER_COLS = 5
const PITCH = 19.05
/** Column c sits c quarter-keys higher than column 0. */
export const stx = (c: number) => -75 + c * PITCH
export const sty = (r: number, c: number) => 10 + (c * PITCH) / 4 - r * PITCH
export const stk = (r: number, c: number) => r * STAGGER_COLS + c + 1
const GUIDE_Y = 0.5 // between the first two rows of the outer column

/**
 * U1's wiring, pin 1 first: the order the planner suggests for this board (`bun run pin-order
 * STAGGER-AUTO`), so the tree is the cheapest one rather than one bent to fit a plain order.
 */
export const STAGGER_ORDER = ["K11", "K15", "K14", "K13", "K12", "K6", "K7", "K1", "K2", "K8", "K9", "K10", "K3", "K4", "K5"]

const keys: ReactElement[] = []
for (let r = 0; r < STAGGER_ROWS; r++)
  for (let c = 0; c < STAGGER_COLS; c++) keys.push(<Switch key={`sw${stk(r, c)}`} name={`SW${stk(r, c)}`} x={stx(c)} y={sty(r, c)} />)
const ground = groundPour(Array.from({ length: STAGGER_ROWS * STAGGER_COLS }, (_, i) => `.SW${i + 1} > .pin2`))

export function staggerFixture(id: string, title: string, runs: "square" | "45", order = STAGGER_ORDER): Fixture {
  const signals = order.map((n, i) => <trace key={n} name={`L_${n}`} from={`.SW${n.slice(1)} > .pin1`} to={`.U1 > .pin${i + 1}`} routingPhaseIndex={1} />)
  return {
    id,
    title,
    bundles: [{ bus: "KEYS", entry: "taps", tree: { planner: "search", runs }, path: [{ x: -85, y: GUIDE_Y }, { x: 25, y: GUIDE_Y }], maxUncoupled: "10mm" }],
    board: (phase) => (
      <board width="170mm" height="95mm">
        {phase}
        {keys}
        {ground}
        <PadRow name="U1" n={order.length} pitch={1.27} x={35} y={GUIDE_Y} />
        {signals}
        <bus name="KEYS" routingPhaseIndex={1} pcbTraceWidth="0.2mm" connections={order.map((n) => `L_${n}`)} />
      </board>
    ),
  }
}

export const staggerAutoFixture = staggerFixture("STAGGER-AUTO", "A column-staggered split keyboard half: 15 keys wired directly to U1, collected by a tree with 45° runs", "45")
/** The same board planned with horizontal and vertical runs only, for comparison (pins wired as its own planner suggests). */
export const STAGGER_SQUARE_ORDER = ["K14", "K15", "K13", "K12", "K11", "K6", "K7", "K1", "K2", "K8", "K9", "K10", "K5", "K4", "K3"]
export const staggerSquareFixture = staggerFixture("STAGGER-SQUARE", "The same keyboard half with square runs only: the tree climbs the stagger in steps", "square", STAGGER_SQUARE_ORDER)

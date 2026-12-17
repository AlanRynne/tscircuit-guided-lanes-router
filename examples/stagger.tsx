import type { ReactElement } from "react"
import { PadRow, groundPour, type Fixture } from "./lib"
import { Switch } from "./matrix"

/**
 * One half of a column-staggered split keyboard (each column ¼ key higher than the one before, as
 * ergonomic boards stagger them), 3 rows × 5 columns, every switch wired directly to the half's MCU.
 * The only guide is a straight line into U1; `tree: "auto"` finds the rest. By default that is a comb:
 * the trunk steps along the stagger between the first two rows and each column gets one straight
 * branch, as you would draw it by hand. STAGGER-45 and STAGGER-SQUARE show the grid search alone
 * (`comb: false`): with `runs: "45"` it cuts across the stagger diagonally, square it climbs in steps.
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
 * STAGGER-AUTO`), so the tree is the one it would choose rather than one bent to fit a plain order.
 * The comb delivers the top row, then the lower two rows column by column.
 */
export const STAGGER_ORDER = ["K15", "K14", "K13", "K12", "K11", "K1", "K6", "K2", "K7", "K3", "K8", "K4", "K9", "K5", "K10"]
/** The grid search's own suggestion with 45° runs (`comb: false`). */
export const STAGGER_45_ORDER = ["K11", "K15", "K14", "K13", "K12", "K6", "K7", "K1", "K2", "K8", "K9", "K10", "K3", "K4", "K5"]

const keys: ReactElement[] = []
for (let r = 0; r < STAGGER_ROWS; r++)
  for (let c = 0; c < STAGGER_COLS; c++) keys.push(<Switch key={`sw${stk(r, c)}`} name={`SW${stk(r, c)}`} x={stx(c)} y={sty(r, c)} />)
const ground = groundPour(Array.from({ length: STAGGER_ROWS * STAGGER_COLS }, (_, i) => `.SW${i + 1} > .pin2`))

export function staggerFixture(id: string, title: string, runs: "square" | "45", order = STAGGER_ORDER, comb = true): Fixture {
  const signals = order.map((n, i) => <trace key={n} name={`L_${n}`} from={`.SW${n.slice(1)} > .pin1`} to={`.U1 > .pin${i + 1}`} routingPhaseIndex={1} />)
  return {
    id,
    title,
    bundles: [{ bus: "KEYS", entry: "taps", tree: { planner: "search", runs, ...(comb ? {} : { comb: false }) }, path: [{ x: -85, y: GUIDE_Y }, { x: 25, y: GUIDE_Y }], maxUncoupled: "10mm" }],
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

export const staggerAutoFixture = staggerFixture("STAGGER-AUTO", "A column-staggered split keyboard half: 15 keys wired directly to U1, collected by a comb: a trunk that steps with the stagger and one straight branch per column", "45")
/** The grid search alone with 45° runs, for comparison (pins wired as it suggests). */
export const stagger45Fixture = staggerFixture("STAGGER-45", "The same keyboard half planned by the grid search alone with 45° runs (comb: false)", "45", STAGGER_45_ORDER, false)
/** The grid search alone with horizontal and vertical runs only (pins wired as it suggests). */
export const STAGGER_SQUARE_ORDER = ["K14", "K15", "K13", "K12", "K11", "K6", "K7", "K1", "K2", "K8", "K9", "K10", "K5", "K4", "K3"]
export const staggerSquareFixture = staggerFixture("STAGGER-SQUARE", "The same keyboard half, grid search alone with square runs only (comb: false): the tree climbs the stagger in steps", "square", STAGGER_SQUARE_ORDER, false)

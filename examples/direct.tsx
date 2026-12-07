import type { ReactElement } from "react"
import { PadRow, groundPour, type Fixture } from "./lib"
import { COLS, PIN1, ROWS, Switch, k, sx, sy } from "./matrix"
import type { Pt } from "../src/geometry"

/**
 * The same 4 × 4 keys, wired directly: no diodes, rows or columns. Each switch's pin 1 has its own
 * line to the MCU, and all 16 lines are collected in the gap between the first and second rows of
 * keys by one guided bundle (`entry: "taps"`), into U1 on the right.
 *
 * - Row 1 (above the gap) drops straight in from above.
 * - Row 2 (below the gap) rises straight in from below.
 * - Rows 3 and 4 stay on top: out of the switch to the left, up the free channel between that switch
 *   column and the one before, and into the bundle from below (`approach` waypoints). In each
 *   channel the row-4 line runs outside the row-3 line, so the two never cross.
 *
 * Pin 2 of every switch is ground, connected by a copper pour on the bottom layer rather than traces.
 */
const GAP_Y = 20
const JOIN_Y = 14 // where rows 3 and 4 turn in towards the bundle, below it
const channelX = (c: number) => sx(c) - 19.05 / 2 // halfway between switch columns c − 1 and c
const pinY = (r: number) => sy(r) + PIN1.y

/** The order the lanes arrive at U1, bottom (pin 1) to top. */
function laneOrder() {
  // Below the bundle, lines join in order along the gap; the last to join takes the lowest lane.
  const below: string[] = []
  for (let c = 0; c < COLS; c++) for (const r of [3, 2, 1]) below.push(`K${k(r, c)}`)
  // Above it, the first to join takes the lowest of the upper lanes.
  const above = Array.from({ length: COLS }, (_, c) => `K${k(0, c)}`)
  return [...below.reverse(), ...above]
}

const keys: ReactElement[] = []
for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) keys.push(<Switch key={`sw${k(r, c)}`} name={`SW${k(r, c)}`} x={sx(c)} y={sy(r)} />)

// Ground: pin 2 of every switch, connected by a copper pour on the bottom layer (no traces).
const ground = groundPour(Array.from({ length: ROWS * COLS }, (_, i) => `.SW${i + 1} > .pin2`))

const order = laneOrder()
const signals = order.map((n, i) => <trace key={n} name={`L_${n}`} from={`.SW${n.slice(1)} > .pin1`} to={`.U1 > .pin${i + 1}`} routingPhaseIndex={1} />)

// Rows 3 and 4: left to the channel, then up it. Row 4's line runs outside row 3's.
const approach = []
for (let c = 0; c < COLS; c++)
  for (const [r, dx] of [[2, 0.6], [3, -0.6]] as const)
    approach.push([{ x: channelX(c) + dx, y: pinY(r) }, { x: channelX(c) + dx, y: JOIN_Y }])

export const directFixture: Fixture = {
  id: "DIRECT-GAP",
  title: "4 × 4 keys wired directly: 16 lines collected between the first two rows",
  bundles: [
    {
      bus: "KEYS",
      entry: "taps",
      path: [{ x: -75, y: GAP_Y }, { x: 30, y: GAP_Y }],
      approach,
      // Row 4's lines run ~50 mm up their channel before they join.
      maxUncoupled: "60mm",
    },
  ],
  board: (phase) => (
    <board width="170mm" height="110mm">
      {phase}
      {keys}
      {ground}
      <PadRow name="U1" n={16} pitch={1.27} x={40} y={GAP_Y} />
      {signals}
      <bus name="KEYS" routingPhaseIndex={1} pcbTraceWidth="0.2mm" connections={order.map((n) => `L_${n}`)} />
    </board>
  ),
}

/**
 * The same direct-wired keys, collected by a tree instead of approach waypoints: one branch up each
 * channel between switch columns, merging into the trunk in the gap. Rows 2–4 of the column to a
 * channel's right tap into its branch and climb together; row 1 drops into the trunk from above.
 */
const BRANCH_FROM_Y = pinY(3) - 3.5 // just below the last row's pins
const branches = Array.from({ length: COLS }, (_, c) => [
  { x: channelX(c), y: BRANCH_FROM_Y },
  { x: channelX(c), y: GAP_Y },
])

/** Lane order at U1, bottom (pin 1) to top: the branches as blocks, last to merge lowest; then row 1. */
function treeOrder() {
  const out: string[] = []
  for (let c = COLS - 1; c >= 0; c--) for (const r of [1, 2, 3]) out.push(`K${k(r, c)}`)
  for (let c = 0; c < COLS; c++) out.push(`K${k(0, c)}`)
  return out
}
const treeLanes = treeOrder()
const treeSignals = treeLanes.map((n, i) => <trace key={n} name={`L_${n}`} from={`.SW${n.slice(1)} > .pin1`} to={`.U1 > .pin${i + 1}`} routingPhaseIndex={1} />)

export const directTreeFixture: Fixture = {
  id: "DIRECT-TREE",
  title: "4 × 4 keys wired directly, collected by a tree: one branch per channel into the trunk",
  bundles: [{ bus: "KEYS", entry: "taps", path: [{ x: -75, y: GAP_Y }, { x: 30, y: GAP_Y }], branches, maxUncoupled: "10mm" }],
  board: (phase) => (
    <board width="170mm" height="110mm">
      {phase}
      {keys}
      {ground}
      <PadRow name="U1" n={16} pitch={1.27} x={40} y={GAP_Y} />
      {treeSignals}
      <bus name="KEYS" routingPhaseIndex={1} pcbTraceWidth="0.2mm" connections={treeLanes.map((n) => `L_${n}`)} />
    </board>
  ),
}

/**
 * The same keys again, but nobody draws the tree: the only guide is the straight line through the
 * gap, and `tree: "auto"` finds the trunk and its branches (shortest routes that merge early and stay
 * grouped). U1's pins are fixed by the circuit and wired in a plain order, and the planner fits the
 * tree to them: from pin 1, rows 2–4 column by column (the column nearest U1 first, top row down), then
 * row 1 left to right.
 */
export const PLAIN_ORDER = [
  ...Array.from({ length: COLS }, (_, i) => [1, 2, 3].map((r) => `K${k(r, COLS - 1 - i)}`)).flat(),
  ...Array.from({ length: COLS }, (_, c) => `K${k(0, c)}`),
]

/**
 * The order the planner would pick with free pins (`suggestPinOrder`, run on DIRECT-AUTO): wiring U1
 * this way gives the cheapest tree. Regenerate with `bun run pin-order DIRECT-AUTO`.
 */
export const SUGGESTED_ORDER = ["K8", "K12", "K16", "K7", "K11", "K15", "K6", "K10", "K14", "K5", "K9", "K13", "K1", "K2", "K3", "K4"]

function autoFixture(id: string, title: string, order: string[]): Fixture {
  const signals = order.map((n, i) => <trace key={n} name={`L_${n}`} from={`.SW${n.slice(1)} > .pin1`} to={`.U1 > .pin${i + 1}`} routingPhaseIndex={1} />)
  return {
    id,
    title,
    bundles: [{ bus: "KEYS", entry: "taps", tree: "auto", path: [{ x: -75, y: GAP_Y }, { x: 30, y: GAP_Y }], maxUncoupled: "10mm" }],
    board: (phase) => (
      <board width="170mm" height="110mm">
        {phase}
        {keys}
        {ground}
        <PadRow name="U1" n={16} pitch={1.27} x={40} y={GAP_Y} />
        {signals}
        <bus name="KEYS" routingPhaseIndex={1} pcbTraceWidth="0.2mm" connections={order.map((n) => `L_${n}`)} />
      </board>
    ),
  }
}

export const directAutoFixture = autoFixture("DIRECT-AUTO", "4 × 4 keys wired directly to U1 in plain order, collected by a tree the router finds from one guide line", PLAIN_ORDER)
export const directAutoSuggestedFixture = autoFixture(
  "DIRECT-AUTO-SUGGESTED",
  "The same, with U1 wired in the order the planner suggests: the cheapest tree",
  SUGGESTED_ORDER,
)

/**
 * The same keys with a hand-sketched tree, used exactly as drawn (no planner): two runs along the gaps
 * between key rows that turn up a channel into the trunk, and a climb up the last channel. Lines tap
 * the nearest straight beside them; `maxUncoupled` is raised so every pad reaches one.
 */
export const SKETCH_BRANCHES: Pt[][] = [
  [{ x: -75, y: -3.5 }, { x: -53.5, y: -3.5 }, { x: -53.5, y: GAP_Y }],
  [{ x: -72, y: -22 }, { x: -35, y: -22 }, { x: -35, y: GAP_Y }],
  [{ x: -16, y: -32 }, { x: -16, y: GAP_Y }],
]
/** U1 wired in the order the sketched tree delivers the lanes, from pin 1. */
export const SKETCH_ORDER = ["K8", "K12", "K16", "K15", "K7", "K11", "K14", "K13", "K10", "K6", "K9", "K5", "K1", "K2", "K3", "K4"]
export const SKETCH_MAX_UNCOUPLED = "12mm"
const sketchSignals = SKETCH_ORDER.map((n, i) => <trace key={n} name={`L_${n}`} from={`.SW${n.slice(1)} > .pin1`} to={`.U1 > .pin${i + 1}`} routingPhaseIndex={1} />)
export const directSketchFixture: Fixture = {
  id: "DIRECT-SKETCH",
  title: "4 × 4 keys wired directly, collected by a hand-sketched tree used as drawn",
  bundles: [{ bus: "KEYS", entry: "taps", path: [{ x: -75, y: GAP_Y }, { x: 30, y: GAP_Y }], branches: SKETCH_BRANCHES, maxUncoupled: SKETCH_MAX_UNCOUPLED }],
  board: (phase) => (
    <board width="170mm" height="110mm">
      {phase}
      {keys}
      {ground}
      <PadRow name="U1" n={16} pitch={1.27} x={40} y={GAP_Y} />
      {sketchSignals}
      <bus name="KEYS" routingPhaseIndex={1} pcbTraceWidth="0.2mm" connections={SKETCH_ORDER.map((n) => `L_${n}`)} />
    </board>
  ),
}

/**
 * Lane swaps (custom pin mappings): the hand-drawn tree of DIRECT-TREE, with U1 wired in key order (pin 1 =
 * K1, pin 2 = K2, ...) instead of the order the tree delivers. Each branch sorts its lanes on its straight
 * after its last tap, and the trunk merges each branch as it joins (src/swap.ts). No order is refused.
 */
export const KEY_ORDER = Array.from({ length: ROWS * COLS }, (_, i) => `K${i + 1}`)
const keyOrderSignals = KEY_ORDER.map((n, i) => <trace key={n} name={`L_${n}`} from={`.SW${n.slice(1)} > .pin1`} to={`.U1 > .pin${i + 1}`} routingPhaseIndex={1} />)
export const directTreeSwapFixture: Fixture = {
  id: "DIRECT-TREE-SWAP",
  title: "The drawn tree with U1 wired in key order: lanes swap into place, near the leaves first",
  bundles: [{ bus: "KEYS", entry: "taps", path: [{ x: -75, y: GAP_Y }, { x: 30, y: GAP_Y }], branches, maxUncoupled: "10mm" }],
  board: (phase) => (
    <board width="170mm" height="110mm">
      {phase}
      {keys}
      {ground}
      <PadRow name="U1" n={16} pitch={1.27} x={40} y={GAP_Y} />
      {keyOrderSignals}
      <bus name="KEYS" routingPhaseIndex={1} pcbTraceWidth="0.2mm" connections={KEY_ORDER.map((n) => `L_${n}`)} />
    </board>
  ),
}

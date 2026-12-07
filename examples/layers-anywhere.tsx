import type { ReactElement } from "react"
import { Pads, type Fixture } from "./lib"

/**
 * Layer changes anywhere in a tap tree: a via row on the trunk before taps, a via row on a branch, and taps
 * that join on whichever layer their line runs on there. A guide point's `layer` holds from that point on; a
 * branch starts on its first point's layer and must arrive on its parent's layer where it merges.
 *   LA1  the trunk drops to bottom at x = -14; three more taps join after it, on bottom (TP5's pad is on top,
 *        so it comes in through a tap via, vias: "auto")
 *   LA2  a branch starts at bottom-side test points, changes up to top in its own via row, and merges
 *   LA3  LA2's board with no branch drawn: tree.layers "all" lets the planner start lines on bottom
 *   LA4  LA2 with two branch lanes exchanged at J1: the swap block sits on the branch, on its layer
 */

const Tp = (p: { name: string; x: number; y: number; layer?: "top" | "bottom" }) => (
  <chip name={p.name} pcbX={p.x} pcbY={p.y} layer={p.layer} footprint={<footprint><smtpad shape="rect" width="1mm" height="1mm" pcbX={0} pcbY={0} portHints={["pin1"]} /></footprint>} />
)

/** An n-pin header at x, pin 1 at the top, on either side of the board. */
const header = (name: string, n: number, x: number, layer: "top" | "bottom") => {
  const pads = Array.from({ length: n }, (_, k) => ({ x: 0, y: ((n - 1) / 2 - k) * 1.27, w: 1.5, h: 0.6 }))
  if (layer === "top") return <Pads name={name} x={x} y={0} pads={pads} />
  return (
    <chip
      name={name}
      pcbX={x}
      pcbY={0}
      layer="bottom"
      footprint={<footprint>{pads.map((q, k) => <smtpad key={k} portHints={[`pin${k + 1}`]} pcbX={q.x} pcbY={q.y} width={`${q.w}mm`} height={`${q.h}mm`} shape="rect" />)}</footprint>}
    />
  )
}

type Tap = { x: number; y: number; layer?: "top" | "bottom" }
/** Test points TP1… tapped into a bus that ends at header J1 (x = 30); TPk is wired to J1 pin pins[k - 1]. */
const tapBoard = (taps: Tap[], pins: number[], j1: "top" | "bottom") => (phase: ReactElement) => (
  <board width="80mm" height="45mm">
    {phase}
    {taps.map((t, i) => <Tp key={i} name={`TP${i + 1}`} {...t} />)}
    {header("J1", taps.length, 30, j1)}
    {taps.map((_, i) => <trace key={i} name={`T${i + 1}`} from={`.TP${i + 1} > .pin1`} to={`.J1 > .pin${pins[i]}`} routingPhaseIndex={1} />)}
    <bus name="BUS" routingPhaseIndex={1} pcbTraceWidth="0.2mm" connections={taps.map((_, i) => `T${i + 1}`)} />
  </board>
)

const LA1_TAPS: Tap[] = [
  { x: -30, y: 5 }, { x: -26, y: -5 }, { x: -22, y: 6 },
  { x: -4, y: -6, layer: "bottom" }, { x: 0, y: 6 }, { x: 4, y: -7, layer: "bottom" },
]
/** Two taps on the trunk (top), three bottom-side test points on the branch before its via row, one top one after. */
const LA2_TAPS: Tap[] = [
  { x: -32, y: -6 }, { x: -27, y: -6 },
  { x: -34, y: 16, layer: "bottom" }, { x: -30, y: 16, layer: "bottom" }, { x: -26, y: 16, layer: "bottom" }, { x: -12, y: 16 },
]
const LA2_PINS = [5, 6, 4, 3, 2, 1]
const trunk = [{ x: -36, y: 0 }, { x: 26, y: 0 }]
/** Starts on bottom, changes up to top at x = -19, merges into the trunk at x = -4. */
const bottomBranch = [{ x: -36, y: 11, layer: "bottom" }, { x: -19, y: 11, layer: "top" }, { x: -4, y: 11 }, { x: -4, y: 0 }]

export const layerTreeFixtures: Fixture[] = [
  {
    id: "LA1",
    title: "Trunk changes to bottom before three more taps; TP5's pad is on top and joins through a tap via",
    bundles: [{ bus: "BUS", entry: "taps", vias: "auto", path: [{ x: -34, y: 0 }, { x: -14, y: 0, layer: "bottom" }, { x: 26, y: 0 }], maxUncoupled: "14mm" }],
    board: tapBoard(LA1_TAPS, [3, 4, 2, 5, 1, 6], "bottom"),
  },
  {
    id: "LA2",
    title: "A branch from bottom-side pads changes up to top in its own via row, then merges into the top trunk",
    bundles: [{ bus: "BUS", entry: "taps", maxUncoupled: "14mm", path: trunk, branches: [bottomBranch] }],
    board: tapBoard(LA2_TAPS, LA2_PINS, "top"),
  },
  {
    id: "LA3",
    title: "LA2's board with no branch drawn: tree.layers \"all\" starts lines on their pads' layer",
    bundles: [{ bus: "BUS", entry: "taps", maxUncoupled: "14mm", path: trunk, tree: { layers: "all" } }],
    board: tapBoard(LA2_TAPS, LA2_PINS, "top"),
  },
  {
    id: "LA4",
    title: "LA2 with two branch lanes exchanged at J1: the swap block sits on the branch, crossing under on top",
    bundles: [{ bus: "BUS", entry: "taps", maxUncoupled: "14mm", path: trunk, branches: [bottomBranch] }],
    board: tapBoard(LA2_TAPS, [5, 6, 3, 4, 2, 1], "top"),
  },
]

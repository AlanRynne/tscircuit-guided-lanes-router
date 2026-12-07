/**
 * Layer changes anywhere (prototype): via rows before taps, on branches, and taps on either layer.
 *   LA1  the trunk drops to bottom before three more taps join it there; one tap pad is on top (tap via)
 *   LA2  a branch starts at bottom-side pads, changes up to top in its own via row, then merges into the trunk
 *   bun probes/layers-anywhere/render.tsx
 */
import type { ReactElement } from "react"
import type { Fixture } from "../../examples/lib"
import { Pads } from "../../examples/lib"

const Tp = (p: { name: string; x: number; y: number; layer?: "top" | "bottom" }) => (
  <chip name={p.name} pcbX={p.x} pcbY={p.y} layer={p.layer} footprint={<footprint><smtpad shape="rect" width="1mm" height="1mm" pcbX={0} pcbY={0} portHints={["pin1"]} /></footprint>} />
)
const header = (name: string, n: number, x: number, layer: "top" | "bottom") =>
  layer === "top" ? (
    <Pads name={name} x={x} y={0} pads={Array.from({ length: n }, (_, k) => ({ x: 0, y: ((n - 1) / 2 - k) * 1.27, w: 1.5, h: 0.6 }))} />
  ) : (
    <chip name={name} pcbX={x} pcbY={0} layer="bottom" footprint={<footprint>{Array.from({ length: n }, (_, k) => <smtpad key={k} portHints={[`pin${k + 1}`]} pcbX={0} pcbY={((n - 1) / 2 - k) * 1.27} width="1.5mm" height="0.6mm" shape="rect" />)}</footprint>} />
  )

type T = { x: number; y: number; layer?: "top" | "bottom" }
const tapBoard = (taps: T[], pins: number[], j1: "top" | "bottom", extra?: ReactElement) => (phase: ReactElement) => (
  <board width="80mm" height="45mm">
    {phase}
    {taps.map((t, i) => <Tp key={i} name={`TP${i + 1}`} {...t} />)}
    {header("J1", taps.length, 30, j1)}
    {taps.map((_, i) => <trace key={i} name={`T${i + 1}`} from={`.TP${i + 1} > .pin1`} to={`.J1 > .pin${pins[i]}`} routingPhaseIndex={1} />)}
    <bus name="BUS" routingPhaseIndex={1} pcbTraceWidth="0.2mm" connections={taps.map((_, i) => `T${i + 1}`)} />
    {extra}
  </board>
)

const LA1_TAPS: T[] = [
  { x: -30, y: 5 }, { x: -26, y: -5 }, { x: -22, y: 6 },
  { x: -4, y: -6, layer: "bottom" }, { x: 0, y: 6 }, { x: 4, y: -7, layer: "bottom" },
]
const LA2_TAPS: T[] = [
  { x: -32, y: -6 }, { x: -27, y: -6 },
  { x: -34, y: 16, layer: "bottom" }, { x: -30, y: 16, layer: "bottom" }, { x: -26, y: 16, layer: "bottom" }, { x: -12, y: 16 },
]

export function fixtures(pins: { LA1: number[]; LA2: number[] }): Fixture[] {
  return [
    {
      id: "LA1",
      title: "Trunk changes to bottom before three more taps; TP5 is on top and joins through a tap via",
      bundles: [{ bus: "BUS", entry: "taps", vias: "auto", path: [{ x: -34, y: 0 }, { x: -14, y: 0, layer: "bottom" }, { x: 26, y: 0 }], maxUncoupled: "14mm", swaps: "off" }],
      board: tapBoard(LA1_TAPS, pins.LA1, "bottom"),
    },
    {
      id: "LA2",
      title: "A branch from bottom-side pads changes up to top in its own via row, then merges into the top trunk",
      bundles: [{
        bus: "BUS", entry: "taps", swaps: "off", maxUncoupled: "14mm",
        path: [{ x: -36, y: 0 }, { x: 26, y: 0 }],
        branches: [[{ x: -36, y: 11, layer: "bottom" }, { x: -19, y: 11, layer: "top" }, { x: -4, y: 11 }, { x: -4, y: 0 }]],
      }],
      board: tapBoard(LA2_TAPS, pins.LA2, "top"),
    },
    {
      id: "LA3",
      title: "LA2's board with no drawn branch: tree.layers 'all' lets the planner start lines on bottom",
      bundles: [{ bus: "BUS", entry: "taps", swaps: "off", maxUncoupled: "14mm", path: [{ x: -36, y: 0 }, { x: 26, y: 0 }], tree: { layers: "all" } as any }],
      board: tapBoard(LA2_TAPS, pins.LA2, "top"),
    },
  ]
}

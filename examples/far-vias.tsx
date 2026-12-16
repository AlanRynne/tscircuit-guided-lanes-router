import type { ReactElement } from "react"
import type { BundleConfig } from "../src"
import { Pads, type Fixture } from "./lib"

/**
 * Tap vias across the bundle (`vias: "far"`). U1's corner (five pins down its right side, five along its bottom)
 * taps into a bus on bottom that runs to header J1 on the left. Joining beside its pads, as `vias: "auto"` does,
 * the lanes arrive at J1 in reverse, so the bus needs a 10-lane swap block (FAR-VIAS-OFF). With `vias: "far"`
 * each pin runs square across the bundle on top, over its lanes, to a via past its far edge and joins from
 * there: the tap order is mirrored and the lanes reach J1 in order, with one via per line (FAR-VIAS).
 */
export const FAR_N = 10
const u1Pads = [
  ...Array.from({ length: 5 }, (_, k) => ({ x: 0, y: 6 - k, w: 1.5, h: 0.6 })), // right side, top to bottom
  ...Array.from({ length: 5 }, (_, k) => ({ x: -2 - k, y: 0, w: 0.6, h: 1.5 })), // bottom, right to left
]
const j1Pads = Array.from({ length: FAR_N }, (_, k) => ({ x: 0, y: (FAR_N - 1) / 2 - k, w: 1.5, h: 0.6 }))
export const farViasBoard = (pins: (k: number) => number) => (phase: ReactElement) => (
  <board width="60mm" height="34mm">
    {phase}
    <Pads name="U1" x={10} y={2} pads={u1Pads} />
    <Pads name="J1" x={-22} y={-4} pads={j1Pads} />
    {Array.from({ length: FAR_N }, (_, i) => (
      <trace key={i} name={`F${i + 1}`} from={`.U1 > .pin${i + 1}`} to={`.J1 > .pin${pins(i + 1)}`} routingPhaseIndex={1} />
    ))}
    <bus name="BUS" routingPhaseIndex={1} pcbTraceWidth="0.15mm" connections={Array.from({ length: FAR_N }, (_, i) => `F${i + 1}`)} />
  </board>
)
export const farViasBundles = (extra: Partial<BundleConfig> = {}): BundleConfig[] => [
  {
    bus: "BUS",
    entry: "taps",
    layer: "bottom",
    pcbTraceSpacing: "0.5mm",
    path: [{ x: 15, y: 11 }, { x: 15, y: -4 }, { x: -14, y: -4, layer: "top" }, { x: -19, y: -4 }],
    maxUncoupled: "20mm",
    ...extra,
  },
]

export const farViasFixtures: Fixture[] = [
  { id: "FAR-VIAS-OFF", title: 'Tap vias beside their pads (vias: "auto"): the lanes reach J1 reversed and swap in a 10-lane block', bundles: farViasBundles({ vias: "auto" }), board: farViasBoard((k) => k) },
  { id: "FAR-VIAS", title: 'Tap vias across the bundle (vias: "far"): the tap order mirrors, no swap block', bundles: farViasBundles({ vias: "far" }), board: farViasBoard((k) => k) },
]

import { laneNames, laneTraces, PadRow, type Fixture } from "./lib"
import type { StackupInput } from "../src"

/**
 * Phase 4 R (delay matching): a bus whose lanes change layer. A trace on top (microstrip) is faster than one
 * on inner1 (stripline), so equal length isn't equal delay once the lanes take a bend on one layer and the
 * opposite bend on another: the planar skews cancel, the delays don't. `match: "delay"` tunes the fast lanes'
 * stubs until the delays agree within `maxDelaySkew`.
 */

/** JLCPCB's 4-layer 1.6 mm stackup (JLC04161H-3313), as tscircuit core writes it for `fabricatorPreset="jlcpcb_standard"`. */
export const JLC4: StackupInput = {
  plated_hole_copper_thickness: 0.018,
  layers: [
    { layer_type: "copper", layer: "top", thickness: 0.035 },
    { layer_type: "dielectric", dielectric_type: "prepreg", material_name: "3313 RC57%", thickness: 0.0994, relative_permittivity: 4.1 },
    { layer_type: "copper", layer: "inner1", thickness: 0.0152 },
    { layer_type: "dielectric", dielectric_type: "core", material_name: "NP-155F core", thickness: 1.265, relative_permittivity: 4.42 },
    { layer_type: "copper", layer: "inner2", thickness: 0.0152 },
    { layer_type: "dielectric", dielectric_type: "prepreg", material_name: "3313 RC57%", thickness: 0.0994, relative_permittivity: 4.1 },
    { layer_type: "copper", layer: "bottom", thickness: 0.035 },
  ],
}

/** Top → inner1 → top: the left bend runs on inner1, the right bend on top. */
export const delayPath = [
  { x: -24, y: 0 },
  { x: -16, y: 0, layer: "inner1" },
  { x: -4, y: 0 },
  { x: -4, y: 6, layer: "top" },
  { x: -4, y: 12 },
  { x: 24, y: 12 },
]

const delayBoard = (o: { n: number; pitch: number }) => (phase: React.ReactElement) => (
  <board width="80mm" height="40mm" layers={4}>
    {phase}
    <PadRow name="J1" n={o.n} pitch={o.pitch} padWidth={0.6} x={-30} y={0} />
    <PadRow name="J2" n={o.n} pitch={o.pitch} padWidth={0.6} x={30} y={12} rotation={180} />
    {laneTraces("L", o.n, "J1", "J2", (k) => o.n + 1 - k)}
    <bus name="BUS" routingPhaseIndex={1} pcbTraceWidth="0.2mm" connections={laneNames("L", o.n)} />
  </board>
)

export const delayFixtures: Fixture[] = [
  {
    id: "DL1",
    title: "Delay match: a bus top → inner1 → top, delays tuned within 0.5 ps though the planar skew is near zero",
    bundles: [{ bus: "BUS", path: delayPath, match: "delay", maxDelaySkew: "0.5ps", maxUncoupled: "8mm" }],
    options: { stackup: JLC4 },
    board: delayBoard({ n: 4, pitch: 2.54 }),
  },
]

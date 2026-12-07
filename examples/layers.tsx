import { laneNames, laneTraces, PadRow, type Fixture } from "./lib"

/**
 * Phase 3 (layers): a bundle that changes layer part way along its guide. A guide vertex carries `layer`, and
 * every lane drops through its own via in a via row centred on that vertex (src/viarow.ts). J2 sits on the
 * bottom of the board, so the lanes must arrive on bottom.
 */

/** A bus of n lanes from J1 (top) to J2 (bottom side), facing each other at x = ±30. */
const twoLayerBus =
  (o: { n: number; width: string; pitch: number; spacing?: string }) =>
  (phase: React.ReactElement) => (
    <board width="80mm" height="30mm">
      {phase}
      <PadRow name="J1" n={o.n} pitch={o.pitch} padWidth={Math.min(0.6, o.pitch / 2)} x={-30} y={0} />
      <PadRow name="J2" n={o.n} pitch={o.pitch} padWidth={Math.min(0.6, o.pitch / 2)} x={30} y={0} layer="bottom" rotation={180} />
      {laneTraces("L", o.n, "J1", "J2", (k) => o.n + 1 - k)}
      <bus name="BUS" routingPhaseIndex={1} pcbTraceWidth={o.width} connections={laneNames("L", o.n)} />
    </board>
  )

/** The guide: straight across, changing to bottom at x = 0. */
const acrossToBottom = [{ x: -25, y: 0 }, { x: 0, y: 0, layer: "bottom" }, { x: 25, y: 0 }]
const pairPath = [{ x: -18, y: 0 }, { x: 0, y: 0, layer: "bottom" }, { x: 18, y: 0 }]

export const layerFixtures: Fixture[] = [
  {
    id: "L1",
    title: "Via row: 4 lanes top → bottom, one row at a wide pitch",
    bundles: [{ bus: "BUS", path: acrossToBottom }],
    board: twoLayerBus({ n: 4, width: "0.2mm", pitch: 1.27 }),
  },
  {
    id: "L2",
    title: "Staggered via rows: 8 lanes at a pitch tighter than the via",
    bundles: [{ bus: "BUS", path: acrossToBottom, pcbTraceSpacing: "0.45mm", viaDiameter: "0.7mm", viaHoleDiameter: "0.35mm", maxUncoupled: "8mm" }],
    board: twoLayerBus({ n: 8, width: "0.15mm", pitch: 0.8 }),
  },
  {
    id: "L4",
    title: "Relaxing a guide that changes layer: the via row stays put, the bends around it pull taut",
    bundles: [{ bus: "BUS", path: [{ x: -25, y: 0 }, { x: -15, y: 0 }, { x: -15, y: 6 }, { x: 0, y: 6, layer: "bottom" }, { x: 15, y: 6 }, { x: 15, y: 0 }, { x: 25, y: 0 }] }],
    board: twoLayerBus({ n: 4, width: "0.2mm", pitch: 1.27 }),
  },
  {
    id: "L3",
    title: "Pair through a via row: gap and skew kept, barrels in the skew report",
    bundles: [{ pair: 0, path: pairPath }],
    // A plain 1.6 mm two-layer stackup, so the report carries each via's barrel (1.6 mm here).
    options: {
      stackup: {
        layers: [
          { layer_type: "copper", layer: "top", thickness: "1oz" },
          { layer_type: "dielectric", thickness: "1.53mm", relative_permittivity: 4.5 },
          { layer_type: "copper", layer: "bottom", thickness: "1oz" },
        ],
      },
    },
    board: (phase) => (
      <board width="60mm" height="30mm">
        {phase}
        <PadRow name="U1" n={2} pitch={0.65} padLength={1.2} padWidth={0.35} x={-22} y={0} />
        <PadRow name="U2" n={2} pitch={0.65} padLength={1.2} padWidth={0.35} x={22} y={0} layer="bottom" rotation={180} />
        <trace name="DP" from=".U1 > .pin1" to=".U2 > .pin2" routingPhaseIndex={1} />
        <trace name="DM" from=".U1 > .pin2" to=".U2 > .pin1" routingPhaseIndex={1} />
        <differentialpair name="USB" positiveConnection="DP" negativeConnection="DM" pcbTraceGap="0.15mm" maxLengthSkew="0.1mm" maxUncoupledLength="4mm" />
      </board>
    ),
  },
]

import { stagger45Fixture, staggerAutoFixture, staggerSquareFixture } from "./stagger"
import { phase4Fixtures } from "./phase4"
import { directAutoFixture, directAutoSuggestedFixture, directFixture, directSketchFixture, directTreeFixture, directTreeSwapFixture } from "./direct"
import { matrixAutoFixture, matrixFixture, matrixGapFixture, matrixSketchFixture, matrixTopRightFixture } from "./matrix"
import type { ReactElement } from "react"
import { GuidedBus, GuidedPair, type BundleConfig, type GuidedLanesAlgorithm } from "../src"
import { fanoutFixtures } from "./fanout"
import { dualRowFixtures } from "./dualrow"
import { headerFixtures } from "./header-rows"
import { splitDetourFixture, splitFixture, splitOneLayerFixture, splitRiffleFixture, splitSwapFixture } from "./split"
import { layerFixtures } from "./layers"
import { layerTreeFixtures } from "./layers-anywhere"
import { delayFixtures } from "./delay"
import { crossFixture } from "./cross"
import { guardFixtures } from "./guard"
import { tuningFixtures, tzNoZoneFixture } from "./tuning"
import { singleFixtures } from "./single"
import { showcaseFixture } from "./showcase"
import { negotiateFixtures } from "./negotiate"
import { relaxFixtures } from "./relax"
import { taperFixtures } from "./taper"
import { teeFixtures } from "./tee"
import { farViasFixtures } from "./far-vias"
import { autoPathFixtures, autoPathOff } from "./auto-path"
import { cornerFixtures } from "./corner"
import { bigPadFixtures } from "./big-pad-taps"
import { tiltFixtures } from "./tilted-row"
import { impedanceErrorFixtures, impedanceFixtures } from "./impedance"
import { Pads, PadRow, busBoard, laneNames, laneTraces, pairBoard, unusedPhase, type Fixture } from "./lib"

/**
 * Every board fixture from the spec's Test fixtures section. Each is a small synthetic board with
 * generic bare pads; `examples/<id>.circuit.tsx` renders one for tscircuit, and
 * tests/fixtures.test.tsx renders all of them and checks the measured geometry or the named error.
 */

const straight = [{ x: -25, y: 0 }, { x: 25, y: 0 }]
const COS30 = Math.cos(Math.PI / 6)
const SIN30 = 0.5
const TAN30 = Math.tan(Math.PI / 6)

// Relaxing is on by default (it pulls a drawn guide taut). Fixtures that show a drawn shape on purpose (S-bends,
// the U-turn, the 60° turn) set relax: false, so they keep the corners their checks measure.
export const geometryFixtures: Fixture[] = [
  { id: "G1", title: "Straight: 8 lanes, 2-point path", bundles: [{ bus: "BUS", path: straight }], board: busBoard({ n: 8 }) },
  ...[1, 2, 3, 8].map<Fixture>((n) => ({
    id: `G2-${n}`,
    title: `Lane counts: ${n} lane(s) on the same path`,
    bundles: [{ bus: "BUS", path: straight }],
    board: busBoard({ n }),
  })),
  {
    id: "G3",
    title: "45° bend",
    bundles: [{ bus: "BUS", path: [{ x: -25, y: 0 }, { x: 0, y: 0 }, { x: 15, y: 15 }] }],
    board: busBoard({ n: 4, xB: 15 + 5 * Math.SQRT1_2, y1: 15 + 5 * Math.SQRT1_2, rotB: 45, h: 50 }),
  },
  {
    id: "G4",
    title: "90° bend, chamfered",
    bundles: [{ bus: "BUS", path: [{ x: -25, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 12 }] }],
    board: busBoard({ n: 4, xB: 10, y1: 17, rotB: 90, h: 50 }),
  },
  {
    id: "G5",
    title: "S-bend: two opposite 90° turns",
    bundles: [{ bus: "BUS", relax: false, path: [{ x: -25, y: 0 }, { x: -5, y: 0 }, { x: -5, y: 10 }, { x: 25, y: 10 }] }],
    board: busBoard({ n: 4, y1: 10, h: 50 }),
  },
  {
    id: "G6",
    title: "U-turn: two 90° turns the same way",
    bundles: [{ bus: "BUS", relax: false, path: [{ x: -25, y: -8 }, { x: 15, y: -8 }, { x: 15, y: 8 }, { x: -25, y: 8 }] }],
    board: busBoard({ n: 4, y0: -8, xB: -30, y1: 8, map: (k) => 5 - k }),
  },
  {
    id: "G7",
    title: "Path cleanup: duplicate and collinear points",
    bundles: [{ bus: "BUS", path: [{ x: -25, y: 0 }, { x: -25, y: 0 }, { x: -10, y: 0 }, { x: 0, y: 0 }, { x: 25, y: 0 }, { x: 25, y: 0 }] }],
    board: busBoard({ n: 8 }),
  },
  {
    id: "G8",
    title: "Two-row header: staggered 2 × 4 at one end",
    bundles: [{ bus: "BUS", path: straight, maxUncoupled: "7mm" }],
    board: (phase) => (
      <board width="80mm" height="40mm">
        {phase}
        <Pads
          name="J1"
          x={-30}
          y={0}
          pads={Array.from({ length: 8 }, (_, k) => ({ x: k % 2 === 0 ? 1.5 : -1.5, y: (k - 3.5) * 1.27, w: 1.2, h: 0.6 }))}
        />
        <PadRow name="J2" n={8} x={30} y={0} />
        {laneTraces("L", 8, "J1", "J2")}
        <bus name="BUS" routingPhaseIndex={1} pcbTraceWidth="0.2mm" connections={laneNames("L", 8)} />
      </board>
    ),
  },
  {
    id: "G9",
    title: "Rotated end: start header turned 90° to the path",
    bundles: [{ bus: "BUS", path: [{ x: -31, y: 0 }, { x: 25, y: 0 }], maxUncoupled: "7mm" }],
    board: busBoard({ n: 4, dx: 30, map: (k) => 5 - k, extra: [] }),
  },
  { id: "G10", title: "Default path: none given", bundles: [{ bus: "BUS" }], board: busBoard({ n: 8 }) },
  // geometry: "any-angle" and corners: "arc" (README: Corners and angles).
  {
    id: "G11",
    title: "Any angle: a 30° bend",
    bundles: [{ bus: "BUS", geometry: "any-angle", path: [{ x: -25, y: 0 }, { x: 0, y: 0 }, { x: 20 * COS30, y: 20 * SIN30 }] }],
    board: busBoard({ n: 4, xB: 25 * COS30, y1: 25 * SIN30, rotB: 30, h: 50 }),
  },
  {
    id: "G12",
    title: "Any angle: a 60° turn, cut into two 30° turns",
    bundles: [{ bus: "BUS", relax: false, geometry: "any-angle", path: [{ x: -25, y: 0 }, { x: 0, y: 0 }, { x: 15 * SIN30, y: 15 * COS30 }] }],
    board: busBoard({ n: 4, xB: 20 * SIN30, y1: 20 * COS30, rotB: 60, h: 50 }),
  },
  {
    id: "G13",
    title: "Arc corners: a 90° bend",
    bundles: [{ bus: "BUS", corners: "arc", path: [{ x: -25, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 12 }] }],
    board: busBoard({ n: 4, xB: 10, y1: 17, rotB: 90, h: 50 }),
  },
  {
    id: "G14",
    title: "Any angle with arc corners: a 30° S-bend",
    bundles: [{ bus: "BUS", relax: false, geometry: "any-angle", corners: "arc", path: [{ x: -25, y: 0 }, { x: -10, y: 0 }, { x: 10, y: 20 * TAN30 }, { x: 25, y: 20 * TAN30 }] }],
    board: busBoard({ n: 8, y1: 20 * TAN30, h: 50 }),
  },
]

// G9's start header sits beside the path, turned 90°.
geometryFixtures.find((f) => f.id === "G9")!.board = (phase) => (
  <board width="80mm" height="40mm">
    {phase}
    <PadRow name="J1" n={4} x={-28} y={3.5} rotation={90} />
    <PadRow name="J2" n={4} x={30} y={0} />
    {laneTraces("L", 4, "J1", "J2", (k) => 5 - k)}
    <bus name="BUS" routingPhaseIndex={1} pcbTraceWidth="0.2mm" connections={laneNames("L", 4)} />
  </board>
)

export const errorFixtures: (Fixture & { expect: string })[] = [
  {
    id: "E1",
    title: "Path segment at 30°",
    expect: "UNSUPPORTED_ANGLE",
    bundles: [{ bus: "BUS", path: [{ x: -25, y: 0 }, { x: 0, y: 0 }, { x: 20, y: 20 * Math.tan(Math.PI / 6) }] }],
    board: busBoard({ n: 4 }),
  },
  {
    id: "E2",
    title: "Far header mirrored, so pad order reverses, with lane swaps turned off (swaps: \"off\")",
    expect: "LANE_ORDER_MISMATCH",
    bundles: [{ bus: "BUS", path: straight, swaps: "off" }],
    board: busBoard({ n: 8, map: (k) => 9 - k }),
  },
  {
    id: "E3",
    title: "Wide bundle with two bends too close together",
    expect: "SEGMENT_TOO_SHORT",
    bundles: [{ bus: "BUS", path: [{ x: -25, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 1.5 }, { x: 25, y: 1.5 }] }],
    board: busBoard({ n: 8, y1: 1.5 }),
  },
  {
    id: "E4",
    title: "Pads closer together than the stubs allow",
    expect: "ENTRY_PITCH_TOO_SMALL",
    bundles: [{ bus: "BUS", path: straight, pcbTraceSpacing: "1.2mm" }],
    board: (phase) => (
      <board width="80mm" height="40mm">
        {phase}
        <PadRow name="J1" n={4} pitch={0.4} padLength={1} padWidth={0.25} x={-30} y={0} />
        <PadRow name="J2" n={4} pitch={0.4} padLength={1} padWidth={0.25} x={30} y={0} />
        {laneTraces("L", 4, "J1", "J2")}
        <bus name="BUS" routingPhaseIndex={1} pcbTraceWidth="0.2mm" connections={laneNames("L", 4)} />
      </board>
    ),
  },
  {
    id: "E5",
    title: "Square pads with no clear exit side",
    expect: "AMBIGUOUS_PAD_EXIT",
    bundles: [{ bus: "BUS", path: straight }],
    board: (phase) => (
      <board width="80mm" height="40mm">
        {phase}
        <Pads name="J1" x={-30} y={0} pads={[[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([x, y]) => ({ x: x!, y: y!, w: 1, h: 1 }))} />
        <PadRow name="J2" n={4} x={30} y={0} />
        {laneTraces("L", 4, "J1", "J2")}
        <bus name="BUS" routingPhaseIndex={1} pcbTraceWidth="0.2mm" connections={laneNames("L", 4)} />
      </board>
    ),
  },
  {
    id: "E6",
    title: "Hole on the centerline",
    // Caught by the pre-route fit check, which gives the shift that clears it (2.2 mm).
    expect: "BUNDLE_DOES_NOT_FIT",
    // `around: false`: as drawn. By default the router would take the bus round the hole (see AROUND-*).
    bundles: [{ bus: "BUS", path: straight, around: false }],
    board: busBoard({ n: 4, extra: [<hole key="h" diameter="2mm" pcbX={0} pcbY={0} />] }),
  },
  {
    id: "E7",
    title: "Path ends far from the pads",
    expect: "UNCOUPLED_TOO_LONG",
    bundles: [{ bus: "BUS", path: [{ x: -25, y: 8 }, { x: 25, y: 8 }] }],
    board: busBoard({ n: 4 }),
  },
  {
    id: "E9",
    title: "Bus with maxLengthSkew and one bend",
    expect: "SKEW_EXCEEDED",
    bundles: [{ bus: "BUS", path: [{ x: -25, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 12 }] }],
    board: busBoard({ n: 4, xB: 10, y1: 17, rotB: 90, h: 50, maxLengthSkew: "0.5mm" }),
  },
  {
    id: "E10",
    title: "Config names a bus that isn't in the phase",
    expect: "UNKNOWN_BUNDLE",
    bundles: [{ bus: "NOPE", path: straight }],
    board: busBoard({ n: 4 }),
  },
  {
    id: "E11",
    title: "Arc corner radius tighter than the bundle is wide",
    expect: "SEGMENT_TOO_SHORT",
    bundles: [{ bus: "BUS", around: false, corners: "arc", cornerRadius: "1mm", path: [{ x: -25, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 12 }] }],
    board: busBoard({ n: 4, xB: 10, y1: 17, rotB: 90, h: 50 }),
  },
  {
    id: "E12",
    title: "Far header mirrored on a bus too short to swap its lanes",
    expect: "SWAP_NO_ROOM",
    bundles: [{ bus: "BUS", path: [{ x: -4, y: 0 }, { x: 4, y: 0 }] }],
    board: busBoard({ n: 8, dx: 6, w: 30, map: (k) => 9 - k }),
  },
]

const pairStraight = [{ x: -15, y: 0 }, { x: 15, y: 0 }]

export const pairFixtures: (Fixture & { expect?: string })[] = [
  {
    id: "D1",
    title: "Straight pair",
    bundles: [{ pair: "USB", path: pairStraight }],
    board: pairBoard({ a: { x: -20, y: 0 }, b: { x: 20, y: 0 } }),
  },
  {
    id: "D2",
    title: "One bend, loose limit",
    bundles: [{ pair: "USB", path: [{ x: -15, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 10 }] }],
    board: pairBoard({ a: { x: -20, y: 0 }, b: { x: 5, y: 14, rotation: 90 }, skew: "1mm" }),
  },
  {
    id: "D3",
    title: "One bend, tight limit, long straight after",
    bundles: [{ pair: "USB", path: [{ x: -15, y: 0 }, { x: -5, y: 0 }, { x: -5, y: 12 }] }],
    board: pairBoard({ a: { x: -20, y: 0 }, b: { x: -5, y: 16, rotation: 90 }, skew: "0.1mm" }),
  },
  {
    id: "D4",
    title: "Opposite bends (S-bend)",
    bundles: [{ pair: "USB", relax: false, path: [{ x: -15, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 8 }, { x: 15, y: 8 }] }],
    board: pairBoard({ a: { x: -20, y: 0 }, b: { x: 20, y: 8 } }),
  },
  {
    id: "D7",
    title: "Arc corner, tight limit: bumps on the straight after the arc",
    bundles: [{ pair: "USB", corners: "arc", path: [{ x: -15, y: 0 }, { x: -5, y: 0 }, { x: -5, y: 12 }] }],
    board: pairBoard({ a: { x: -20, y: 0 }, b: { x: -5, y: 16, rotation: 90 }, skew: "0.1mm" }),
  },
  {
    id: "D5",
    title: "No room: tight limit, short straight",
    expect: "SKEW_UNCORRECTABLE",
    bundles: [{ pair: "USB", path: [{ x: -15, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 1.5 }] }],
    board: pairBoard({ a: { x: -20, y: 0 }, b: { x: 10, y: 2.5, rotation: 90 }, skew: "0.1mm" }),
  },
  {
    id: "D6",
    title: 'Swapped ends with swaps: "off"',
    expect: "PAIR_POLARITY_SWAP",
    bundles: [{ pair: "USB", path: pairStraight, swaps: "off" }],
    board: pairBoard({ a: { x: -20, y: 0 }, b: { x: 20, y: 0 }, swap: true }),
  },
  // The designer's own GND vias beside the pair where SWAP-PAIR crosses over: the router adds none, and its
  // crossover moves along the pair to keep clear of them.
  {
    id: "SWAP-PAIR-GND",
    title: "Pair polarity with hand-placed GND vias where the crossover would go: it moves clear of them",
    bundles: [{ pair: "USB", path: pairStraight }],
    board: pairBoard({
      a: { x: -20, y: 0 },
      b: { x: 20, y: 0 },
      swap: true,
      extra: [
        <net key="gnd" name="GND" />,
        ...[0.75, -0.75].map((y) => <via key={y} pcbX={14} pcbY={y} fromLayer="top" toLayer="bottom" holeDiameter="0.3mm" outerDiameter="0.6mm" connectsTo="net.GND" />),
      ],
    }),
  },
]

export const integrationFixtures: Fixture[] = [
  {
    id: "I1",
    title: "Later routing: unphased traces crossing the bundle area",
    bundles: [{ bus: "BUS", path: straight }],
    board: busBoard({
      n: 4,
      h: 50,
      extra: [
        <resistor key="r1" name="R1" resistance="1k" footprint="0603" pcbX={0} pcbY={12} />,
        <resistor key="r2" name="R2" resistance="1k" footprint="0603" pcbX={0} pcbY={-12} />,
        <trace key="t1" from=".R1 > .pin1" to=".R2 > .pin1" />,
        <trace key="t2" from=".R1 > .pin2" to=".R2 > .pin2" />,
      ],
    }),
  },
  {
    id: "I2",
    title: "Two guided bundles in one phase",
    bundles: [
      { bus: "A", path: [{ x: -25, y: 5 }, { x: 25, y: 5 }] },
      { bus: "B", path: [{ x: -25, y: -2 }, { x: 25, y: -2 }] },
    ],
    board: (phase) => (
      <board width="80mm" height="40mm">
        {phase}
        <PadRow name="J1" n={4} x={-30} y={5} />
        <PadRow name="J2" n={4} x={30} y={5} />
        <PadRow name="J3" n={4} x={-30} y={-2} />
        <PadRow name="J4" n={4} x={30} y={-2} />
        {laneTraces("A", 4, "J1", "J2")}
        {laneTraces("B", 4, "J3", "J4")}
        <bus name="A" routingPhaseIndex={1} pcbTraceWidth="0.2mm" connections={laneNames("A", 4)} />
        <bus name="B" routingPhaseIndex={1} pcbTraceWidth="0.2mm" connections={laneNames("B", 4)} />
      </board>
    ),
  },
]

/**
 * A board with its own design rules and a chamfered outline, its bus and pair declared with
 * <GuidedBus>/<GuidedPair>: the router reads every rule from tscircuit (tests/drift.test.tsx checks
 * each against the DRC).
 */
export const RULES_BOARD = {
  minTraceToPadEdgeClearance: "0.15mm",
  minTraceToHoleEdgeClearance: "0.3mm",
  minBoardEdgeClearance: "0.5mm",
  minViaPadDiameter: "0.45mm",
  minViaHoleDiameter: "0.25mm",
  minViaEdgeToPadEdgeClearance: "0.2mm",
  minPadEdgeToPadEdgeClearance: "0.12mm",
} as const
const octagon = (w: number, h: number, c: number) => [
  { x: -w / 2 + c, y: -h / 2 }, { x: w / 2 - c, y: -h / 2 }, { x: w / 2, y: -h / 2 + c }, { x: w / 2, y: h / 2 - c },
  { x: w / 2 - c, y: h / 2 }, { x: -w / 2 + c, y: h / 2 }, { x: -w / 2, y: h / 2 - c }, { x: -w / 2, y: -h / 2 + c },
]
export const rulesBoard =
  (o: { spacing?: string; edge?: string; maxLength?: string; impedance?: boolean } = {}) =>
  (lanesPhase: ReactElement, phase: GuidedLanesAlgorithm = unusedPhase()) => (
    <board width="70mm" height="36mm" outline={octagon(70, 36, 8)} {...RULES_BOARD} minBoardEdgeClearance={o.edge ?? RULES_BOARD.minBoardEdgeClearance}>
      {lanesPhase}
      <PadRow name="J1" n={4} x={-25} y={5} />
      <PadRow name="J2" n={4} x={25} y={5} />
      {laneTraces("D", 4, "J1", "J2")}
      <GuidedBus phase={phase} name="DATA" routingPhaseIndex={1} pcbTraceWidth="0.2mm" pcbTraceSpacing={o.spacing ?? "0.6mm"}
        pcbSpacingToOtherSignals="1mm" targetImpedance={o.impedance ? "50ohm" : undefined} maxLength={o.maxLength} connections={laneNames("D", 4)} />
      <PadRow name="U1" n={2} pitch={0.65} padLength={1.2} padWidth={0.35} x={-25} y={-8} />
      <PadRow name="U2" n={2} pitch={0.65} padLength={1.2} padWidth={0.35} x={25} y={-8} />
      <trace name="DP" from=".U1 > .pin1" to=".U2 > .pin1" routingPhaseIndex={1} />
      <trace name="DM" from=".U1 > .pin2" to=".U2 > .pin2" routingPhaseIndex={1} />
      <GuidedPair phase={phase} name="USB" positiveConnection="DP" negativeConnection="DM" pcbTraceGap="0.15mm"
        maxLengthSkew="0.5mm" maxUncoupledLength="4mm" targetDifferentialImpedance={o.impedance ? "90ohm" : undefined} />
    </board>
  )
const rulesBundles = (bus: Partial<BundleConfig> = {}): BundleConfig[] => [
  { bus: "DATA", path: [{ x: -20, y: 5 }, { x: 20, y: 5 }], ...bus },
  { pair: "USB", path: [{ x: -20, y: -8 }, { x: 20, y: -8 }] },
]
integrationFixtures.push({ id: "R1", title: "Board rules, a chamfered outline, <GuidedBus> and <GuidedPair>", bundles: rulesBundles(), board: rulesBoard() })
errorFixtures.push(
  {
    id: "R2",
    title: "Config pitch that differs from the <GuidedBus> pcbTraceSpacing",
    expect: "CONFIG_CONFLICT",
    bundles: rulesBundles({ pcbTraceSpacing: "0.8mm" }),
    // All or nothing: one bus failing fails the phase (without strict, the other buses route and this one is left out).
    options: { strict: true },
    board: rulesBoard(),
  },
  {
    id: "R3",
    title: "Bus inside the board's edge clearance",
    expect: "BUNDLE_DOES_NOT_FIT",
    // The bus detours up to y = 15.5: its outer lane runs 1.5 mm from the top edge (y = 18), under the board's 2 mm edge clearance.
    bundles: rulesBundles({ path: [{ x: -20, y: 5 }, { x: -10, y: 5 }, { x: -10, y: 15.5 }, { x: 10, y: 15.5 }, { x: 10, y: 5 }, { x: 20, y: 5 }] }),
    // All or nothing: one bus failing fails the phase (without strict, the other buses route and this one is left out).
    options: { strict: true },
    board: rulesBoard({ edge: "2mm" }),
  },
  {
    id: "FIT1",
    title: "8-line bus between two mounting holes too close for it",
    expect: "BUNDLE_DOES_NOT_FIT",
    // 3 mm holes 3.8 mm apart, edge to edge: with their 0.2 mm clearance the lane centres have 3.2 mm, so 6
    // lanes fit at the 0.6 mm pitch, or all 8 at 0.457 mm. Caught before routing, with that hint (`around: false`:
    // as drawn; by default the router would take the bus round the holes).
    bundles: [{ bus: "BUS", path: straight, around: false }],
    board: busBoard({
      n: 8,
      extra: [<hole key="h1" diameter="3mm" pcbX={0} pcbY={3.4} />, <hole key="h2" diameter="3mm" pcbX={0} pcbY={-3.4} />],
    }),
  },
  {
    id: "R4",
    title: "Bus lanes longer than the bus's maxLength",
    expect: "LENGTH_OUT_OF_BOUNDS",
    // The lanes run about 50 mm pad to pad.
    bundles: rulesBundles(),
    options: { strict: true },
    board: rulesBoard({ maxLength: "45mm" }),
  },
  {
    id: "R5",
    title: "Impedance targets on a board with no stackup",
    expect: "NO_STACKUP_FOR_IMPEDANCE",
    // No fabricatorPreset and no config stackup: the router can't size the traces for 50 Ω.
    bundles: rulesBundles(),
    board: rulesBoard({ impedance: true }),
  },
)

/**
 * T1, stub tuning: four test points tap a trunk into a 4-pin header. Each line's own stub (pad to trunk)
 * differs, so the lanes as routed differ by 1.32 mm, over the bus's 0.5 mm maxLengthSkew. The short lanes
 * gain a meander in their stubs (within maxUncoupled) and the bus lands at 0.25 mm skew. With `tune: false`
 * the same board fails with SKEW_EXCEEDED.
 */
const T1_TAPS = [{ x: -16, y: 5 }, { x: -14, y: -6 }, { x: -11, y: 9 }, { x: -9, y: -11 }]
/** Header pin for each test point, in the order the trunk delivers the lines. */
const T1_PINS = [2, 3, 1, 4]
export const tuneBoard = (o: { maxLengthSkew?: string } = {}) => (phase: ReactElement) => (
  <board width="70mm" height="40mm">
    {phase}
    {T1_TAPS.map((t, i) => (
      <chip key={i} name={`TP${i + 1}`} pcbX={t.x} pcbY={t.y} footprint={<footprint><smtpad shape="rect" width="1mm" height="1mm" pcbX={0} pcbY={0} portHints={["pin1"]} /></footprint>} />
    ))}
    <Pads name="J1" x={26} y={0} pads={[0, 1, 2, 3].map((k) => ({ x: 0, y: (1.5 - k) * 1.27, w: 1.5, h: 0.6 }))} />
    {T1_TAPS.map((_, i) => <trace key={i} name={`T${i + 1}`} from={`.TP${i + 1} > .pin1`} to={`.J1 > .pin${T1_PINS[i]}`} routingPhaseIndex={1} />)}
    <bus name="BUS" routingPhaseIndex={1} pcbTraceWidth="0.2mm" maxLengthSkew={o.maxLengthSkew ?? "0.5mm"} connections={laneNames("T", 4)} />
  </board>
)
export const tuneBundles = (extra: Partial<BundleConfig> = {}): BundleConfig[] => [
  { bus: "BUS", entry: "taps", path: [{ x: -22, y: 0 }, { x: 20, y: 0 }], maxUncoupled: "14mm", ...extra },
]
integrationFixtures.push({ id: "T1", title: "Stub tuning: a tapped bus brought within its maxLengthSkew", bundles: tuneBundles(), board: tuneBoard() })

// Lane swaps (swaps: "auto", the default): the far header is wired in another order, so lanes cross under on the
// other layer in a swap block (src/swap.ts). SWAP-FAR exchanges the two edge lanes; SWAP-LATE does the same with
// the block placed nearest the far end (swaps: { place: "late" }).
const swapFar = (k: number) => (k === 1 ? 8 : k === 8 ? 1 : k)
integrationFixtures.push(
  { id: "SWAP-REV", title: "Lane swaps: far header mirrored, all 8 lanes reversed in swap blocks", bundles: [{ bus: "BUS", path: straight }], board: busBoard({ n: 8, map: (k) => 9 - k }) },
  { id: "SWAP-FAR", title: "Lane swaps: the two edge lanes exchanged (lanes 1 and 8)", bundles: [{ bus: "BUS", path: straight }], board: busBoard({ n: 8, map: swapFar }) },
  { id: "SWAP-LATE", title: 'Lane swaps placed near the far end (swaps: { place: "late" })', bundles: [{ bus: "BUS", path: straight, swaps: { place: "late" } }], board: busBoard({ n: 8, map: swapFar }) },
  // A pair whose P and N land on the far part's pins the other way round (D6's board): one crossover near the far
  // end, two vias, and bumps right beside it give back the vias' length.
  {
    id: "SWAP-PAIR",
    title: "Pair polarity: P and N reversed at the far part, crossed over once near it",
    bundles: [{ pair: "USB", path: pairStraight }],
    board: pairBoard({ a: { x: -20, y: 0 }, b: { x: 20, y: 0 }, swap: true }),
  },
  // A reversed bus with two bends and a 1 mm maxLengthSkew. The lanes cross under 0 to 2 times (each crossing is
  // two vias, which tscircuit's DRC counts as 1.6 mm each), so the router tunes them in a zone on the long straight.
  {
    id: "SWAP-BEND",
    title: "Lane swaps with bends and a 1 mm skew limit: the swap vias' length is tuned out in a zone",
    bundles: [{ bus: "BUS", path: [{ x: -26, y: -6 }, { x: -6, y: -6 }, { x: -6, y: 6 }, { x: 26, y: 6 }] }],
    board: busBoard({ n: 8, y0: -6, y1: 6, map: (k) => 9 - k, maxLengthSkew: "1mm" }),
  },
)
integrationFixtures.push(matrixFixture, matrixTopRightFixture, matrixGapFixture, directFixture, directTreeFixture, directTreeSwapFixture, directAutoFixture, directAutoSuggestedFixture, directSketchFixture, matrixSketchFixture, matrixAutoFixture, staggerAutoFixture, stagger45Fixture, staggerSquareFixture)

integrationFixtures.push(...fanoutFixtures)

integrationFixtures.push(splitFixture, splitDetourFixture, splitSwapFixture, splitRiffleFixture)
errorFixtures.push(splitOneLayerFixture)
errorFixtures.push(autoPathOff)

integrationFixtures.push(crossFixture)
integrationFixtures.push(...impedanceFixtures)
errorFixtures.push(...impedanceErrorFixtures)

integrationFixtures.push(...tuningFixtures)
errorFixtures.push(tzNoZoneFixture)

/** Realistic boards that combine features (the site's Showcase group). */
export const showcaseFixtures: Fixture[] = [showcaseFixture]

export const allFixtures = [...geometryFixtures, ...errorFixtures, ...pairFixtures, ...integrationFixtures, ...layerFixtures, ...layerTreeFixtures, ...delayFixtures, ...negotiateFixtures, ...singleFixtures, ...guardFixtures, ...relaxFixtures, ...showcaseFixtures, ...phase4Fixtures, ...dualRowFixtures, ...taperFixtures, ...teeFixtures, ...farViasFixtures, ...autoPathFixtures, ...bigPadFixtures, ...cornerFixtures, ...tiltFixtures, ...headerFixtures]

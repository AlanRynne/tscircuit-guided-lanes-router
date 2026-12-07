import { GuidedBus, GuidedPair, type GuidedLanesAlgorithm } from "../src"
import { laneNames, laneTraces, PadRow, unusedPhase, type Fixture } from "./lib"

/**
 * Phase 4 O: impedance from the stackup. Both boards are JLCPCB's 4-layer 1.6 mm build
 * (`fabricatorPreset="jlcpcb_standard"`), whose stackup tscircuit writes into the Circuit JSON; the router reads
 * it through `circuit` (these fixtures set `withCircuit`), so no width is written anywhere: each comes from the
 * target and the layer's dielectric (src/impedance.ts).
 *
 * IMP1: a 50 Ω bus that runs on top, drops to inner1 through a via row and comes back up to top. Top is
 * microstrip over 0.0994 mm of prepreg and inner1 an off-centre stripline, so the lanes are narrower on inner1.
 * The pitch stays exact centre to centre through both rows.
 *
 * IMP2: a 90 Ω pair on top (USB 2.0). With no pcbTraceGap the gap is solved with the width (gap = width).
 */

const JLC4 = { layers: 4, fabricatorPreset: "jlcpcb_standard" } as const

/** The guide: top, then inner1 at x = −8, back to top at x = 8. */
const throughInner1 = [{ x: -25, y: 0 }, { x: -8, y: 0, layer: "inner1" }, { x: 8, y: 0, layer: "top" }, { x: 25, y: 0 }]

export const impedanceBusBoard =
  (o: { width?: string; target?: string } = {}) =>
  (lanesPhase: React.ReactElement, phase: GuidedLanesAlgorithm = unusedPhase()) => (
    <board width="80mm" height="30mm" {...JLC4}>
      {lanesPhase}
      <PadRow name="J1" n={4} x={-30} y={0} />
      <PadRow name="J2" n={4} x={30} y={0} rotation={180} />
      {laneTraces("D", 4, "J1", "J2", (k) => 5 - k)}
      <GuidedBus phase={phase} name="DATA" routingPhaseIndex={1} targetImpedance={o.target ?? "50ohm"} pcbTraceSpacing="0.8mm"
        pcbTraceWidth={o.width} connections={laneNames("D", 4)} />
    </board>
  )

export const impedancePairBoard =
  (o: { padPitch?: number } = {}) =>
  (lanesPhase: React.ReactElement, phase: GuidedLanesAlgorithm = unusedPhase()) => (
  <board width="60mm" height="30mm" {...JLC4}>
    {lanesPhase}
    <PadRow name="U1" n={2} pitch={o.padPitch ?? 0.8} padLength={1.2} padWidth={0.35} x={-22} y={0} />
    <PadRow name="U2" n={2} pitch={o.padPitch ?? 0.8} padLength={1.2} padWidth={0.35} x={22} y={0} />
    <trace name="DP" from=".U1 > .pin1" to=".U2 > .pin1" routingPhaseIndex={1} />
    <trace name="DM" from=".U1 > .pin2" to=".U2 > .pin2" routingPhaseIndex={1} />
    <GuidedPair phase={phase} name="USB" positiveConnection="DP" negativeConnection="DM" maxLengthSkew="0.1mm" maxUncoupledLength="4mm"
      targetDifferentialImpedance="90ohm" />
  </board>
)

export const impedanceFixtures: (Fixture & { expect?: string })[] = [
  {
    id: "IMP1",
    title: "50 Ω bus on a JLCPCB 4-layer board: top → inner1 → top, width set per layer from the stackup",
    bundles: [{ bus: "DATA", path: throughInner1 }],
    withCircuit: true,
    board: impedanceBusBoard(),
  },
  {
    id: "IMP2",
    title: "90 Ω pair on top of a JLCPCB 4-layer board: width and gap from the stackup",
    bundles: [{ pair: "USB", path: [{ x: -18, y: 0 }, { x: 18, y: 0 }] }],
    withCircuit: true,
    board: impedancePairBoard(),
  },
]

export const impedanceErrorFixtures: (Fixture & { expect: string })[] = [
  {
    id: "IMP3",
    title: "A <bus> pcbTraceWidth far from what 50 Ω needs on this stackup",
    expect: "CONFIG_CONFLICT",
    bundles: [{ bus: "DATA", path: throughInner1 }],
    withCircuit: true,
    board: impedanceBusBoard({ width: "0.5mm" }),
  },
]

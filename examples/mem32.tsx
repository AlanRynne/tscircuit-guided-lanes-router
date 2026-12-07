import type { ReactElement } from "react"
import { GuidedBus, GuidedPair, type BundleConfig, type GuidedLanesAlgorithm } from "../src"
import type { Pt } from "../src/geometry"
import { PadRow, laneNames, type Fixture } from "./lib"

/**
 * MEM32, a Phase 4 gate board: a 32-bit parallel memory-style data bus (DQ1…DQ32) and its strobe pair
 * (DQS_P/DQS_N) from a controller (U1) to a memory device (U2), on a 4-layer JLCPCB board.
 *
 * - One match group of 34 lines: the bus's `maxLengthSkew` of 0.1 mm also covers the strobe pair through
 *   `lengthMatchTo`, as tscircuit's DRC checks it. The pair keeps its own 0.1 mm skew.
 * - One guide per bundle, both with the same shape: out of U1 on top, down to inner1 through a via row, a
 *   45° jog up (a left turn then a right turn, so the bend skew cancels across the bus), and back up to top
 *   through a second via row before U2. The pair runs beside the bus on the jog's outside, a parallel guide.
 * - The board's stackup is tscircuit's (`fabricatorPreset`), so the via barrels and, once Phase 4 R lands, the
 *   delay per layer come from it.
 *
 * A benchmark board (BENCH_BOARDS) and on the site since Phase 4 U; `bun run bench --gate 4` measures it.
 */
export const MEM32_LINES = 32
/** Pad pitch (mm). U1's row: pins 1–2 are the strobe pair, pin 3 is unused, pins 4–35 are DQ1…DQ32. */
const PAD_PITCH = 0.5
const PINS = MEM32_LINES + 3
/** Pin k's offset along the part's row, pin 1 at the bottom (as PadRow lays them out). */
const pinY = (k: number) => (k - (PINS + 1) / 2) * PAD_PITCH
/** The bus's centre and the pair's centre, relative to the part's centre. */
const BUS_C = (pinY(4) + pinY(PINS)) / 2
const PAIR_C = (pinY(1) + pinY(2)) / 2
/** Centre-to-centre distance from the bus's guide to the pair's guide (mm). */
const PAIR_OFFSET = BUS_C - PAIR_C
/** How far the guide jogs up between the via rows (mm), at 45°. */
const JOG = 8
const U1 = { x: -42, y: 0 }
const U2 = { x: 42, y: JOG }
/**
 * U2's strobe pins sit this much further out than its data pins (mm), as on a real memory part whose strobe
 * balls aren't in line with the data: the pair comes out longer than the bus, so the match group needs tuning
 * (Phase 4 N) on top of the balanced jog.
 */
export const MEM32_STROBE_OFFSET = 1.5
/** Where the guides go down to inner1 and back up to top (x, mm). The last straight (17 to 36) holds the tuning zone. */
const DOWN_AT = -24
const UP_AT = 17

/** The guide: top → inner1 → a 45° jog → top. `y0` is its height at U1. */
const memGuide = (y0: number, jogStart: number, jogEnd: number): (Pt & { layer?: string })[] => [
  { x: -36, y: y0 },
  { x: DOWN_AT, y: y0, layer: "inner1" },
  { x: jogStart, y: y0 },
  { x: jogEnd, y: y0 + JOG },
  { x: UP_AT, y: y0 + JOG, layer: "top" },
  { x: 36, y: y0 + JOG },
]
/**
 * The pair's guide is the bus's offset sideways by PAIR_OFFSET, on the jog's outside: at a 45° corner a
 * parallel offset by d moves the vertex d·tan(22.5°) along the run.
 */
const MITER = PAIR_OFFSET * Math.tan(Math.PI / 8)
export const mem32BusPath = memGuide(U1.y + BUS_C, -6, -6 + JOG)
export const mem32PairPath = memGuide(U1.y + PAIR_C, -6 + MITER, -6 + JOG + MITER)

export const mem32Bundles: BundleConfig[] = [
  // The strobe pair first: the bus's lengthMatchTo counts the pair's lengths once they are routed.
  { pair: "DQS", path: mem32PairPath },
  // The 1.5 mm the strobe pins sit further out is the same for every data line: the tuning zone on the last
  // straight (Phase 4 N) takes it as a block shift of the whole bus, so the 34-line group lands within 0.1 mm.
  { bus: "DQ", path: mem32BusPath, maxUncoupled: "6mm", tune: { at: "auto" } },
]

const dq = laneNames("DQ", MEM32_LINES)

/** The board; `strobeOffset` moves U2's strobe pins out (default MEM32_STROBE_OFFSET; 0 lines them up with the data pins). */
export const mem32BoardWith = (o: { strobeOffset?: number } = {}) => (phase: ReactElement, lanes?: GuidedLanesAlgorithm) => (
  <board width="100mm" height="50mm" layers={4} fabricatorPreset="jlcpcb_standard">
    {phase}
    <PadRow name="U1" n={PINS} pitch={PAD_PITCH} padLength={1.2} padWidth={0.3} x={U1.x} y={U1.y} />
    {/* U2: its data pins (DQ1…DQ32 on pins 1–32), and its strobe pins further out. */}
    <PadRow name="U2" n={MEM32_LINES} pitch={PAD_PITCH} padLength={1.2} padWidth={0.3} x={U2.x} y={U2.y + BUS_C} />
    <PadRow name="U2S" n={2} pitch={PAD_PITCH} padLength={1.2} padWidth={0.3} x={U2.x + (o.strobeOffset ?? MEM32_STROBE_OFFSET)} y={U2.y + PAIR_C} />
    <trace name="DQS_P" from=".U1 > .pin1" to=".U2S > .pin1" routingPhaseIndex={1} />
    <trace name="DQS_N" from=".U1 > .pin2" to=".U2S > .pin2" routingPhaseIndex={1} />
    {dq.map((n, i) => (
      <trace key={n} name={n} from={`.U1 > .pin${i + 4}`} to={`.U2 > .pin${i + 1}`} routingPhaseIndex={1} />
    ))}
    {lanes ? (
      <GuidedPair phase={lanes} name="DQS" positiveConnection="DQS_P" negativeConnection="DQS_N" pcbTraceGap="0.35mm" maxLengthSkew="0.1mm" maxUncoupledLength="6mm" />
    ) : (
      <differentialpair name="DQS" positiveConnection="DQS_P" negativeConnection="DQS_N" pcbTraceGap="0.35mm" maxLengthSkew="0.1mm" maxUncoupledLength="6mm" />
    )}
    {lanes ? (
      <GuidedBus phase={lanes} name="DQ" routingPhaseIndex={1} pcbTraceWidth="0.15mm" pcbTraceSpacing="0.5mm" maxLengthSkew="0.1mm" lengthMatchTo={["DQS_P", "DQS_N"]} connections={dq} />
    ) : (
      <bus name="DQ" routingPhaseIndex={1} pcbTraceWidth="0.15mm" pcbTraceSpacing="0.5mm" maxLengthSkew="0.1mm" lengthMatchTo={["DQS_P", "DQS_N"]} connections={dq} />
    )}
  </board>
)
export const mem32Board = mem32BoardWith()

export const mem32Fixture: Fixture = {
  id: "MEM32",
  title: "Memory bus: 32 data lines and a strobe pair in one 0.1 mm match group, top → inner1 → top on a 4-layer board",
  bundles: mem32Bundles,
  board: mem32Board,
  // tscircuit's stackup (fabricatorPreset) and pair names come from the circuit.
  withCircuit: true,
}

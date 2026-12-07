import { errorFixtures, geometryFixtures, integrationFixtures, pairFixtures } from "../../examples/fixtures"
import { layerFixtures } from "../../examples/layers"
import { guardFixtures } from "../../examples/guard"
import { singleFixtures } from "../../examples/single"
import { delayFixtures } from "../../examples/delay"
import { phase4Fixtures } from "../../examples/phase4"

/** One board the site renders three ways (reference tree, guided-lanes, tscircuit default). */
export interface Entry {
  /** Unique, used in file names and anchors. */
  key: string
  kind: "fixture" | "mixer"
  /** Fixture id or mixer problem id. */
  id: string
  title: string
  group: string
  /** Env for the worker, set before the board modules load (mixer settings). */
  env: Record<string, string>
  /** Error code the fixture is built to raise. */
  expect?: string
  /** Mixer only: plan with free pins first and wire the breakout row in that order. */
  planFirst?: boolean
  /** Time allowed for the default router before the build records "timed out". */
  defaultTimeoutMs: number
  note?: string
}

const FIXTURE_TIMEOUT = 150_000
const MIXER_TIMEOUT = 200_000

const fixtureEntries = (group: string, list: { id: string; title: string; expect?: string }[]): Entry[] =>
  list.map((f) => ({
    key: f.id,
    kind: "fixture",
    id: f.id,
    title: f.title,
    group,
    env: {},
    expect: (f as any).expect,
    defaultTimeoutMs: FIXTURE_TIMEOUT,
  }))

export const mixerEntries: Entry[] = [
  {
    key: "p1",
    kind: "mixer",
    id: "p1",
    title: "One channel strip, 6 lines to a breakout row",
    group: "Mixer boards",
    env: { PLANNER: "guides", MAXU: "14mm" },
    planFirst: true,
    defaultTimeoutMs: MIXER_TIMEOUT,
    note: "One guide up the strip's left side to the breakout row. PLANNER=guides, MAXU=14mm.",
  },
  {
    key: "p5",
    kind: "mixer",
    id: "p5",
    title: "Two channel strips, 12 lines",
    group: "Mixer boards",
    env: { PLANNER: "guides", MAXU: "20mm" },
    planFirst: true,
    defaultTimeoutMs: MIXER_TIMEOUT,
    note: "One guide up the middle between the strips. PLANNER=guides, MAXU=20mm.",
  },
  {
    key: "p6",
    kind: "mixer",
    id: "p6",
    title: "Four channel strips, 24 lines",
    group: "Mixer boards",
    env: { PLANNER: "guides", MAXU: "20mm", RUNY: "30", BOY: "35" },
    planFirst: true,
    defaultTimeoutMs: MIXER_TIMEOUT,
    note: "A short trunk up to the row, a run each way over the encoders, the two pair gaps feeding the runs. PLANNER=guides, MAXU=20mm, RUNY=30, BOY=35.",
  },
  {
    key: "p7",
    kind: "mixer",
    id: "p7",
    title: "Four strips plus the key column, 32 lines to one breakout row",
    group: "Mixer boards",
    env: { PLANNER: "guides" },
    planFirst: true,
    defaultTimeoutMs: MIXER_TIMEOUT,
    note: "Default guide layout: a run from each side over the encoders, the pair gaps and the key column feeding the runs. Defaults (MAXU 14mm).",
  },
  {
    key: "p7-two-gaps",
    kind: "mixer",
    id: "p7",
    title: "Second guide layout: strips feed only the two pair gaps",
    group: "Mixer boards",
    env: { PLANNER: "guides", TWOGAPS: "1", MAXU: "20mm", RUNY: "32", BOY: "37" },
    planFirst: true,
    defaultTimeoutMs: MIXER_TIMEOUT,
    note: "TWOGAPS=1 MAXU=20mm RUNY=32 BOY=37: the strips only feed the gaps between 1-2 and 3-4.",
  },
]

const isSplit = (f: { id: string }) => f.id.startsWith("SPLIT")
const isCross = (f: { id: string }) => f.id.startsWith("CROSS")
const isZone = (f: { id: string }) => f.id.startsWith("TZ")
const isImp = (f: { id: string }) => f.id.startsWith("IMP")

export const fixtureGroups: { name: string; blurb: string; entries: Entry[] }[] = [
  {
    name: "Getting started",
    blurb: "The smallest working setup (a four-line bus between two headers), and a keypad whose header pin order comes from suggestPinOrder.",
    entries: fixtureEntries("Getting started", [
      { id: "MINIMAL", title: "Minimal: a 4-line bus between two headers (examples/minimal.tsx)" },
      { id: "KEYPAD-PLAIN", title: "Keypad, header wired SW1…SW8 in plain order: refused, with the wiring to use", expect: "LANE_ORDER_MISMATCH" },
      { id: "KEYPAD", title: "Keypad, header wired as suggestPinOrder says (examples/keypad.tsx)" },
    ]),
  },
  { name: "Geometry (G)", blurb: "Straight and bent buses: lane counts, 45° and 90° bends, S-bends, U-turns, path cleanup, two-row headers.", entries: fixtureEntries("Geometry (G)", geometryFixtures) },
  { name: "Differential pairs (D)", blurb: "Pairs with a skew limit: straight, bends, bumps on the shorter trace, and the cases that cannot be fixed.", entries: fixtureEntries("Differential pairs (D)", pairFixtures) },
  { name: "Integration, key matrices and trees (I, MATRIX, DIRECT, F)", blurb: "Later routing around a bundle, two bundles in one phase, the 4 × 4 key matrices wired with taps, vias, hand-drawn trees and tree: \"auto\", buses starting from the exits of a tscircuit <fanout> region (on either layer: an exit on the other layer takes a via), and nets outside every bundle handed to the default router (unguided: \"pass\").", entries: fixtureEntries("Integration, key matrices and trees (I, MATRIX, DIRECT, F)", [...integrationFixtures.filter((f) => !isSplit(f) && !isCross(f) && !isImp(f) && !isZone(f)), { id: "HANDOFF", title: "Hand-off: a 3-line bus, and EN and PWR in no bundle handed to the default router (examples/handoff.tsx)" }]) },
  { name: "Layers (L)", blurb: "Buses and pairs that change layer part way along the guide: every lane drops through its own via, in one row, or staggered rows that fan out and back in at exact pitch when the pitch is tighter than a via.", entries: fixtureEntries("Layers (L)", layerFixtures) },
  { name: "Delay (DL)", blurb: "Matching by propagation delay instead of planar length: a lane on an inner layer (stripline) is slower than one on top (microstrip), so lanes that take their bends on different layers are tuned until their delays agree.", entries: fixtureEntries("Delay (DL)", delayFixtures) },
  { name: "Layers: crossing buses (CROSS)", blurb: "The Phase 3 gate board: two 16-line buses that must cross on a 2-layer board. Bus V's guide drops to the bottom layer before bus H and comes back up after it: one via row per layer change, pitch exact on both layers.", entries: fixtureEntries("Layers: crossing buses (CROSS)", integrationFixtures.filter(isCross)) },
  { name: "Layers: split buses (SPLIT)", blurb: "A 16-line bus too wide for its gap on one layer, split across top and bottom along one guide (layers): half the lanes drop through a via row near each connector, and both halves run the gap one above the other at the bus pitch.", entries: fixtureEntries("Layers: split buses (SPLIT)", [...integrationFixtures, ...errorFixtures].filter(isSplit).sort((a, b) => a.id.localeCompare(b.id))) },
  { name: "Guard lanes (GUARD)", blurb: "GND guard lanes inside a bus at its pitch, routed pad to pad on the connectors' GND pins, with stitching vias into an unbroken GND pour on the bottom; and a bus over a notch in that plane, which the reference-plane check reports.", entries: fixtureEntries("Guard lanes (GUARD)", guardFixtures) },
  { name: "Single nets and power nets (S, PWR)", blurb: "A bundle of one line along a guide: a clock bent round a part and relaxed, a reset tapped onto a trunk by the search planner, and a ground net joined pad to pad at its own 0.4 mm trace width (tree.mergeNets).", entries: fixtureEntries("Single nets and power nets (S, PWR)", singleFixtures) },
  { name: "Impedance (IMP)", blurb: "Width from the stackup: a 50 Ω bus and a 90 Ω pair on JLCPCB's 4-layer board (fabricatorPreset), with no width written anywhere. The bus runs top → inner1 → top and its lanes narrow on inner1 (stripline) and widen again on top (microstrip), pitch exact throughout. A <bus> width that misses the target is refused.", entries: fixtureEntries("Impedance (IMP)", [...integrationFixtures, ...errorFixtures].filter(isImp).sort((a, b) => a.id.localeCompare(b.id))) },
  { name: "Length tuning: zones (TZ)", blurb: "Skew no stub can absorb, taken by a tuning zone on a straight of the guide: the bus fans out to a wider pitch, the short lanes meander, and the bus closes back to its exact pitch. Each board shows its match groups pass or fail.", entries: fixtureEntries("Length tuning: zones (TZ)", [...integrationFixtures, ...errorFixtures].filter(isZone).sort((a, b) => a.id.localeCompare(b.id))) },
  { name: "Phase 4 gate boards (MEM32, USB-ETH-4L)", blurb: "The boards gate 4 is measured on. MEM32: a 32-bit memory-style bus and its strobe pair on a 4-layer board, one guide each running top → inner1 → top, all 34 lines in one 0.1 mm match group (the strobe pins sit 1.5 mm out, so the bus's tuning zone takes the skew). USB-ETH-4L: a 90 Ω USB pair and two 100 Ω Ethernet pairs whose width and gap come from the stackup, each pair length-matched.", entries: fixtureEntries("Phase 4 gate boards (MEM32, USB-ETH-4L)", phase4Fixtures) },
  { name: "Errors (E)", blurb: "Boards built to fail. Each one raises the named error code; the message is shown as the router reports it.", entries: fixtureEntries("Errors (E)", errorFixtures.filter((f) => !isSplit(f) && !isImp(f) && !isZone(f))) },
]

export const allEntries: Entry[] = [...fixtureGroups.flatMap((g) => g.entries), ...mixerEntries]

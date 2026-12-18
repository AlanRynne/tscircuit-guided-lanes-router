import { errorFixtures, geometryFixtures, integrationFixtures, pairFixtures, showcaseFixtures } from "../../examples/fixtures"
import { dualRowFixtures } from "../../examples/dualrow"
import { headerFixtures } from "../../examples/header-rows"
import { layerFixtures } from "../../examples/layers"
import { layerTreeFixtures } from "../../examples/layers-anywhere"
import { guardFixtures } from "../../examples/guard"
import { singleFixtures } from "../../examples/single"
import { delayFixtures } from "../../examples/delay"
import { phase4Fixtures } from "../../examples/phase4"
import { negotiateFixtures } from "../../examples/negotiate"
import { relaxFixtures } from "../../examples/relax"
import { taperFixtures } from "../../examples/taper"
import { teeFixtures } from "../../examples/tee"
import { farViasFixtures } from "../../examples/far-vias"
import { bigPadFixtures } from "../../examples/big-pad-taps"
import { autoPathFixtures, autoPathOff } from "../../examples/auto-path"
import { cornerFixtures } from "../../examples/corner"
import { tiltFixtures } from "../../examples/tilted-row"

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
  /**
   * Render it with tscircuit's default router too. Off for boards the gallery doesn't show and that neither the
   * features page nor the benchmark compares: they are still routed by guided-lanes (gate 1 checks every fixture)
   * and listed in the gallery's "All test fixtures" table. Set by `withDefault` below.
   */
  withDefault?: boolean
}

// tscircuit's default router: the slowest board that finishes takes about 60 s on a 4-core machine (p6, MIXED-4L),
// so 90 s keeps every finishing board on a slower CI runner. Boards it never finishes (MEM32, TZ1, p7) stop sooner.
const FIXTURE_TIMEOUT = 90_000
const MIXER_TIMEOUT = 90_000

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
const isSwap = (f: { id: string }) => f.id.startsWith("SWAP") || f.id.endsWith("-SWAP")

/**
 * Every fixture, in its family (G, D, MATRIX…). The gallery's "All test fixtures" table lists them all; tests read
 * examples/fixtures.tsx, not this list, so a board that leaves the gallery keeps its tests.
 */
export const catalogGroups: { name: string; blurb: string; entries: Entry[] }[] = [
  {
    name: "Getting started",
    blurb: "The smallest working setup (a four-line bus between two headers), and a keypad whose header pin order comes from suggestPinOrder.",
    entries: fixtureEntries("Getting started", [
      { id: "MINIMAL", title: "Minimal: a 4-line bus between two headers (examples/minimal.tsx)" },
      { id: "KEYPAD-PLAIN", title: "Keypad, header wired SW1…SW8 in plain order: lanes swap on the bottom layer" },
      { id: "KEYPAD", title: "Keypad, header wired as suggestPinOrder says (examples/keypad.tsx)" },
    ]),
  },
  { name: "Geometry (G)", blurb: "Straight and bent buses: lane counts, 45° and 90° bends, S-bends, U-turns, path cleanup, two-row headers.", entries: fixtureEntries("Geometry (G)", geometryFixtures) },
  { name: "Differential pairs (D)", blurb: "Pairs with a skew limit: straight, bends, bumps on the shorter trace, and the cases that cannot be fixed.", entries: fixtureEntries("Differential pairs (D)", pairFixtures) },
  { name: "Integration, key matrices and trees (I, MATRIX, DIRECT, F)", blurb: "Later routing around a bundle, two bundles in one phase, the 4 × 4 key matrices wired with taps, vias, hand-drawn trees and tree: \"auto\", buses starting from the exits of a tscircuit <fanout> region (on either layer: an exit on the other layer takes a via), and nets outside every bundle handed to the default router (unguided: \"pass\").", entries: fixtureEntries("Integration, key matrices and trees (I, MATRIX, DIRECT, F)", [...integrationFixtures.filter((f) => !isSplit(f) && !isCross(f) && !isImp(f) && !isZone(f) && !isSwap(f)), { id: "HANDOFF", title: "Hand-off: a 3-line bus, and EN and PWR in no bundle handed to the default router (examples/handoff.tsx)" }]) },
  { name: "Layers (L)", blurb: "Buses and pairs that change layer part way along the guide: every lane drops through its own via, in one row, or staggered rows that fan out and back in at exact pitch when the pitch is tighter than a via.", entries: fixtureEntries("Layers (L)", layerFixtures) },
  { name: "Layers in tap trees (LA)", blurb: "Trees that change layer anywhere: the trunk drops to the bottom before more taps join it there, a branch starts at bottom-side pads and climbs to the top trunk through its own via row, the same board planned with tree.layers, and a lane swap on that bottom branch. A tap joins on whatever layer its line runs on there.", entries: fixtureEntries("Layers in tap trees (LA)", layerTreeFixtures) },
  { name: "Delay (DL)", blurb: "Matching by propagation delay instead of planar length: a lane on an inner layer (stripline) is slower than one on top (microstrip), so lanes that take their bends on different layers are tuned until their delays agree.", entries: fixtureEntries("Delay (DL)", delayFixtures) },
  { name: "Layers: crossing buses (CROSS)", blurb: "The Phase 3 gate board: two 16-line buses that must cross on a 2-layer board. Bus V's guide drops to the bottom layer before bus H and comes back up after it: one via row per layer change, pitch exact on both layers.", entries: fixtureEntries("Layers: crossing buses (CROSS)", integrationFixtures.filter(isCross)) },
  { name: "Layers: split buses (SPLIT)", blurb: "A 16-line bus too wide for its gap on one layer, split across top and bottom along one guide (layers): half the lanes drop through a via row near each connector, and both halves run the gap one above the other at the bus pitch.", entries: fixtureEntries("Layers: split buses (SPLIT)", [...integrationFixtures, ...errorFixtures].filter(isSplit).sort((a, b) => a.id.localeCompare(b.id))) },
  { name: "Two-row connectors (ROW2)", blurb: "A bus into a dual-row connector whose pads are too close to pass a trace between (farRow): the near row's lanes go straight in; the far row's lanes dip to the bottom just before the connector, pass under the near row and come back up through a via next to their pad, between the rows (default, staggered when one column doesn't fit) or behind the far row.", entries: fixtureEntries("Two-row connectors (ROW2)", dualRowFixtures) },
  { name: "Two-row through-hole headers (ROW2-TH)", blurb: "A bus into both rows of a 2.54 mm through-hole header. A through-hole pad is on every layer, so nothing passes under the near row: the far row's lanes jog out of their pads into the gaps between the near row's pads and thread through on the same layer, two to a gap where they fit. Where no lane fits between the pads (a 2.0 mm header with 1.7 mm pads), the router says which pad sits behind which and offers a breakout or other pins.", entries: fixtureEntries("Two-row through-hole headers (ROW2-TH)", headerFixtures) },
  { name: "Guard lanes (GUARD)", blurb: "GND guard lanes inside a bus at its pitch, routed pad to pad on the connectors' GND pins, with stitching vias into an unbroken GND pour on the bottom; and a bus over a notch in that plane, which the reference-plane check reports. SWAP-GUARD swaps lanes within each group between guards; E13 wires a signal across a guard.", entries: fixtureEntries("Guard lanes (GUARD)", guardFixtures) },
  { name: "Single nets and power nets (S, PWR)", blurb: "A bundle of one line along a guide: a clock bent round a part and relaxed, a reset tapped onto a trunk by the search planner, and a ground net joined pad to pad at its own 0.4 mm trace width (tree.mergeNets).", entries: fixtureEntries("Single nets and power nets (S, PWR)", singleFixtures) },
  { name: "Lane swaps (SWAP)", blurb: "A far end wired in another order than the lanes arrive in: lanes cross under on the other layer in swap blocks (swaps: \"auto\", the default). On a tree each line is sorted right after its taps join, and each join merges two sorted runs in one section, so the trunk never carries a big exchange.", entries: fixtureEntries("Lane swaps (SWAP)", integrationFixtures.filter(isSwap)) },
  { name: "Impedance (IMP)", blurb: "Width from the stackup: a 50 Ω bus and a 90 Ω pair on JLCPCB's 4-layer board (fabricatorPreset), with no width written anywhere. The bus runs top → inner1 → top and its lanes narrow on inner1 (stripline) and widen again on top (microstrip), pitch exact throughout. A <bus> width that misses the target is refused.", entries: fixtureEntries("Impedance (IMP)", [...integrationFixtures, ...errorFixtures].filter(isImp).sort((a, b) => a.id.localeCompare(b.id))) },
  { name: "Length tuning: zones (TZ)", blurb: "Skew no stub can absorb, taken by a tuning zone on a straight of the guide: the bus fans out to a wider pitch, the short lanes meander, and the bus closes back to its exact pitch. Each board shows its match groups pass or fail.", entries: fixtureEntries("Length tuning: zones (TZ)", [...integrationFixtures, ...errorFixtures].filter(isZone).sort((a, b) => a.id.localeCompare(b.id))) },
  { name: "Tapered taps (TAPER)", blurb: "A 16-pin header column collected by a tap guide beside it. Untapered, every lane keeps its final slot along the whole column, so the stubs cross a wide empty strip. Tapered (taper, 3 by default), the lanes run by the pins and step out as a block before each group of new pins joins: in threes, or before every pin.", entries: fixtureEntries("Tapered taps (TAPER)", taperFixtures) },
  { name: "T ends (TEE)", blurb: "A bus leaving a long header column square from its middle. With the usual stubs the lines fan in as a V, and the fan's triangle beside the header is lost. As a T (tee), the middle pins run straight in and the others run along the header on tapered arms and turn in beside them.", entries: fixtureEntries("T ends (TEE)", teeFixtures) },
  { name: "Tap vias across the bundle (FAR-VIAS)", blurb: "A QFP-style corner tapped into a bus on bottom that runs to a header wired the other way round. With vias beside their pads the lanes arrive reversed and cross over in a swap block. With vias: \"far\" each pin crosses the bundle on top to a via past its far edge and joins from there, which mirrors the tap order: no swap block, half the vias.", entries: fixtureEntries("Tap vias across the bundle (FAR-VIAS)", farViasFixtures) },
  { name: "Taps at big through-hole pads (BIG-PAD)", blurb: "A through-hole header column (1.7 mm pads) tapped by a bus squeezed between it and a part beside it, so the lane nearest the pads runs 1.22 mm from their centres. That leaves no room for a square exit and a 45° jog, so such a tap leaves its pad at 45° straight onto its lane.", entries: fixtureEntries("Taps at big through-hole pads (BIG-PAD)", bigPadFixtures) },
  { name: "Planned guides (AUTO-PATH)", blurb: "Two headers face each other with a part squarely between them. With no path the bus takes the straight line and runs into the part. With path: \"auto\" the router plans the guide itself: out of one header, around the part at 45°, into the other. Where no layer has room, it changes layer through a via row and back. The planned guide comes back in the report, ready to edit.", entries: fixtureEntries("Planned guides (AUTO-PATH)", [autoPathOff, ...autoPathFixtures]) },
  { name: "Corner pins (CORNER)", blurb: "A bus whose pins sit on more than one side of a chip. Each pin that doesn't face along the guide gets its own lead first: pins at 45° turn once, side pins turn and run beside the chip, and the leads nest so no two cross. Pins on a chip's far side need a fanout first. Then every lane joins the bundle as usual.", entries: fixtureEntries("Corner pins (CORNER)", cornerFixtures) },
  { name: "Round pads in an off-grid row (TILTED-ROW)", blurb: "Six pins of a staggered two-row header: fitted as one row they tilt about 12°, so their normal is no 45° direction. Round and square pads can be left any way, so the exit snaps to the nearest 45° direction instead of being refused.", entries: fixtureEntries("Round pads in an off-grid row (TILTED-ROW)", tiltFixtures) },
  { name: "Negotiation (NEG)", blurb: "Bundles in one phase that meet: a guide shoved off another bus, and two buses that route the same in either order.", entries: fixtureEntries("Negotiation (NEG)", negotiateFixtures) },
  { name: "Relaxing (RELAX)", blurb: "One hand-drawn guide, routed with relax: false and with relaxing on.", entries: fixtureEntries("Relaxing (RELAX)", relaxFixtures) },
  { name: "Showcase (MIXED)", blurb: "A mixed-signal MCU board on JLCPCB's 4-layer stackup with the Phase 4 features together: a delay-matched QSPI bus from a QFN <fanout> with a tuning zone, a 90 Ω USB pair, GND guard lanes on an ADC's inputs, a 3V3 power lane with mergeNets, and the rest left to the default router.", entries: fixtureEntries("Showcase (MIXED)", showcaseFixtures) },
  { name: "Phase 4 gate boards (MEM32, USB-ETH-4L)", blurb: "The boards gate 4 is measured on. MEM32: a 32-bit memory-style bus and its strobe pair on a 4-layer board, one guide each running top → inner1 → top, all 34 lines in one 0.1 mm match group (the strobe pins sit 1.5 mm out, so the bus's tuning zone takes the skew). USB-ETH-4L: a 90 Ω USB pair and two 100 Ω Ethernet pairs whose width and gap come from the stackup, each pair length-matched.", entries: fixtureEntries("Phase 4 gate boards (MEM32, USB-ETH-4L)", phase4Fixtures) },
  { name: "Errors (E)", blurb: "Boards built to fail. Each one raises the named error code; the message is shown as the router reports it.", entries: fixtureEntries("Errors (E)", errorFixtures.filter((f) => !isSplit(f) && !isImp(f) && !isZone(f) && f !== autoPathOff)) },
]

/** The realistic boards the gallery opens with. p7 is a mixer board (mixer.html has its notes). */
export const SHOWCASE = ["MIXED-4L", "CROSS-2L", "FANOUT-QFN", "p7", "STAGGER-AUTO", "DIRECT-AUTO-SUGGESTED"]

/**
 * The gallery (examples.html): the showcase, then one or two boards per feature, then the errors. Every other
 * fixture is unlisted: rendered for gate 1 and shown as a row of the "All test fixtures" table.
 */
const gallery: { name: string; blurb: string; keys: string[] }[] = [
  { name: "Showcase", blurb: "Realistic boards, each using several features at once: a mixed-signal MCU board (a delay-matched QSPI bus from a QFN <fanout> with a tuning zone, 90 Ω USB, GND-guarded ADC inputs, a 3V3 power lane, the rest by the default router), two 16-line buses crossing on two layers through via rows, a 0.4 mm QFN escaped through a <fanout> to a connector on the bottom layer, a mixer's 32 lines collected by a hand-drawn tree, a split keyboard half collected with 45° runs, and a 4 × 4 key grid whose tree the planner finds from one guide line.", keys: SHOWCASE },
  { name: "Getting started", blurb: "The smallest working setup (a four-line bus between two headers), and a keypad whose header pin order comes from suggestPinOrder.", keys: ["MINIMAL", "KEYPAD"] },
  { name: "Buses and corners", blurb: "N lanes at an exact pitch: an S-bend, a two-row header at one end, and any-angle runs with arc corners.", keys: ["G5", "G8", "G14"] },
  { name: "Differential pairs", blurb: "Pairs with a skew limit: bumps on the shorter trace after a bend, and after an arc corner.", keys: ["D3", "D7"] },
  { name: "Trees and planners", blurb: "Lines collected along the way (entry: \"taps\") into a hand-sketched tree used as drawn, and a tree the search planner finds, columns dropping to the other layer (vias: \"auto\"). The guides planner has its own page: Mixer boards.", keys: ["DIRECT-SKETCH", "MATRIX-AUTO"] },
  { name: "Tapered taps", blurb: "Lines tapped from a long row of pins: the lanes run next to the pins and step out in groups as new pins join (taper, 3 by default), instead of each lane keeping its final slot the whole way along. The same header untapered and tapered.", keys: ["TAPER-OFF", "TAPER-3"] },
  { name: "T ends", blurb: "A bus leaving a long header column from its middle: a V fan of stubs, then the same end as a T (tee), the middle pins straight in and the rest along the header on tapered arms.", keys: ["TEE-OFF", "TEE"] },
  { name: "Relaxing the guide", blurb: "Relaxing is on by default: after a clean first route the guide is pulled taut and rerouted, and the result is kept only if it routes cleanly with less copper and no more bends. The same quickly drawn guide, with relax: false and with relaxing on.", keys: ["RELAX-OFF", "RELAX-ON"] },
  { name: "Length tuning", blurb: "Lanes brought within their length rules: meanders in the stubs of a tapped bus, and a tuning zone on a straight of the guide that takes a skew no stub can absorb, here matching an 8-line bus to a strobe pair that goes around a hole. Each board shows its match groups pass or fail.", keys: ["T1", "TZ3"] },
  { name: "Delay matching", blurb: "Matching by propagation delay instead of planar length: a lane on an inner layer (stripline) is slower than one on top (microstrip), so lanes that take their bends on different layers are tuned until their delays agree.", keys: ["DL1"] },
  { name: "Layers and fanout", blurb: "Changing layer along a guide: staggered via rows that fan out and back in at exact pitch, a pair through a via row with gap and skew kept, a branch climbing from bottom-side pads to the top trunk through its own row, and a bus leaving a <fanout> region's exits through a fanned via row.", keys: ["L2", "L3", "LA2", "F5"] },
  { name: "Split buses", blurb: "A 16-line bus too wide for its gap on one layer, split across top and bottom along one guide (layers): half the lanes drop through a via row near each connector, and both halves run the gap one above the other at the bus pitch.", keys: ["SPLIT1"] },
  { name: "Two-row connectors", blurb: "A bus into a dual-row connector too tight to pass a trace between pads (farRow): the far row's lanes dip to the bottom just before the connector, pass under the near row and come back up through a via between the rows, next to their pad.", keys: ["ROW2-IN", "ROW2-STAGGER"] },
  { name: "Impedance", blurb: "Width from the stackup: a 50 Ω bus on JLCPCB's 4-layer board (fabricatorPreset), with no width written anywhere. It runs top → inner1 → top, and its lanes narrow on inner1 (stripline) and widen again on top (microstrip), pitch exact throughout.", keys: ["IMP1"] },
  { name: "Guard lanes", blurb: "GND guard lanes inside a bus at its pitch (a connector pinout G S S S S G S S S S G), routed pad to pad on the GND pins and stitched into an unbroken GND pour on the bottom; and a bus over a notch in that plane, which the reference-plane check reports.", keys: ["GUARD2", "GUARD3"] },
  { name: "Single nets and power nets", blurb: "A bundle of one line along a guide: a clock bent round a part, and a ground net joined pad to pad at its own 0.4 mm trace width (tree.mergeNets).", keys: ["S1", "PWR1"] },
  { name: "Bundles that meet, and the rest of the board", blurb: "Two buses that turn one corner route the same in either order (negotiation), and nets in no bundle handed to the default router (unguided: \"pass\").", keys: ["NEG2", "HANDOFF"] },
  { name: "Lane swaps", blurb: "Any pin mapping routes: where the far end is wired in another order, lanes cross under on the bottom layer in swap blocks. On a tree the swaps happen nearest the leaves, after the taps join each line; a far exchange of two edge lanes is a bypass of two lanes only. Set swaps: \"off\" to get the old refusal with the wiring to use. The swap vias count as length, as in tscircuit's DRC, and are tuned out (SWAP-BEND).", keys: ["DIRECT-TREE-SWAP", "SWAP-FAR", "SWAP-BEND"] },
  { name: "Board rules", blurb: "tscircuit's board rules read from the board, a chamfered outline, and the <GuidedBus> and <GuidedPair> components.", keys: ["R1"] },
  { name: "Errors", blurb: "The router never returns a partial route. These four boards show why one is refused; the table under them lists every error code with the router's own message and a fixture that raises it.", keys: ["E12", "E6", "SPLIT2", "D5"] },
]

/**
 * Unlisted boards that still render with the default router: the features page shows their default-router
 * picture, or the benchmark compares them. tests/site-entries.test.ts checks this list covers BENCH_BOARDS and the
 * features page's shots.
 */
export const DEFAULT_RENDER_ALSO = [
  "p1", "p6", "p7-two-gaps",
  "DIRECT-GAP", "DIRECT-TREE", "DIRECT-AUTO",
  "MATRIX", "MATRIX-TR", "MATRIX-GAP", "MATRIX-SKETCH",
  "F1", "F2", "G1", "G13", "TZ1",
  "MEM32", "USB-ETH-4L",
]

const catalogEntries = catalogGroups.flatMap((g) => g.entries)
const byKey = new Map([...catalogEntries, ...mixerEntries].map((e) => [e.key, e]))
const galleryKeys = new Set([...gallery.flatMap((g) => g.keys), "p5", "p7"])
for (const e of byKey.values()) e.withDefault = galleryKeys.has(e.key) || DEFAULT_RENDER_ALSO.includes(e.key)

/** The gallery's groups, as shown on examples.html. */
export const fixtureGroups: { name: string; blurb: string; entries: Entry[] }[] = gallery.map((g) => ({
  name: g.name,
  blurb: g.blurb,
  entries: g.keys.map((k) => {
    const e = byKey.get(k)
    if (!e) throw new Error(`gallery names ${k}, which is no fixture or mixer board`)
    return e
  }),
}))

/** Mixer boards with a full section on mixer.html; the rest are rows of its table. */
export const MIXER_SHOWN = ["p5", "p7"]

export const allEntries: Entry[] = [...catalogEntries, ...mixerEntries]


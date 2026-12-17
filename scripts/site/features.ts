import { esc } from "./markdown"
import { Site, code, errorLine, figures, fmt, layout, outcome, pct } from "./html"

type V = "ref" | "guided" | "default"
interface Feature {
  id: string
  title: string
  text: string
  snippet: string
  /** [entry key, variants] pairs, each shown as a row of images. */
  shots: [string, V[]][]
  /** README sections that document it: [anchor, label]. */
  docs: [string, string][]
  /** Extra HTML after the images (real numbers from the render). */
  extra?: (site: Site) => string
}

const reportLine = (site: Site, key: string) => {
  const rep = site.get(key).guided?.data?.report
  return rep
    ? `<p class="note">Report for <a href="examples.html#${key}">${key}</a>: total length ${fmt(rep.totalLength, 1)} mm, ${rep.bends} bends, pad-to-pad skew ${fmt(rep.skew, 2)} mm, skew along the path ${fmt(rep.pathSkew, 2)} mm, ${rep.bumps} bump(s), detour max ${fmt(rep.detourMax, 2)}, grouped ${pct(rep.groupedMean)}.</p>`
    : ""
}

export const features: Feature[] = [
  {
    id: "buses",
    title: "Buses: N lanes at an exact pitch",
    text: `A <code>&lt;bus&gt;</code> becomes N lanes along your path. Lane <em>i</em> of <em>N</em> sits at (i − (N−1)/2)·p from the centerline, neighbouring offset segments join where their lines meet, and every 90° bend is cut into two 45° turns sized by the lanes it carries. The pitch is the config's <code>pcbTraceSpacing</code> (a length, or a width multiple such as <code>"3w"</code>).`,
    snippet: `guidedLanes({
  bundles: [{
    bus: "BUS",                       // the <bus name="BUS"> in the phase
    path: [{ x: -25, y: 0 }, { x: -5, y: 0 }, { x: -5, y: 10 }, { x: 25, y: 10 }],
    pcbTraceSpacing: "0.6mm",         // centre-to-centre pitch
  }],
})`,
    shots: [["G1", ["guided", "default"]], ["G5", ["guided", "default"]]],
    docs: [["how-a-bundle-is-routed", "How a bundle is routed"], ["config", "Config"]],
    extra: (s) => reportLine(s, "G1"),
  },
  {
    id: "pairs",
    title: "Differential pairs: skew, uncoupled length, bumps",
    text: `A pair is routed as two lanes at the pair gap. When a bend leaves one trace longer, the shorter one gets 45° bumps, pushed away from its partner, on the first straight after the bend, aiming for half of <code>maxLengthSkew</code>. A tight limit with no straight to put bumps on fails with <code>SKEW_UNCORRECTABLE</code> (<a href="examples.html#D5">D5</a>). Buses (and pairs short of a minimum length) are tuned in their stubs instead: see <a href="#tuning">length tuning</a>.`,
    snippet: `// the pair's traces carry routingPhaseIndex; the pair is picked by index
guidedLanes({ bundles: [{ pair: 0, path: [{ x: -15, y: 0 }, { x: -5, y: 0 }, { x: -5, y: 12 }] }] })

<differentialpair name="USB" positiveConnection="DP" negativeConnection="DM"
  pcbTraceGap="0.15mm" maxLengthSkew="0.1mm" maxUncoupledLength="4mm" />`,
    shots: [["D3", ["ref", "guided", "default"]]],
    docs: [["how-a-bundle-is-routed", "How a bundle is routed"]],
    extra: (s) => reportLine(s, "D3"),
  },
  {
    id: "corners",
    title: "Any angle and arc corners",
    text: `<code>geometry: "any-angle"</code> lets the path run in any direction (a turn is still at most 90°; a turn over 45° is cut into two halves). <code>corners: "arc"</code> rounds every corner into concentric arcs, one per lane, so the pitch stays exact through the bend; Circuit JSON has no arcs, so each is drawn as short chords within <code>maxChordError</code> (0.01 mm) of the true arc. tscircuit warns about long runs off the 45° grid (a style warning, not a DRC error).`,
    snippet: `{ bus: "BUS", geometry: "any-angle", corners: "arc",
  path: [{ x: -25, y: 0 }, { x: -10, y: 0 }, { x: 10, y: 11.55 }, { x: 25, y: 11.55 }] }`,
    shots: [["G14", ["guided", "default"]], ["G13", ["guided", "default"]]],
    docs: [["corners-and-angles", "Corners and angles"]],
    extra: (s) => reportLine(s, "G14"),
  },
  {
    id: "tuning",
    title: "Length tuning: bus skew and length bounds",
    text: `When the lanes as routed break a length rule as tscircuit's DRC checks it (<code>maxLengthSkew</code>, <code>lengthMatchTo</code>, <code>minLength</code>/<code>maxLength</code>/<code>targetLength</code>), the short lanes get 45° meanders in their stubs, within <code>maxUncoupled</code>, until every lane lands in the window. A route that already meets the rules is never touched. <a href="examples.html#T1">T1</a>: a tapped bus at 1.32 mm skew brought under its 0.5 mm limit. A skew no stub can absorb still fails with <code>SKEW_EXCEEDED</code> and says which lane fell short (<a href="examples.html#E9">E9</a>); opposite bends cancel, and the report's <code>bendSkew</code> shows what each bend adds.`,
    snippet: `<bus name="BUS" maxLengthSkew="0.5mm" connections={["T1", "T2", "T3", "T4"]} />

guidedLanes({ bundles: [{ bus: "BUS", entry: "taps", path, maxUncoupled: "14mm" /* tune: false to turn it off */ }] })`,
    shots: [["T1", ["guided", "default"]]],
    docs: [["length-tuning", "Length tuning"]],
    extra: (s) => reportLine(s, "T1"),
  },
  {
    id: "tuning-zones",
    title: "Tuning zones and match groups",
    text: `Skew no stub can absorb goes to a tuning zone: on one straight of the guide the bus fans out to a wider pitch, each short lane gets accordion meanders sized to what it lacks, and the bus closes back to its exact pitch, so the pitch stays exact everywhere else. <code>at: "auto"</code> takes the longest straight every lane runs along; a point puts it there. The zone goes through the fit check, so one that can't fit is <code>BUNDLE_DOES_NOT_FIT</code>. <a href="examples.html#TZ1">TZ1</a>: a 16-line bus whose 90° bend leaves its inner lanes 11 mm short, brought within 0.1 mm. <a href="examples.html#TZ3">TZ3</a>: a bus matched to a strobe pair (<code>lengthMatchTo</code>). Every match group's pass or fail is in <code>report.matchGroups</code> and on each example below.`,
    snippet: `<bus name="DATA" maxLengthSkew="0.1mm" connections={...} />

guidedLanes({ bundles: [{ bus: "DATA", path, tune: { at: "auto" } }] })`,
    shots: [["TZ1", ["guided", "default"]]],
    docs: [["tuning-zones", "Tuning zones"], ["match-groups", "Match groups"]],
    extra: (s) => reportLine(s, "TZ1"),
  },
  {
    id: "uncoupled",
    title: "Uncoupled length (maxUncoupled)",
    text: `The stub from a pad to the bundle counts as uncoupled. <code>maxUncoupled</code> bounds it for each end of a bus (5 mm by default); a path that ends too far from the pads fails with <code>UNCOUPLED_TOO_LONG</code> (<a href="examples.html#E7">E7</a>). Two-row headers lengthen the exit until the jog clears the other row, and that counts too.`,
    snippet: `{ bus: "BUS", path: [{ x: -25, y: 0 }, { x: 25, y: 0 }], maxUncoupled: "7mm" }`,
    shots: [["G8", ["ref", "guided", "default"]]],
    docs: [["config", "Config"]],
  },
  {
    id: "taps",
    title: "Entry taps: collecting lines along the way",
    text: `With <code>entry: "taps"</code> the start pads need not sit together. Each joins the bundle beside where it is: it leaves its pad square to the path and makes one 45° jog onto its lane. Lanes are ordered by where they join, so no stub crosses a lane already running. <code>approach</code> waypoints lead a line up a free channel first.`,
    snippet: `{
  bus: "KEYS",
  entry: "taps",
  path: [{ x: -75, y: 20 }, { x: 30, y: 20 }],
  approach,                 // waypoints rows 3 and 4 follow up their channels
  maxUncoupled: "60mm",
}`,
    shots: [["DIRECT-GAP", ["ref", "guided", "default"]]],
    docs: [["taps-collecting-lines-along-the-way", "Taps"]],
  },
  {
    id: "branches",
    title: "Branches: hand-drawn trees",
    text: `<code>branches</code> turns the path into a tree. Each branch ends on the trunk or another branch; a branch's lanes merge into the parent as one block, at the parent's pitch. <code>DIRECT-TREE</code> runs one branch up each channel between key columns; <code>DIRECT-SKETCH</code> uses a hand-sketched tree exactly as drawn.`,
    snippet: `{
  bus: "KEYS", entry: "taps",
  path: [{ x: -75, y: 20 }, { x: 30, y: 20 }],              // trunk
  branches: columns.map((x) => [{ x, y: 4 }, { x, y: 20 }]),  // one climb per channel
}`,
    shots: [["DIRECT-TREE", ["ref", "guided", "default"]], ["DIRECT-SKETCH", ["ref", "guided", "default"]]],
    docs: [["branches-a-tree-of-paths", "Branches"]],
  },
  {
    id: "tree-auto",
    title: 'tree: "auto": the comb, then the search planner',
    text: `With <code>tree: "auto"</code> the drawn path and branches are only guides. The planner first tries the comb, the tree you would draw by hand: the guide as the trunk and one straight branch per column of pads, square to it. If no comb routes, it searches a grid for the cheapest tree: runs that merge are cheaper than runs apart (<code>merge</code>), runs along a guide cost <code>guideWeight</code>, each bend costs <code>bendCost</code>. The search invents routes, so it needs fewer guides, and it is slower (minutes on a 32-line board).`,
    snippet: `{
  bus: "KEYS", entry: "taps",
  tree: "auto",             // or { merge: 0.5, guideWeight: 0.5, bendCost: "2mm", rounds: 4 }
  path: [{ x: -75, y: 20 }, { x: 30, y: 20 }],   // a hint, not binding
  maxUncoupled: "10mm",
}`,
    shots: [["DIRECT-AUTO", ["ref", "guided", "default"]]],
    docs: [["tree-auto-the-router-finds-the-tree", 'tree: "auto"'], ["tree-options", "tree options"]],
    extra: (s) => reportLine(s, "DIRECT-AUTO"),
  },
  {
    id: "runs-45",
    title: '45° runs for staggered layouts',
    text: `With <code>tree: { runs: "45" }</code> the search planner may also run diagonally: turns of 45° and 90°, merges at 45° or square, pad exits and taps still square. Square runs climb a staggered layout in steps; diagonal runs cut across it. Below, one half of a column-staggered split keyboard (each column ¼ key above the last), planned square (<a href="examples.html#STAGGER-SQUARE">STAGGER-SQUARE</a>) and with 45° runs (<a href="examples.html#STAGGER-45">STAGGER-45</a>), both by the grid search alone (<code>comb: false</code>): less copper, fewer bends, shorter worst detour. With the comb on (<a href="examples.html#STAGGER-AUTO">STAGGER-AUTO</a>) the board gets one straight branch per column instead.`,
    snippet: `{
  bus: "KEYS", entry: "taps", maxUncoupled: "10mm",
  tree: { planner: "search", runs: "45", comb: false },   // default runs: "square"
  path: [{ x: -85, y: 0.5 }, { x: 25, y: 0.5 }],
}`,
    shots: [["STAGGER-SQUARE", ["guided"]], ["STAGGER-45", ["guided"]]],
    docs: [["tree-auto-the-router-finds-the-tree", 'tree: "auto"'], ["tree-options", "tree options"]],
    extra: (s) => reportLine(s, "STAGGER-SQUARE") + reportLine(s, "STAGGER-45"),
  },
  {
    id: "planner-guides",
    title: 'planner: "guides": the drawn tree is the tree',
    text: `<code>tree: { planner: "guides" }</code> searches nothing. The path and branches are the tree; each line takes the nearest guide it can reach square, arms nothing taps are dropped, and the lane order follows from the taps. It takes seconds for 32 lines and is predictable, but it only taps guides you drew: a pad with none within <code>maxUncoupled</code> gives <code>TREE_NO_ROUTE</code>. The mixer boards are the worked examples.`,
    snippet: `{
  bus: "STRIPS", entry: "taps", layer: "top", pcbTraceSpacing: "0.4mm", maxUncoupled: "20mm",
  tree: { planner: "guides", bendCost: "5mm" },
  path: [{ x: BO.x, y: -10 }, { x: BO.x, y: BO.y }],   // trunk up to the breakout row
  branches: [/* a run each way over the encoders, a climb per gap */],
}`,
    shots: [["p5", ["ref", "guided", "default"]]],
    docs: [["planner-guides-the-drawn-tree-is-the-tree", 'planner: "guides"']],
    extra: () => `<p class="note">More boards with the guides planner: <a href="mixer.html#p1">p1</a>, <a href="mixer.html#p6">p6</a>, <a href="mixer.html#p7">p7</a> (32 lines).</p>`,
  },
  {
    id: "pins",
    title: "Fixed vs free pins, and suggestPinOrder",
    text: `By default (<code>pins: "fixed"</code>) the end pads' order is the circuit's and the tree must deliver it. If it can't, the lines would cross, so lanes swap: they cross under on the other layer in swap blocks, nearest the leaves first (<code>swaps: "auto"</code>, the default; see <a href="#swaps">Lane swaps</a>). With <code>swaps: "off"</code> you get <code>LANE_ORDER_MISMATCH</code> with the wiring that would work, pin by pin. When you choose the pinout (a header, an MCU's GPIOs), ask for it up front: <code>suggestPinOrder</code> renders your board once, plans with free pins and returns which connection to wire to each pin, and that wiring needs no swaps and no vias. Below, a keypad (<code>examples/keypad.tsx</code>): wired SW1…SW8 in plain order its lanes swap on the bottom layer; wired as suggested it routes on one layer. Further down, the 4 × 4 key matrix wired in a plain order and as suggested: the planner finds the same tree for both, so there the fixed pins cost nothing.`,
    snippet: `import { guidedLanes, suggestPinOrder } from "guided-lanes"

// 1. Ask for the order the tree delivers (your board, with its guidedLanes() phase).
const { wiring, order } = await suggestPinOrder(board, "KEYS")
// wiring: [{ pin: "J1.pin1", connection: "L_SW4" }, { pin: "J1.pin2", connection: "L_SW3" }, ...]

// 2. Wire the header that way: trace order[k] goes to J1.pin(k+1).
order.map((name, k) => <trace name={name} from={...} to={\`.J1 > .pin\${k + 1}\`} routingPhaseIndex={1} />)

// Pass the circuit so errors name your traces (L_SW4) instead of tscircuit's ids.
guidedLanes({ bundles, circuit })

// In this repo, for a fixture:
// bun run pin-order DIRECT-AUTO     # prints U1.pin1 L_K8, U1.pin2 L_K12, ...`,
    shots: [["KEYPAD-PLAIN", ["ref", "guided"]], ["KEYPAD", ["ref", "guided", "default"]], ["DIRECT-AUTO", ["guided"]], ["DIRECT-AUTO-SUGGESTED", ["guided"]]],
    docs: [["getting-the-pin-order", "Getting the pin order"], ["tree-auto-the-router-finds-the-tree", "Pins"]],
    extra: (site) => {
      const msg = errorLine(site.get("E2").guided?.data)
      return msg ? `<p class="note">What the router says with <code>swaps: "off"</code> (<a href="examples.html#E2">E2</a>, a mirrored header):</p><p class="errmsg">${esc(msg)}</p>` : ""
    },
  },
  {
    id: "swaps",
    title: "Lane swaps: any pin mapping",
    text: `When the far end is wired in another order than the lanes arrive in, lanes swap (<code>swaps: "auto"</code>, the default). A swap block splits the lanes into two sets that each keep their order; one set crosses under the other on the bottom layer and rises again past it. Any order takes at most ⌈log₂ r⌉ such sections (r = rising runs), and a run that rises and drops again between sections stays under instead of taking two vias. On a tree the swaps happen nearest the leaves: taps join each line as usual, the line is sorted right after its last tap, and each join merges two sorted runs in one section, so the trunk never carries a big exchange. Exchanging two edge lanes takes a bypass of those two lanes only. A line with no straight long enough defers to the next one towards the trunk; if the trunk has none either you get <code>SWAP_NO_ROOM</code>. <code>swaps: { place: "late" }</code> puts blocks nearest the far end instead, <code>layer</code> picks the layer that crosses under, and <code>"off"</code> gives the old refusal. A lane that crosses under gains two vias, and tscircuit's DRC counts each via as 1.6 mm of length, so the router measures skew the same way; when the stubs can't take up the difference, a swapped bus is tuned in a zone on its longest straight. A differential pair whose P and N land the other way round crosses over once, in a symmetric X with two vias nearest the far end, and its partner takes the vias' length back in bumps beside it. The router adds no ground vias at a swap: place your own, and the swap keeps clear of them. On a bus with guard lanes, each group between guards swaps on its own and the guards stay straight; a signal wired across a guard is refused (SWAP_ACROSS_GUARD). A split bus swaps by choosing which lanes drop: each layer keeps its lanes' order at both ends and fans them out to their own pins, with no extra vias. One-layer boards don't swap.`,
    snippet: `{ bus: "KEYS", entry: "taps", tree: "auto", path: [...] }                       // swaps: "auto" (default)
{ bus: "BUS", path, swaps: { place: "late", layer: "bottom" } }                // blocks near the far end
{ bus: "BUS", path, swaps: "off" }                                             // LANE_ORDER_MISMATCH instead
// report.bundles[i].swaps: [{ at, line, sections, vias, under, lanes, length }]`,
    shots: [["DIRECT-TREE-SWAP", ["guided"]], ["SWAP-FAR", ["guided"]], ["SWAP-REV", ["guided"]], ["SWAP-BEND", ["guided"]], ["SWAP-PAIR", ["guided"]], ["SWAP-GUARD", ["guided"]], ["SWAP-SPLIT-RIFFLE", ["guided"]]],
    docs: [["lane-swaps", "Lane swaps"]],
    extra: () => `<p class="note">The swap-free wiring of the same tree: <a href="examples.html#DIRECT-TREE">DIRECT-TREE</a>. A bus too short to swap: <a href="examples.html#E12">E12</a>. A signal wired across a guard: <a href="examples.html#E13">E13</a>.</p>`,
  },
  {
    id: "vias",
    title: 'Vias and vias: "auto"',
    text: `A start pad can come from the other layer. With <code>vias: [...]</code> you place the vias; with <code>vias: "auto"</code> the router puts one where the line, run straight from its pad, meets its own lane. In the key matrix the columns run on the bottom and rise through vias into a bundle on top. With <code>tree: "auto"</code> the planner picks the via site and charges <code>viaCost</code> for it.`,
    snippet: `{ bus: "COLS", entry: "taps", vias: "auto", path: [{ x: -72, y: 47.5 }, { x: 30, y: 47.5 }] }
// or explicit: vias: [{ x: -60, y: 44 }, ...], viaLayer: "bottom", viaDiameter: "0.6mm"`,
    shots: [["MATRIX-GAP", ["ref", "guided", "default"]], ["MATRIX-AUTO", ["ref", "guided", "default"]]],
    docs: [["taps-collecting-lines-along-the-way", "Taps and vias"], ["vias-auto-with-tree-auto-columns-on-the-other-layer", 'vias: "auto" with tree: "auto"']],
  },
  {
    id: "pour",
    title: "Ground pour",
    text: `Ground does not need 15 traces. Assign the <code>GND</code> net to a phase that routes nothing and add a <code>&lt;copperpour&gt;</code> on the other layer; the pour fills around the bundle's vias and every pin touches it. The router ignores pour obstacles for lanes. The board below grounds all 16 switches with a bottom pour.`,
    snippet: `// examples/lib.tsx
export const groundPour = (pins: string[]) => [
  <autoroutingphase name="ground-pour" phaseIndex={2} algorithmFn={noRouting} />,
  <net name="GND" routingPhaseIndex={2} />,
  ...pins.map((p) => <trace from={p} to="net.GND" routingPhaseIndex={2} />),
  <copperpour layer="bottom" connectsTo="net.GND" />,
]`,
    shots: [["DIRECT-AUTO", ["guided"]]],
    docs: [["taps-collecting-lines-along-the-way", "Taps"]],
  },
  {
    id: "relax",
    title: "Relaxing the guide",
    text: `Relaxing is on by default. After a clean first route the guide is pulled taut on the same side of every obstacle, the bundle is routed again on it, and that route is kept only if it is clean and neither its length nor its bends rise; otherwise the first route stands. So a guide can be drawn the quick way. Below, one hand-drawn loop round a mounting hole, routed with <code>relax: false</code> (<a href="examples.html#RELAX-OFF">RELAX-OFF</a>) and with relaxing on (<a href="examples.html#RELAX-ON">RELAX-ON</a>). <code>report.bundles[i].relax</code> says what happened.`,
    snippet: `{ bus: "BUS", path: loop }                                // relaxed (the default)
{ bus: "BUS", path: loop, relax: false }                  // the drawn shape, as drawn
{ bus: "BUS", path: loop, relax: { guideStiffness: 4 } }  // pulled back towards the drawing`,
    shots: [["RELAX-OFF", ["ref", "guided"]], ["RELAX-ON", ["ref", "guided"]]],
    docs: [["relaxing-the-guide-phase-2", "Relaxing the guide"]],
    extra: (s) => reportLine(s, "RELAX-OFF") + reportLine(s, "RELAX-ON"),
  },
  {
    id: "via-rows",
    title: "Changing layer: via rows",
    text: `A path vertex may name a layer. Every lane drops through its own via in a row centred on that vertex, and the pitch stays exact on both layers. When the pitch is tighter than a via, the lanes fan out with 45° jogs, pass their vias in two or three staggered rows, and fan back in (<a href="examples.html#L2">L2</a>). A pair keeps its gap and skew through the row (<a href="examples.html#L3">L3</a>). In a tap tree a row may sit before taps or on a branch: the lanes already there take a via, later taps join on the new layer (<a href="examples.html#LA1">LA1</a>, <a href="examples.html#LA2">LA2</a>). Via sizes and clearances come from the board's rules.`,
    snippet: `{ bus: "BUS", path: [{ x: -25, y: 0 }, { x: 0, y: 0, layer: "bottom" }, { x: 25, y: 0 }] }`,
    shots: [["L2", ["guided", "default"]], ["LA2", ["guided"]], ["CROSS-2L", ["guided", "default"]]],
    docs: [["changing-layer-via-rows", "Changing layer: via rows"]],
    extra: () => `<p class="note"><a href="examples.html#CROSS-2L">CROSS-2L</a>: two 16-line buses crossing on a 2-layer board. One drops to the bottom under the other: one via row per layer change.</p>`,
  },
  {
    id: "fanout",
    title: "Starting from a fanout",
    text: `A fine-pitch part is escaped by tscircuit's own <code>&lt;fanout&gt;</code>; with <code>entry: "fanout"</code> the bus starts at the region's exits. Exits on the other layer from the bus take a via each, on the exit or where the stub joins its lane, or, when they are too close for that, the bus leaves on their layer and changes layer through a fanned via row (<a href="examples.html#F5">F5</a>).`,
    snippet: `<fanout name="FO" padding="1.5mm" busFanoutDirections={{ BUS: "rightside_center" }}>
  <chip name="U1" footprint={...} />
</fanout>
guidedLanes({ bundles: [{ bus: "BUS", entry: "fanout", layer: "bottom", path }] })`,
    shots: [["FANOUT-QFN", ["guided", "default"]], ["F5", ["guided"]]],
    docs: [["starting-from-a-fanout", "Starting from a fanout"]],
    extra: (s) => reportLine(s, "FANOUT-QFN"),
  },
  {
    id: "split",
    title: "Splitting a bus across two layers",
    text: `<code>layers: ["top", "bottom"]</code> runs half the lanes on each layer along one guide, so a bus takes half the width. Near each connector the half whose pads are on the other layer drops through a via row, then both halves shift onto the guide at the bus pitch. <a href="examples.html#SPLIT1">SPLIT1</a> is a 16-line bus through a gap 9 lanes fit; on one layer it fails the fit check (<a href="examples.html#SPLIT2">SPLIT2</a>), whose message suggests the split.`,
    snippet: `{ bus: "DATA", path: [{ x: -26, y: 0 }, { x: 26, y: 0 }], layers: ["top", "bottom"] }`,
    shots: [["SPLIT1", ["guided", "default"]]],
    docs: [["splitting-a-bus-across-two-layers", "Splitting a bus"]],
  },
  {
    id: "fit",
    title: "Fit check",
    text: `Before anything is routed, every bundle is checked against its guide: along each straight, the copper the lanes need against the room beside it, each obstacle kept its clearance. A bundle that doesn't fit fails with <code>BUNDLE_DOES_NOT_FIT</code>, saying how many lanes fit, at what pitch all of them would, or how far to move the guide. <code>checkFit(srj, bundle)</code> gives the same numbers without routing.`,
    snippet: `guidedLanes({ bundles, checkFit: true })   // the default; checkFit: false turns it off`,
    shots: [["E6", ["ref", "guided"]]],
    docs: [["fit-check", "Fit check"]],
  },
  {
    id: "delay",
    title: "Matching by delay",
    text: `A trace on an outer layer is faster than one between planes (about 5.4 against 7.0 ps/mm on JLCPCB's 4-layer board), so equal length isn't equal delay once lanes change layer. <code>match: "delay"</code> tunes the lanes until their delays agree, with via barrels counted. <a href="examples.html#DL1">DL1</a> runs top → inner1 → top: matched by length its delays differ by 11.7 ps, matched by delay they land within 0.25 ps.`,
    snippet: `guidedLanes({
  circuit,  // reads the <board fabricatorPreset> stackup
  bundles: [{ bus: "DDR", path, match: "delay", maxDelaySkew: "0.5ps" }],
})`,
    shots: [["DL1", ["guided", "default"]]],
    docs: [["matching-by-delay", "Matching by delay"]],
  },
  {
    id: "impedance",
    title: "Impedance from the stackup",
    text: `A bus with <code>targetImpedance</code>, or a pair with <code>targetDifferentialImpedance</code>, takes its width (and a pair's gap) from the board's stackup, on each layer it runs on. No width is written anywhere. <a href="examples.html#IMP1">IMP1</a> is a 50 Ω bus on JLCPCB's 4-layer board: 0.175 mm on top, 0.160 mm on inner1, pitch exact throughout. A width tscircuit sets that misses the target is refused with the width that would meet it.`,
    snippet: `const lanes = guidedLanes({ bundles: [{ bus: "DATA", path }], circuit })

<board layers={4} fabricatorPreset="jlcpcb_standard">
  <GuidedBus phase={lanes} name="DATA" routingPhaseIndex={1} targetImpedance="50ohm" pcbTraceSpacing="0.8mm" connections={...} />`,
    shots: [["IMP1", ["guided", "default"]]],
    docs: [["impedance", "Impedance"], ["stackup", "Stackup"]],
  },
  {
    id: "guards",
    title: "Guard lanes and reference planes",
    text: `<code>guardLanes</code> puts lanes of a ground net inside a bus at the bus pitch: at its edges and after every few lanes, each routed pad to pad on the connectors' ground pins, with stitching vias into the ground plane. <a href="examples.html#GUARD2">GUARD2</a>: a G S S S S G S S S S G pinout. The reference-plane check warns where a bus crosses a gap in the plane under it (<a href="examples.html#GUARD3">GUARD3</a>).`,
    snippet: `guidedLanes({ circuit, bundles: [{ bus: "DATA", path, guardLanes: { net: "GND", every: 4, stitch: "5mm" } }] })`,
    shots: [["GUARD2", ["guided", "default"]], ["GUARD3", ["guided"]]],
    docs: [["guard-lanes-reference-planes-and-crosstalk", "Guard lanes, reference planes and crosstalk"]],
  },
  {
    id: "single",
    title: "Single nets and power nets",
    text: `A bundle can be one line (<code>trace</code>): a clock or a reset routed along a guide with the same planners, relaxing and checks as a bus (<a href="examples.html#S1">S1</a>). With <code>tree: { mergeNets: true }</code> a net with many pads becomes one lane at its own width, every pad joined to it (<a href="examples.html#PWR1">PWR1</a>: a 0.4 mm ground).`,
    snippet: `{ trace: "CLK", path }
{ trace: "GND_LANE", path, entry: "taps", tree: { planner: "guides", mergeNets: true } }`,
    shots: [["S1", ["guided", "default"]], ["PWR1", ["guided", "default"]]],
    docs: [["single-nets-and-power-nets", "Single nets and power nets"]],
  },
  {
    id: "negotiation",
    title: "Bundles that meet",
    text: `Every bundle in a phase routes together, costliest first, so the order you list them in doesn't change the route. When one bundle blocks another, the cheaper one's guide is shoved aside, or one is ripped up and routed again round the other. <a href="examples.html#NEG2">NEG2</a>: two buses turning one corner, which used to route differently depending on which was listed first. <code>report.bundles[i].negotiation</code> lists the shoves and rip-ups.`,
    snippet: `guidedLanes({ bundles: [{ bus: "A", path: pathA }, { bus: "B", path: pathB }] })   // negotiate: false for config order`,
    shots: [["NEG2", ["ref", "guided", "default"]]],
    docs: [["bundles-that-meet-negotiation-phase-4", "Bundles that meet"]],
  },
  {
    id: "handoff",
    title: "The rest of the board",
    text: `Traces not tagged with the phase never reach it: tscircuit routes them afterwards, round the lanes. Where other traces land in the phase anyway, <code>unguided: "pass"</code> routes the bundles and hands the rest to tscircuit's default router, with the lanes as fixed copper (<a href="examples.html#HANDOFF">HANDOFF</a>).`,
    snippet: `guidedLanes({ bundles: [{ bus: "DATA", path }], unguided: "pass" })`,
    shots: [["HANDOFF", ["guided", "default"]]],
    docs: [["other-nets-in-the-phase", "Other nets in the phase"]],
  },
  {
    id: "rules",
    title: "Board rules, read from the board",
    text: `The router routes by tscircuit's rules, never its own: clearances, via sizes, widths, skew and length bounds all come from the board and its <code>&lt;bus&gt;</code> and <code>&lt;differentialpair&gt;</code> props, so a route it accepts passes tscircuit's DRC. <code>&lt;GuidedBus&gt;</code> and <code>&lt;GuidedPair&gt;</code> hand over the props tscircuit doesn't send to a phase (pitch, spacing to other signals, impedance), and a config value that disagrees with the board's is refused (<code>CONFIG_CONFLICT</code>). <a href="examples.html#R1">R1</a> has board rules, a chamfered outline and both components.`,
    snippet: `<GuidedBus phase={lanes} name="DATA" routingPhaseIndex={1} pcbTraceWidth="0.2mm" pcbTraceSpacing="0.6mm"
  pcbSpacingToOtherSignals="1mm" connections={["D1", "D2", "D3", "D4"]} />`,
    shots: [["R1", ["guided", "default"]]],
    docs: [["design-rules", "Design rules"]],
  },
  {
    id: "saved",
    title: "Saved routes and stable output",
    text: `The same board and config give byte-identical traces and reports, render after render. Every routed bus comes back with its routes, in tscircuit's saved-path shape, and a key (its guide, its pads and its rules). Pass them back in <code>saved</code> and a bus whose key still matches is replayed unchanged, so edits elsewhere on the board don't move it. A bus whose guide, pads or rules changed is routed again from its guide (<code>SAVED_STALE</code>, a note); one that no longer fits the board too (<code>SAVED_CLASH</code>).`,
    snippet: `guidedLanes({
  bundles: guides,
  saved: JSON.parse(readFileSync("board.lanes.json", "utf8")).buses,
})`,
    shots: [],
    docs: [["saved-routes-and-stable-output", "Saved routes and stable output"]],
  },
  {
    id: "tree-layers",
    title: "Planning on two layers",
    text: `With <code>tree: { layers: "all" }</code> the search planner plans on both layers: any run (trunk or branch, before or after taps) may change layer through a via row, charged <code>viaCost</code> per line, lines leave their pads on the pad's layer, and obstacles block only the layers they are on (<a href="examples.html#LA3">LA3</a>). The guides planner takes guides whose vertices name layers. A bundle that uses one layer is planned exactly as without the option.`,
    snippet: `{ bus: "KEYS", entry: "taps", path, tree: { planner: "search", layers: "all", viaCost: "2mm" } }`,
    shots: [],
    docs: [["treelayers-planning-on-two-layers-phase-3", "tree.layers"]],
  },
  {
    id: "report",
    title: "Report metrics: detour and grouped",
    text: `<code>onReport</code> receives a measured report after every successful route: per-line length and uncoupled lengths, skew (pad to pad, along the path, local), bumps, and route-quality measures that only measure, never steer. <strong>detour</strong> is the routed length over the shortest obstacle-free path between the line's ends (1 is a straight run). <strong>grouped</strong> is the share of a line's length that runs within 1.5 pitch of another line.`,
    snippet: `guidedLanes({
  bundles,
  onReport: (r) => {
    for (const b of r.bundles) {
      console.log(b.totalLength, b.bends, b.longestLine)
      for (const l of b.lanes) console.log(l.connection, l.detour.toFixed(2), l.grouped.toFixed(2))
    }
  },
})`,
    shots: [],
    docs: [["tree-auto-the-router-finds-the-tree", "The report's tree field"]],
    extra: (s) => {
      const keys = ["G1", "D3", "DIRECT-AUTO", "DIRECT-SKETCH", "MATRIX-AUTO", "p1", "p5", "p7"]
      const rows = keys
        .map((k) => s.get(k))
        .filter((r) => r?.guided?.data?.report)
        .map((r) => {
          const x = r.guided!.data.report
          return `<tr><th scope="row"><a href="${r.entry.kind === "mixer" ? "mixer" : "examples"}.html#${r.entry.key}">${esc(r.entry.key)}</a></th><td class="num">${fmt(x.totalLength, 1)}</td><td class="num">${x.bends}</td><td class="num">${fmt(x.detourMax, 2)}</td><td class="num">${fmt(x.detourMean, 2)}</td><td class="num">${pct(x.groupedMean)}</td><td class="num">${fmt(x.skew, 2)}</td><td class="num">${x.bumps}</td></tr>`
        })
        .join("")
      return `<div class="table-wrap"><table><thead><tr><th>Board</th><th class="num">Length (mm)</th><th class="num">Bends</th><th class="num">Detour max</th><th class="num">Detour mean</th><th class="num">Grouped</th><th class="num">Skew (mm)</th><th class="num">Bumps</th></tr></thead><tbody>${rows}</tbody></table></div><p class="note">Numbers from this build's own routing, as the report gives them.</p>`
    },
  },
  {
    id: "errors",
    title: "Errors and diagnostics",
    text: `The router never returns a partial route. Each error names the bundle, where it failed and a fix, and tscircuit shows it as an autorouting error. These are the real messages from the error fixtures.`,
    snippet: `import { GuidedLanesError, ERROR_CODES } from "guided-lanes"
// err.code ("LANE_ORDER_MISMATCH"), err.bundle, err.at, err.fix`,
    shots: [["E2", ["ref", "guided"]]],
    docs: [["errors", "Errors"]],
    extra: (s) => {
      const rows = ["E1", "E2", "E12", "E3", "E6", "FIT1", "E7", "E9", "D5"]
        .map((k) => s.get(k))
        .filter((r) => r && !r.error)
        .map((r) => `<tr><th scope="row"><a href="examples.html#${r.entry.key}">${r.entry.key}</a></th><td>${esc(r.entry.title)}</td><td class="errmsg">${esc(errorLine(r.guided?.data) ?? outcome(r.guided).label)}</td></tr>`)
        .join("")
      return `<div class="table-wrap"><table><thead><tr><th>Board</th><th>What is wrong</th><th>Message</th></tr></thead><tbody>${rows}</tbody></table></div><p><a href="docs.html#ref-errors">All error codes</a></p>`
    },
  },
]

export function featuresPage(site: Site) {
  const toc = features.map((f) => `<a href="#${f.id}">${esc(f.title.split(":")[0]!)}</a>`).join(" · ")
  const sections = features
    .map((f) => {
      const shots = f.shots
        .map(([key, vs]) => {
          const r = site.get(key)
          return `<p class="note"><a href="${r.entry.kind === "mixer" ? "mixer" : "examples"}.html#${key}">${key}</a>: ${esc(r.entry.title)}</p>${figures(site, r, vs, `f-${f.id}-${key}`)}`
        })
        .join("")
      const docs = f.docs.map(([a, l]) => `<a href="docs.html#${a}">${esc(l)}</a>`).join(", ")
      return `<section id="${f.id}"><h2>${esc(f.title)}<a class="anchor" href="#${f.id}" aria-label="Link to this feature">#</a></h2>
<p>${f.text}</p>
${code(f.snippet)}
${shots}
${f.extra?.(site) ?? ""}
<p class="note">Docs: ${docs}</p></section>`
    })
    .join("\n")
  const body = `<h1>Features</h1>
<p class="lede">Each section has the config that makes it, and a board rendered from that config. Click any image to enlarge it.</p>
<p class="jump">${toc}</p>
${sections}`
  site.write("features.html", layout({ file: "features.html", title: "Features", body }))
}

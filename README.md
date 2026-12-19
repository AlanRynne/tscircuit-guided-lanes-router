# guided-lanes

[Documentation site, examples and comparison with tscircuit's default autorouter](https://alanrynne.github.io/tscircuit-guided-lanes-router/)

A routing phase for [tscircuit](https://tscircuit.com) that routes a bus, or a differential pair, along a path you draw. Every lane is held at an exact centre-to-centre pitch and kept together from end to end, with a bundle's lines collected from their pads into one tidy block. It plugs into `<autoroutingphase algorithmFn>`, so tscircuit's own routing is untouched.

What the project is for, what it covers and doesn't, and the decisions behind it: [brief/](brief/README.md).

## Why

tscircuit's default router treats each net on its own. For a 32-line bus to one connector it finds *a* route, often tangled, and on large boards it can take minutes or time out. guided-lanes takes the opposite approach: **you draw the shape** (a trunk and branches), and it routes every line along it as parallel, evenly spaced lanes, with exact pitch, 45° corners, and every pad tapped onto the nearest guide.

| Board (mixer, 4-layer) | Lines | guided-lanes | tscircuit default |
| --- | --- | --- | --- |
| p1, one strip | 6 | 175 mm, 16 bends | routes |
| p5, two strips | 12 | 414 mm, 38 bends | routes (3 trace-width warnings) |
| p6, four strips | 24 | 1254 mm, 164 bends, ~3 s | routes in ~80 s |
| p7, four strips and a key column | 32 | 32/32, 0 DRC, ~10 s | times out after 90 s |

The default router is often *shorter* on easy boards; guided-lanes trades a little length for parallel, predictable, groupable lanes, and for boards the default router can't finish. Every board is compared side by side, with the reference tree, on the [site](https://alanrynne.github.io/tscircuit-guided-lanes-router/compare.html).

## Install

```bash
bun add github:AlanRynne/tscircuit-guided-lanes-router
```

Peer dependency: `@tscircuit/core`. Not on npm yet.

## Quickstart

A 4-line bus between two headers (`examples/minimal.tsx`, run it with `bun examples/minimal.tsx`):

```tsx
import { guidedLanes, GuidedBus } from "guided-lanes"

const lanes = guidedLanes({
  bundles: [{ bus: "DATA", path: [{ x: -16, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 5 }, { x: 16, y: 5 }] }],
})

<autoroutingphase name="lanes" phaseIndex={1} algorithmFn={lanes} />

{[1, 2, 3, 4].map((k) => (
  <trace key={k} name={`D${k}`} from={`.J1 > .pin${k}`} to={`.J2 > .pin${k}`} routingPhaseIndex={1} />
))}
<GuidedBus phase={lanes} name="DATA" routingPhaseIndex={1} pcbTraceWidth="0.2mm" pcbTraceSpacing="0.4mm" connections={["D1", "D2", "D3", "D4"]} />
```

Three things to remember: the phase (`algorithmFn`), every trace tagged with that `routingPhaseIndex`, and a `<GuidedBus>` (tscircuit's `<bus>`, whose pitch also reaches the router) that groups them. A pair's traces must carry `routingPhaseIndex` too: `<differentialpair>` has no phase prop of its own.

### Getting the pin order

With `entry: "taps"` the lines join the bundle along the way, and the order they arrive in at the far end is set by the tree, not by you. Wire the far end any way you like, then ask:

```tsx
import { suggestPinOrder } from "guided-lanes"

const { order, wiring } = await suggestPinOrder(board, "KEYS")   // board: your <board> element, with its guidedLanes() phase
// wiring: [{ pin: "J1.pin1", connection: "L_SW4" }, { pin: "J1.pin2", connection: "L_SW3" }, ...]
```

Wire each pin to its connection (`order` is the same names, pin by pin) and route. It renders the board once with tscircuit (`@tscircuit/core` is loaded only then) and plans the bundle with `pins: "free"`.

If the pins are fixed and the order doesn't fit, lanes swap on the other layer ([Lane swaps](#lane-swaps)), so any wiring routes; the suggested wiring needs no swaps and no vias. With `path: "auto"` the router counts the lanes that must cross before it plans: where swaps can't run it refuses at once, and any refusal of such a bus asks whether to rewire the far end (with the wiring that crosses nothing), flip a part that is a mirror image, or leave the bus to the autorouter (brief D-033). With `swaps: "off"` on a drawn guide you get `LANE_ORDER_MISMATCH` with the wiring that would fit instead: `...; to keep the start's order, wire the far end as pin1: L_SW4, pin2: L_SW3, ...`. tscircuit hands the router trace ids only (`source_trace_7`); pass the circuit to get your trace names in errors:

```tsx
const circuit = new RootCircuit()
// ... guidedLanes({ bundles: [...], circuit })
```

or map a message yourself with `nameTraces(message, circuit.getCircuitJson())`.

### Lane swaps

When the far end is wired in another order than the lanes arrive in, the router swaps lanes (`swaps: "auto"`, the default) instead of refusing:

- A **swap block** sits on a straight of a line. In each section the lanes split into two sets that each keep their order; one set drops through vias, crosses under the other on the swap layer, and rises again. Any order takes at most ⌈log₂ r⌉ sections, where r is the number of rising runs in the order (an adjacent swap: 1 section, 2 vias; any two lanes: 2 sections, 4 vias; 8 lanes reversed: 3 sections, 16 vias). A lane that would rise and drop again between sections stays under instead. On a pitch too tight for a trace to pass a via (under half a via, half a lane and the via-to-trace clearance, centre to centre), the block first fans its lanes out at 45° to a pitch where it does, as a via row spreads, and fans them back in after.
- **Leaf first.** On a tap tree, taps join each line as usual. After each tap or branch joins, the lanes present are sorted on the straight before the next one joins, so a line is sorted nearest its pads. A branch's sorted run and its parent's meet sorted, and one section merges them. A line with no straight long enough defers to the next stretch, then to its parent; the trunk is the fallback.
- Exchanging the two edge lanes of a bus moves only those two lanes (a bypass through the slot outside the bus).
- If no straight has room, the route fails with `SWAP_NO_ROOM`.
- **Pairs.** A differential pair whose P and N land on the far part's pins the other way round (D+ and D- reversed at a USB MCU, say) crosses over once instead of failing with `PAIR_POLARITY_SWAP`. Both lines spread just enough to clear a via and cross in a symmetric X, with one line on the swap layer. It sits nearest the far end unless `place: "early"`. The crossing line's two vias count 3.2 mm to the DRC, so its partner takes the length back in bumps right beside the crossover. These bumps may rise up to a tuning zone's height, because the pair is uncoupled there anyway. The report notes that many receivers (PCIe, USB 3, some MIPI PHYs) can invert polarity themselves, so swapping the pins in the schematic would save the vias. `swaps: "off"` keeps `PAIR_POLARITY_SWAP`. Fixture: SWAP-PAIR. The router never adds ground vias next to swap vias. Place your own where you want them, and the crossover (or any swap block) moves along the line to keep clear of them, like any other copper (fixture SWAP-PAIR-GND).
- **Guard lanes.** On a bus with `guardLanes`, the guards stay straight on the bundle's layer, with no vias. Each group of signals between two guards gets its own swap block, all at one spot on the bus, and their sections run side by side. A signal wired into another group would have to cross under a guard, so that's refused with `SWAP_ACROSS_GUARD`, which names the lanes. A guarded bus doesn't get the automatic tuning zone (its guards would have to fan out with it), so the swap vias' 3.2 mm can stay in its skew. Fixtures: SWAP-GUARD, E13 (`SWAP_ACROSS_GUARD`).
- **Split buses.** A bus split across two layers (`layers`) swaps without a swap block: the router picks which lanes go on which layer so that each layer's lanes keep their order at both ends. Each layer gathers its lanes into its block after the via rows and spreads them out to their own far pads, so no lane takes more vias than the split already gives it. The sets are as even as the lane count allows, and among those the router picks the one where the lanes move least. A far end where three lanes arrive in reversed order has no such choice and fails with `LANE_ORDER_MISMATCH`. Fixtures: SWAP-SPLIT, SWAP-SPLIT-RIFFLE.

```ts
{ bus: "BUS", path, swaps: { place: "late", layer: "bottom" } }   // blocks nearest the far end, crossing under on bottom
{ bus: "BUS", path, swaps: "off" }                                // LANE_ORDER_MISMATCH instead
```

| `swaps` | Meaning |
| --- | --- |
| `"auto"` (default) | Swap where needed, blocks placed as early as they fit (nearest the leaves) |
| `{ place: "early" \| "late", layer }` | `"late"`: blocks nearest the line's far end. `layer`: the layer lanes cross under on (default: bottom, or top for a bundle on bottom) |
| `"off"` | No swaps: a mismatched order is `LANE_ORDER_MISMATCH` |

The report lists each block in `bundles[i].swaps`: `{ at, line, sections, vias, under, lanes, length }`. `pins: "free"` and one-layer boards don't swap. A lane that crosses under gains two vias, and tscircuit's DRC counts every via as 1.6 mm of length, so a swap can break a bus's `maxLengthSkew` on its own. The router measures the same way. When the stubs can't take up the difference, a swapped bus gets a tuning zone on its longest straight (as `tune: { at: "auto" }` would; `tune: false` turns it off). `bendSkew` is reported for swapped buses too, following each lane through the slots it runs in. The crossing runs cut any pour on the swap layer, so pick `layer` accordingly. Fixtures: SWAP-REV, SWAP-FAR, SWAP-LATE, SWAP-BEND (a reversed bus with bends and a 1 mm skew limit), SWAP-PAIR, SWAP-PAIR-GND, SWAP-GUARD, SWAP-SPLIT, SWAP-SPLIT-RIFFLE, DIRECT-TREE-SWAP, KEYPAD-PLAIN, E12 (`SWAP_NO_ROOM`), E13 (`SWAP_ACROSS_GUARD`).

## Which planner

For a bundle that collects many lines (`entry: "taps"`, `branches`, or `tree`), stage 2 chooses where each line joins the tree. `tree.planner` picks how:

| | `"guides"` (default) | `"search"` |
| --- | --- | --- |
| Tree | the path and branches you drew | grown over a grid; your drawing is only a hint |
| Speed | seconds for 32 lines | seconds to minutes |
| Needs | a guide within `maxUncoupled` of each pad | nothing beyond the end point |
| On failure | `TREE_NO_ROUTE` with a hint (nearest guide, a `maxUncoupled` that works); falls back to search unless set explicitly | `TREE_NO_ROUTE` |
| Vias | no | `vias: "auto"` |

Draw guides when you know the shape you want. Pick `"search"` when you can't. Details below: [`tree: "auto"`](#tree-auto-the-router-finds-the-tree) and [`planner: "guides"`](#planner-guides-the-drawn-tree-is-the-tree).

## Plain bundles

The simplest bundle has no taps: a bus or pair between two pad groups, along a path.

```tsx
import { guidedLanes } from "guided-lanes"

const FADER_Y = -12 // shared with the parts' pcbY, so the path follows them

export default () => (
  <board width="120mm" height="60mm">
    <autoroutingphase
      name="lanes"
      phaseIndex={1}
      algorithmFn={guidedLanes({
        bundles: [
          { bus: "FADERS", path: [{ x: -50, y: FADER_Y }, { x: 20, y: FADER_Y }, { x: 30, y: FADER_Y + 10 }], maxUncoupled: "4mm" },
          { pair: 0, path: [{ x: 40, y: 20 }, { x: 52, y: 20 }] },
        ],
        onReport: (r) => console.log(r), // lengths, skew, local skew, uncoupled lengths, bumps
      })}
    />

    <bus name="FADERS" routingPhaseIndex={1} pcbTraceWidth="0.2mm" connections={["J1.pin1", "J1.pin2", "J1.pin3", "J1.pin4"]} />
    <trace name="DP" from=".J2 > .DP" to=".U1 > .DP" routingPhaseIndex={1} />
    <trace name="DM" from=".J2 > .DM" to=".U1 > .DM" routingPhaseIndex={1} />
    <differentialpair name="USB" positiveConnection="DP" negativeConnection="DM"
      pcbTraceGap="0.15mm" maxLengthSkew="0.635mm" maxUncoupledLength="4mm" />
  </board>
)
```

A pair's traces must carry `routingPhaseIndex`: `<differentialpair>` has no phase prop of its own, and without one the pair doesn't reach the phase.

## Single nets and power nets

A bundle can be one line: a clock, a reset, an enable, routed along a guide with the same rules, planners, relaxing and checks as a bus. Name it as a `trace`:

```tsx
const circuit = new RootCircuit()
const lanes = guidedLanes({ circuit, bundles: [{ trace: "CLK", path: [{ x: -27, y: -1.9 }, { x: -12, y: -1.9 }, { x: -12, y: 6 }, { x: 27, y: 6 }] }] })

<trace name="CLK" from=".U1 > .pin1" to=".U2 > .pin4" routingPhaseIndex={1} thickness="0.25mm" />
```

- **Naming.** tscircuit hands the phase trace ids only (`source_trace_7`), so a `<trace name>` is found through `circuit` in the config. Without it, `trace` takes the routing data's connection name (the error lists them), or put the trace in a `<bus>` of one and name that with `bus`, which works from a board file too ([S1](examples/S1.circuit.tsx), [S2](examples/S2.circuit.tsx)).
- **Width.** The trace's own (`thickness`), else the board's; a different `pcbTraceWidth` in the config is `CONFIG_CONFLICT`. `report.bundles[i].kind` is `"trace"`.
- **Every planner.** A drawn path (relaxed as usual), taps on a drawn guide, `tree` with the guides or search planner, branches: each is tested with one line (`tests/single-net.test.tsx`).

**Power nets.** `tree: { mergeNets: true }` (supported since Phase 4) makes a net with many pads one lane: it taps the guide at the pad nearest it, and every other pad of the net on the bundle's layer is joined to the net's copper at the lane's width (see [Same-net lanes](#planner-guides-the-drawn-tree-is-the-tree)). Route a ground or supply as a single net at its own trace width: one `<trace>` from a pad of the net to where it must go, in the guided phase, and the `<net>` itself on a phase that routes nothing, so tscircuit doesn't route the net again around the joins ([PWR1](examples/PWR1.circuit.tsx): a 0.4 mm ground joining four pads, DRC 0):

```tsx
<autoroutingphase name="gnd" phaseIndex={2} algorithmFn={noRouting} />   {/* routes nothing (examples/lib.tsx) */}
<net name="GND" routingPhaseIndex={2} />
<trace name="GND_LANE" from=".C1 > .pin2" to=".J1 > .pin1" routingPhaseIndex={1} thickness="0.4mm" />
{/* every GND pin's trace to net.GND with routingPhaseIndex={2} */}
// bundle: { trace: "GND_LANE", path, entry: "taps", tree: { planner: "guides", mergeNets: true } }
```

mergeNets needs the guides planner: with it the planner never falls back to the search planner (which has no joins), and `planner: "search"` or `vias: "auto"` beside it is refused. In a bus, a merged net's lane and joins take the bus's width; a wider lane inside a bus waits for mixed widths (Phase 4 O).

## The guide that was used (`report.guides`)

The router changes the guide you draw: relaxing pulls it taut, `path: "auto"` and `tree: "auto"` plan it, snapping shifts an end, a tap tree's trunk slides off keys beside it, negotiation shoves it off another bus, and `around` forks or splits a bus round an obstacle. The report gives back the guide each bundle was actually routed on, as a config entry:

- `report.guides`: one entry per configured bundle, in config order. Pass the list back as `bundles` with `relax: false` and the same copper comes out, with no planning or relaxing (CI checks this on every fixture: `tests/roundtrip-*.test.tsx`).
- `report.bundles[i].guide`: the same entry for the bus that bundle belongs to.

A guide is the entry as you wrote it, with the geometry the router decided put in: `path` (with `layer` on its vertices), `layer`, `branches`, `tapPoints`, `approach`, tap `vias` by line, and `maxUncoupled` when a planner widened it. Planner switches that are done (`tree: "auto"`, `path: "auto"`) are left out. A `tree` with `mergeNets` is kept, as the guides planner, because it joins each net's other pads to the lane. Lines (`parts[].lines`, `order`, `tapPoints`, tap `vias`) are named by a pin they connect, `J5.pin3` when the circuit is known (`circuit` in the config, or `guided-lanes check`), else the pad's port id (`pcb_port_16`): tscircuit's trace ids (`source_trace_7`) change whenever a trace or bus is added or removed, pin names don't. Any of those names, a tscircuit selector (`.J5 > port.pin3`), both ends (`J5.pin3>U2.pin7`) or the trace id is read back. A guide never holds a rule read from the board or a `<GuidedBus>` (width, pitch, clearance, stackup), so writing one back into your source adds no drift from tscircuit.

A bus that `around` forked or split comes back in parts: `{ bus: "H", parts: [{ lines: [...], path: [...] }, ...] }`, each part with its connections in lane order and its own guide. Given in parts, a bus routes each part as drawn, and it stays one bus in the report's match groups.

```ts
// Plan once, write the guide into the source, then edit it as you like.
const lanes = guidedLanes({ bundles: [{ bus: "DATA", path: "auto" }], onReport: (r) => writeFileSync("data.guide.json", JSON.stringify(r.guides, null, 2)) })
```

## Guide quality (`report.bundles[i].quality`)

Every routed bundle is graded on how a designer would judge the guide it was routed on and the copper it got (brief D-021, D-037, src/quality.ts). The grade only measures, except that `path: "auto"` keeps the better graded of the plans it routes.

| Term | Measured as | Good | C when |
| --- | --- | --- | --- |
| `detour` | guide length / the straight 45° distance between its ends | ≤ 1.15 | > 1.4 |
| `copper` | copper / the sum of each line's straight pad-to-pad distance | reported | |
| `bends` | guide turning in 45° steps per 100 mm (a shorter guide counts as 100 mm) | ≤ 4 | > 12, or a straight between two corners shorter than the corner length (`shortStraight`) |
| `escape` | degrees the guide swings round an end's own part before leaving it, worst end | < 90 | ≥ 180 (a wrap round the chip) |
| `courtesy` | mm of line in other pads' escape zones (one pad length in front of each pad, on its layer) or over a part's body on its pads' layer (its own chip's body too, except within 2 mm of its own pads, where inward stubs reach a via row; `quality: { overChip: false }` on the phase stops counting it) | ≤ 1 | > 10 |
| `vias` | via rows: the most vias on one line (`viaCount` is all of them) | ≤ 1 | > 2 |
| `dip` | longest stretch a line runs on another layer before coming back (mm). Under a chip is fine, but the grade falls the longer the dip | ≤ 5 | > 50 |
| `hops` | the routed copper (D-037): the most layer changes on one line within any 15 mm of its copper. A via row down and back is 2 | ≤ 2 | > 3 |
| `hairpins` | the routed copper (D-037): lines whose copper turns 180° or more one way within 10 mm, with straight legs of 2 mm or more into and out of the turn. A tuning meander's loop or a short hook onto a pad doesn't count | 0 | any |
| `viasPerLine` | the routed copper: all vias / lines | reported | |
| `margin` | the fit check's least spare room (`fit.slack`), when it ran | reported | |

**The copper, line by line.** The guide terms judge the guide; `hops`, `hairpins` and `vias` judge what each line ended up with, so a split or swap fallback that weaves lines between layers grades as it looks. `lines` names up to 5 lines with more than 2 vias, more than 2 hops in 15 mm or a hairpin, by pin (`J1.pin3`), worst first, each with its `vias`, `hops`, `hairpins` and `at`, where its first hairpin, or its bunch of layer changes, is. A bus routed in parts is graded per part in the report; the lanes file gives the worst part's grade.

**Trees.** A tap tree is graded per line: `detour` is the median line's copper over the 45° distance between its pads, and `detourWorst` the worst line's. `bends` and `shortStraight` count the trunk and branches, and `escape` is taken at the trunk's end only (the other end is many taps).

`grade` is A when every term is good, C when one is past its bound (listed in `flags`), else B. `score` (0 to 100) ranks bundles within a grade: each term's distance from good to its bound, weighted (detour 3, escape 2, courtesy 2, hairpins 2, dip 1.5, hops 1.5, bends 1, vias 1). `likeness(a, b)` gives the distance between a planned guide and a hand-drawn one (discrete Fréchet, mm), for benchmarks.

## Saved routes and stable output

**Stable output.** The same board and config give byte-identical traces and reports, render after render: no Map-order or float drift (`tests/determinism-*.test.tsx` render every fixture twice and compares the bytes).

**Saved routes.** Every routed bus comes back in `report.saved` (and in the lanes file, see [Checking a board](#checking-a-board-the-lanes-file)) with its routes and a key:

```ts
report.saved.DATA = {
  key: "3f1c…a2.9b0e…41.77d2…0c",   // guide . pads . rules
  routes: [{ connection: ".J1 > port.pin1", route: [{ route_type: "wire", x: -10, y: 2.5, width: 0.2, layer: "top" }, …] }, …],
}
```

The routes are in tscircuit's own saved-path shape (`<autoroutingphase pcbTracePaths>`: a port selector and its wire/via route, in board coordinates). Ports are named as tscircuit's selectors when `circuit` is in the config; without it, by the line's pin name (as guides name lines), which only this router reads back.

Pass them back as the phase's `saved`, by bus name, and every bus whose key still matches is **replayed**: its routes as they were, with no planning, relaxing or tuning. A lanes file's `buses` can be passed as they are:

```ts
const file = JSON.parse(readFileSync("board.lanes.json", "utf8"))
const lanes = guidedLanes({ bundles: guidesOf(file), saved: file.buses })
```

- **The key** is three hashes: the bus's **guide** (the one it was routed on; the entry as you wrote it matches too, `written`), its **pads** (every pad on its nets and every point its connections join: place, size, rotation, layers) and its **rules** (width, pitch, clearances, via sizes, length rules, layer count, impedance widths). The router's version isn't in it: a saved route that still fits is kept across upgrades.
- **Changed.** A bus whose key doesn't match is routed again from its guide, with an info issue `SAVED_STALE` saying which part changed. The new routes and key come back in the report, ready to save.
- **Rechecked.** Everything else on the board may change, so replayed copper is checked as stage 1 checks its own (pads, holes, the board edge, earlier phases' traces, the phase's other buses). Saved copper that no longer fits is routed again from its guide, with the fit check and its ways round, and an info issue `SAVED_CLASH`.
- **Report.** A replayed bus's report has `replayed: true` and is measured from its routes (lane lengths, vias, skew, totals); the planning fields (`relax`, `tree`, `autoPath`, ...) are absent because nothing was planned.
- **Not yet.** `farRow` buses route as a near and a far bus, saved under `DATA~near` and `DATA~far` in `report.saved`; the lanes file doesn't carry them yet.

`saved` replaces `lock` (Phase 4 S), which is gone: the key does what the lock's pad check did, and a changed bus reroutes instead of failing.

**Freezing in tscircuit itself.** With `circuit` in the config, the routes are valid `pcbTracePaths` for the phase, so you can also freeze them natively, with no router in the loop. That has gaps on tscircuit's side today, worth knowing before choosing it (upstream asks):

- tscircuit replays a saved path without checking that its pads are still where they were: a path whose pad moved is stretched to it, silently. Our key catches that and reroutes.
- `pcbTracePaths` must cover every connection in the phase: one stale bus means the whole phase is rerouted or fails. Our `saved` is per bus.
- tscircuit's phase-result cache doesn't run for an `algorithmFn` phase, and its export of a phase's paths fails on some boards (MIXED-4L: "continuous layers").

## How a bundle is routed

1. **Read the problem.** Match the bundle to a bus by its ID (the JSX `name`), or to a pair by index. Then, before any bundle is routed, [check that each one fits its guide](#fit-check).
2. **Clean the path.** Remove duplicate and collinear points (a vertex where the layer changes is kept). Every segment must run at a multiple of 45° (any direction with `geometry: "any-angle"`), and turns sharper than 90° are refused.
3. **Check pad exits, then order the lanes.** Each pad is left along its long axis. Square or round pads use the normal of their pad row; where that row is turned off the 45° grid (a few pins of a two-row header), they leave by the 45° direction nearest it, since such a pad can be left any way. Lanes are sorted across the path; ties (a second row) are broken by distance along it, so nested stubs never cross. The two ends must agree.
4. **Offset.** Lane *i* of *N* sits at dᵢ = (i − (N−1)/2)·p, and neighbouring offset segments join where their lines meet, so the perpendicular pitch is exactly *p*.
5. **Cut corners.** Each 90° bend becomes two 45° turns (any turn θ over 45° becomes two of θ/2). The default centerline cut is c₀ = 0.83·d_max + L_min, so the innermost lane keeps a cut of at least L_min = max(1.5w, 0.2 mm). With `corners: "arc"` each corner is a set of concentric arcs instead ([Corners and angles](#corners-and-angles)).
6. **Check segment lengths.** Every lane segment must be at least L_min, except the chords of an arc corner.
7. **Stubs.** Each pad gets one straight exit and one 45° jog onto its lane. The exit lengthens until the jog clears the other pads at that end (a second row of pins). Stub length counts against the uncoupled limit. A pair fans out to its pads' pitch this way: each line leaves its pad straight and necks in to the coupled pitch. At pads a little wider than the pair (a 0.65 mm micro-USB connector against a 0.375 mm, 90 Ω pair) that jog is shorter than L_min, which a pair's fan-in jog may be; every other segment still meets L_min. **Snapping:** on a drawn direct-entry guide whose end sits a hair off its pads (a guide 0.05 mm off centre, or a lane pitch a little off the pad pitch), some jogs would come out under L_min. Instead of refusing, the router shifts that end's last straight sideways (the bend before it slides along its own segment, so every angle holds) by the jog's size, or enough to make the jog full length, and routes again, at most 16 tries. `report.bundles[i].snapped` gives each end's shift; `snap: false` refuses with `SEGMENT_TOO_SHORT` as before. **Shallow jogs:** where snapping can't clear them (a bus at another pitch than its pads: 0.4 mm lanes from 0.5 mm pads put lanes 0.05 to 0.15 mm off their pads), the router routes once more with those stubs joining their lanes at a shallower angle than 45°, exactly L_min long. Only jogs that would be under L_min change; a bus that routes at 45° never gets here. `report.bundles[i].shallowJogs` lists them (`line (pad)`, an info issue `SHALLOW_JOGS`). Setting the bus's pitch to its pads' keeps every jog at 45°; `snap: false` refuses instead, as before. **Sliding (tap trees):** lanes sit centred on the trunk guide, so keys a millimetre or so beside a trunk drawn through their columns sit inside the band and the lanes passing them are refused. Instead the router slides the trunk sideways, as little as clears those pads (or as lines a key's own lane up with its pad, which then joins end-on, straight out of the pad along the lane), and brings it back onto the drawn line with one 45° jog before its end; branches that end on the moved trunk follow it. It only acts on those refusals, so a bus that routes on its drawn trunk never moves. `report.bundles[i].slid` gives the shift and the trunk routed on (an info issue `SLID`, and the returned guide is the slid one); `slide: false` refuses as before.
8. **Via rows.** Where the path changes layer, every lane drops through its own via ([Changing layer](#changing-layer-via-rows)).
9. **Clearance.** Each lane, on each of its layers, and each via are checked against pads, holes, earlier phases' traces, earlier bundles and the board edge. A lane may touch only its own pads. Candidates come from a spatial index per layer (flatbush), and every violation is found: the error is the first, with the rest on `err.also`.
10. **Tune lengths.** Only when a length rule is broken: see [Length tuning](#length-tuning).
11. **Emit and report.** One trace per connection, plus a report: pad-to-pad skew, skew along the path alone, worst local skew, the skew each bend adds (`bendSkew`), uncoupled length per end, the number of correction bumps, what tuning added (`tuning`, and its zone when one went in), and each lane's vias and each via row (`vias`, `viaRows`).

Pairs whose skew exceeds `maxLengthSkew` get 45° bumps on the shorter trace, pushing away from its partner. The bumps go on the first straight after the bend that caused the skew, within 15 mm of it, and aim for half the limit.

## Changing layer: via rows

A path vertex may name a layer. The bundle changes to it there, and stays on it until a vertex names another; the bundle's `layer` is the first segment's. Every lane drops through its own via, in a row centred on that vertex:

```ts
guidedLanes({
  bundles: [{
    bus: "BUS",
    // top until x = 0, bottom after: J2 sits on the bottom of the board
    path: [{ x: -25, y: 0 }, { x: 0, y: 0, layer: "bottom" }, { x: 25, y: 0 }],
  }],
})
```

- **One row** when the pitch leaves room for a via beside the next (pitch ≥ via pad + via-to-via clearance, and a trace can pass a via at the pitch): the vias sit on the lane lines, square across the bundle.
- **Fanned and staggered** when the pitch is tighter. The lanes fan out with 45° jogs (outermost first) to a wider row pitch, at least the via-to-trace spacing, pass their vias, and fan back in to the exact pitch. If the vias still can't sit side by side at that pitch, they stagger in two or three rows (lane *i* in row *i* mod *r*). Lane order never changes, and the pitch is exact on both layers.
- **Rules from the board** (zero drift): the via pad and hole are the board's minimums (or the bundle's larger `viaDiameter`/`viaHoleDiameter`); via-to-via, hole-to-hole and via-to-trace come from tscircuit's rules. Each via is a through via, checked against everything on every layer.
- **Where it can go.** The vertex must sit on a straight (a change at a corner, or at the path's last point, is `UNSUPPORTED_ANGLE`), with room for the row plus a minimum segment either side on every lane (`SEGMENT_TOO_SHORT` says how much it needs). A layer the board doesn't have, or any change on a one-layer board, is `UNKNOWN_LAYER`; one outside the bus's `pcbAllowedLayers` is `CONFIG_CONFLICT`. The far end's pads must be on the path's last layer (`LAYER_MISMATCH`). In a tap tree, rows may also go before taps and on branches: see [Layer changes in a tap tree](#layer-changes-in-a-tap-tree).
- **Report.** `report.bundles[i].viaRows` gives each row (`at`, `from`, `to`, `rows`, `length`, `halfWidth`, `rowPitch`), and each lane its `vias`. With a stackup, each lane's `viaLength` is its barrels' length, and `skewWithVias` the skew with them added. A lane's `length` stays planar. `skew` is tscircuit's DRC measure, which adds a fixed 1.6 mm per via.
- **Fit check and relax.** The fit check measures each stretch on its own layer and each line of vias on both; the fan-out and fan-in are left to stage 1, as corners are. Relaxing keeps every layer change where it is, holds the straight through the row, and the recheck places the row again.

`placeViaRow(input)` (src/viarow.ts) is the row geometry on its own, for planners and tools. Fixtures: [L1](examples/L1.circuit.tsx) (one row), [L2](examples/L2.circuit.tsx) (8 lanes, two staggered rows), [L3](examples/L3.circuit.tsx) (a pair, barrels in the report), [L4](examples/L4.circuit.tsx) (relaxed around a row).

### Layer changes in a tap tree

In a tree (`entry: "taps"`, with or without `branches`), any line can change layer, before or after its taps. A **guide point** is one of the points of `path` or of a branch in `branches`; one that carries `layer` is where the lanes change layer, and the new layer holds from that point on. The router never picks a change point on a drawn guide: it changes layer exactly where you put `layer`, or refuses with a reason. (With `tree.layers` the planner picks them: see [below](#treelayers-planning-on-two-layers-phase-3).)

```ts
guidedLanes({
  bundles: [{
    bus: "BUS", entry: "taps",
    path: [{ x: -36, y: 0 }, { x: 26, y: 0 }],          // the trunk, on top
    branches: [[
      { x: -36, y: 11, layer: "bottom" },                 // the branch starts on bottom (bottom-side pads)
      { x: -19, y: 11, layer: "top" },                    // its via row, centred here
      { x: -4, y: 11 },
      { x: -4, y: 0 },                                    // merges into the trunk, on top
    ]],
  }],
})
```

- **A row moves the lanes that are there.** At a change, every lane already running on that line drops through its via, in one row (or staggered rows) sized as above. Lanes that join the line after the row (a later tap, or a branch merging after it) join on the new layer and take no via. A tap or merge may not land inside the row (its length plus a minimum segment either side): that is `SEGMENT_TOO_SHORT`, naming the lane.
- **Branches.** A branch's points may name layers. It starts on its first point's layer; one that names none runs on whatever layer its parent has where it merges. A branch must arrive on its parent's layer at the merge (`LAYER_MISMATCH` otherwise): change layer on the branch, before it merges.
- **Taps join on their line's layer there.** A tap's pad must be on the layer its line runs on where it joins. With `vias: "auto"`, a pad on the other layer comes in through one via onto its lane, as for any tap; explicit `vias` chains end on that layer too.
- **Lane swaps** go on the layer the line runs on where the block sits, and cross under on the other one; a row and a swap block never overlap.
- **Via counts.** Lanes that join after a row take fewer vias than lanes that were there before it. When the bus is length- or delay-matched (`maxLengthSkew`, `match: "delay"`), the bundle's `warnings` say which lanes take more, since matched groups usually keep the layer and via count the same on every line (for example, all data lines of a byte lane on one layer). Each lane's `vias` in the report lists them; with a stackup the barrels count in `viaLength` and in delay.
- **Fit check.** A tree whose trunk or branches change layer is checked by stage 1, not the pre-route fit check.

Not covered: changing layer at a corner (rows sit on straights), and ground return vias beside a row when the bundle moves between reference planes on a 4-layer board. Fixtures: [LA1](examples/LA1.circuit.tsx) (trunk row before three taps, one coming in through a tap via), [LA2](examples/LA2.circuit.tsx) (a branch from bottom-side pads with its own row), [LA3](examples/LA3.circuit.tsx) (the same board planned with `tree.layers`), [LA4](examples/LA4.circuit.tsx) (a swap on the bottom branch).

## Length tuning

When the lanes as routed break a length rule, as tscircuit's DRC checks it (pad to pad, planar, plus 1.6 mm for every via), the router lengthens the short lanes in their stubs before giving up. The rules are a bus's `maxLengthSkew`, the `lengthMatchTo` connections routed in earlier phases, and `minLength`/`maxLength` (`targetLength` ± `lengthTolerance` arrives as both), for buses and pairs alike.

- Every lane must land in one window: no lower than the longest lane (or matched connection) less `maxLengthSkew`, nor than `minLength`; no higher than `maxLength`. A lane short of it is tuned to the window's middle, so a lane already in it is never touched, and a route that met the rules is never changed.
- The length goes in as meanders on a straight of the lane's stub (the stretch from the pad to where it joins the bundle), 45° corners only, every segment at least the minimum segment. Fewest meanders first, then the lowest; the start stub, the end stub, then half on each. A longer straight exit can make room for them.
- Each stub, meanders included, stays within the bundle's `maxUncoupled`, and every candidate passes the same clearance checks as the route itself.

Tuning only adds length, so a lane over `maxLength` still fails with `LENGTH_OUT_OF_BOUNDS`, and a skew no stub has room to absorb with `SKEW_EXCEEDED`; the message names the lane tuning couldn't fix and why. Stubs into a header at its own pin pitch rarely have room (the neighbours' jogs sit beside them); tap stubs usually do. [T1](examples/T1.circuit.tsx) is a tapped bus at 1.32 mm skew brought to 0.25 mm under a 0.5 mm limit; [E9](examples/E9.circuit.tsx) is a bend's skew no stub can absorb. `tune: false` on a bundle turns tuning off. `report.bundles[i].tuning` gives the window, the length added per lane, and any shortfall.

### Tuning zones

A bus can also have a tuning zone, for skew its stubs can't absorb (a bend across a wide bus, a header entered straight at its own pitch, a strobe pair that has to go around a hole):

```ts
{ bus: "DATA", path: [...], tune: { at: "auto" } }          // the longest straight every lane runs along
{ bus: "DATA", path: [...], tune: { at: { x: -6, y: -20 } } } // centred there, on that straight
```

On one straight of the guide the bus fans out to a wider pitch, each short lane gets accordion meanders sized to what it lacks, and the bus closes back to its exact pitch. Lanes outside the zone are untouched, so the pitch stays exact everywhere else.

- **Stubs first.** Stub tuning runs first; the zone takes what the stubs couldn't. A bus that meets its rules never gets one, so a zone in the config changes nothing until a rule is broken.
- **Targets from tscircuit only:** `maxLengthSkew`, `lengthMatchTo` (connections routed in earlier phases, or by bundles earlier in this phase's `bundles`, such as a strobe pair) and `minLength`/`maxLength`, measured as the DRC measures them.
- **The fan.** One lane stays put and the others move away from it, each with one 45° jog, the outer lanes jogging first so neighbouring jogs keep the bus's own spacing. The jogs add length too, mostly to the lanes that move farthest. What every lane needs alike (a strobe pair longer than the whole bus) can go in as a block shift: the whole bus jogs sideways and back, which adds the same length to every lane and no skew. The router tries several lanes as the one that stays put, with and without a block shift, and a few meander heights, and keeps the shortest, narrowest zone that fits.
- **Meanders** are 45° bumps, alternating sides, the same height on a lane. Their tops and the gaps between them are at least a trace width plus clearance (or the minimum segment), so a lane's loops keep clearance to each other, and each gap in the fanned-out bus is wide enough for the meanders either side of it. `amplitude` caps their height (default 6 × (width + clearance), at most 2 mm), `spacing` widens the loops, `length` fixes the zone's length.
- **Fit.** The zone's widest stretch goes through the fit check (`checkZoneFit`): one that runs into a pad, hole, trace or the board edge fails with `BUNDLE_DOES_NOT_FIT`, naming what it hit; so does a zone longer than any straight every lane runs along. Then the lanes pass stage 1's own checks.
- **Limits.** Buses on one layer at a time (a bus that changes layer can have its zone between via rows); not split buses or pairs (`TUNE_ZONE_UNSUPPORTED`; a pair has its skew bumps). A zone needs one straight that every lane runs along: on a tap tree, the trunk past the last tap.

`report.bundles[i].tuning.zone` gives where the zone runs, its length and width, and per lane the length added, the meanders and their height. [TZ1](examples/TZ1.circuit.tsx) is a 16-line bus whose 90° bend leaves its inner lanes 11 mm short against a 0.1 mm limit, brought to 0.05 mm; [TZ2](examples/TZ2.circuit.tsx) is the same with `at` given; [TZ3](examples/TZ3.circuit.tsx) is an 8-line bus matched to a strobe pair that goes around a hole; [TZ4](examples/TZ4.circuit.tsx) is TZ1 with stub tuning only (`SKEW_EXCEEDED`).

### Match groups

`report.matchGroups` lists every bus or pair with a length rule as a match group: its members (the lanes, plus its `lengthMatchTo` connections) with their lengths, the rule (`tolerance` for `maxLengthSkew`, `target` for length bounds), the spread, and `pass`. Connections not routed yet are in `unmeasured`. The solver's debug view (`visualize()`) prints one line per group beside its bundle, and the site shows them per board (`matchGroupLine(group)` gives the line: `DATA: pass, spread 0.050 / 0.1 mm (16 members)`).

### Matching by delay

Equal length isn't equal delay once lanes change layer: a trace on an outer layer (microstrip, partly in air) is faster than one buried between planes (stripline), about 5.4 against 7.0 ps/mm on JLCPCB's 4-layer board. A bus that takes one bend on inner1 and the opposite bend on top has its planar skews cancel and its delays not. `match: "delay"` on a bundle matches the lanes by propagation delay instead:

```ts
guidedLanes({
  circuit, // reads the <board fabricatorPreset> stackup; or give `stackup`
  bundles: [{ bus: "DDR", path, match: "delay", maxDelaySkew: "0.5ps" }],
})
```

- Each lane's delay is the sum over its segments of length × the layer's delay per mm, plus each via barrel (its length at √εr / c of the dielectric it passes). It needs a stackup with Dk; without one, `NO_STACKUP_FOR_DELAY`.
- Delay per mm comes from `guidedLanes({ pipeline: { delayPerMm } })`, `(layer, stackup, width) => ps/mm`. The default is the [impedance](#impedance) solver's `delayPerMm`: √εeff / c, with a microstrip's εeff at the lane's width on that layer (stripline's is its Dk). `standInDelayPerMm` is a width-free estimate (√εr / c inside, IPC-2141's √(0.475 εr + 0.67) / c outside) for a quick check.
- `maxDelaySkew` is a time (`"2ps"`, `"0.002ns"`, a bare number is ps). tscircuit has no delay rules, so it is ours alone; left unset, it is `maxLengthSkew` at the bundle's own layer's ps/mm.
- Tuning works as for length (meanders in the stubs), aiming at the delay window: a mm of meander adds the ps/mm of the stub's layer. tscircuit's planar checks (`maxLengthSkew`, min/max length) still run after, as its DRC does, so a delay match that needs more planar skew than `maxLengthSkew` allows fails with `SKEW_EXCEEDED`. Delays out of `maxDelaySkew` after tuning fail with `DELAY_SKEW_EXCEEDED`.
- **Report.** With a stackup that gives Dk, every lane has its `delay` (ps) and the bundle its `delaySkew`, whatever it matches by. With `match: "delay"` the bundle has `match` and `maxDelaySkew`, and `tuning.unit` is `"ps"` (the window and shortfall in ps; each lane's planar `added` and its `delayAdded`). A tuning zone tunes planar length, so its window is `tuning.zone.window`, always in mm.

[DL1](examples/DL1.circuit.tsx) is a 4-lane bus top → inner1 → top on the JLCPCB stackup: matched by length its delays differ by 11.7 ps; matched by delay, its three fast lanes gain 0.6–2.0 mm of meander and land within 0.25 ps.

**Bend skew.** A lane left of the centerline gets shorter at a left turn and longer at a right one, so opposite bends cancel. `report.bundles[i].bendSkew` gives the skew each vertex of the path adds and the running total, measured on the lanes; `bendSkew(turn, offsets)` and `pathBendSkew(path, width)` estimate it before routing. With `tree: { planner: "guides" }` and a `maxLengthSkew`, the planner prefers, for a line that would end more than the limit short of the longest, a way in that evens the lengths.

## Fit check

Before routing anything, the router checks that every bundle fits its drawn guide, as Allegro's spatial feasibility analysis and SimplifyPLANR's what-if runs do. Along each straight of the guide it measures the copper the lanes need (lanes × pitch, plus a trace) against the room beside it: pads and holes on the bundle's layer, earlier phases' traces and vias (with `pcbSpacingToOtherSignals` when declared), and the board outline, each kept its own clearance from tscircuit's rules. A tap bundle's lanes count only from where they have surely joined, so a narrow stretch before the taps is fine.

A bus that doesn't fit is taken round what's in its way (next section). With `around: false` on the bundle, or for anything `around` doesn't cover, it fails with `BUNDLE_DOES_NOT_FIT`, before anything is routed:

```
BUNDLE_DOES_NOT_FIT in bundle "BUS" at path (-25.000, 0.000)–(25.000, 0.000): 8 lanes need 4.4 mm of copper
(0.2 mm traces at 0.6 mm pitch) but near (0.000, 0.000) run into the hole at (0.000, 3.400) and the hole at
(0.000, -3.400); the room there fits 3.4 mm with every clearance kept. 6 lanes fit at this pitch, all 8 fit at
a pitch of 0.457 mm, or split the bundle across two layers
```

When the room is there but off to one side, the message gives the shift instead: `they fit 2.2 mm to the left (looking along the guide): move this stretch of the guide 2.2 mm left`. The same numbers are on the error as `err.fit` (`needs`, `has`, `shift`, `maxLanes`, `maxPitch`, `near`, `blockers`), and `checkFit(srj, bundle)` returns them without routing. A bundle that fits reports its least room to spare as `report.bundles[i].fit.slack` (mm) and where (`fit.at`).

The check is never stricter than routing itself (a fuzz test holds it to that): corners and pad stubs are left to stage 1, which still checks every piece of copper. Bundles with `tree` (the planner draws the tree) or no `path` are skipped, and the report says so. `guidedLanes({ checkFit: false })` turns it off.

### Going round what's in the way (`around`)

Guides stay one simple line: when a bus doesn't fit its guide (a mounting hole in its path, say), the router plans the ways round and routes the cheapest that works, by planned copper (each part's lanes × its guide's length):

- **detour**: the whole bus jogs sideways round it, with 45° jogs, by the smallest shift that clears it;
- **fork**: the lanes split in order and join again past it: 2 parts (the left one goes left, the right one right), or 3 (the middle one through a gap between two things in the way, kept between its neighbours). The parts run on the guide's offsets to their lanes' slots, so away from the obstacle they are one bus at its own pitch. Every split is tried (3-way up to 24 lanes); the cheapest wins.

Along the guide, each cluster of things in the way gets its own jog, so a part comes back between them when there is room. A jog runs on through a layer change (its via row moves with it, kept 2 mm clear of the jog) but not round a bend: what's in the way too near a bend slides that whole stretch sideways instead, its ends moving along the stretches either side so every angle holds. The guide's first and last stretches never slide (their stubs fan in from the pads). A jog shorter than the outer lanes' corner cuts need is made larger, where the room allows.

With `path: "auto"`, the planner forks too (D-042). When it finds no corridor for the whole bus, it plans once more letting the guide run straight through small islands in the way (holes, vias, small parts' pads, chained where no lane fits between them, no wider than the bus): only where the lanes have room to split round them, at extra cost, with no turn or via row there. That guide is then forked round the islands as above. A wall of holes is never an island, so a bus with no gap to go through is still refused. When no three-way fork routes with its outer parts planned first, the middle part is planned first and the outer parts make room where it jogs towards them (D-043), so the lanes can split differently at two things in the way: CROSS-TWO-HOLES (8 | 8 at one hole, 3 | 13 at the next) routes as 3 + 5 + 8. In examples/cross.tsx, CROSS-HOLE-AUTO plans bus H through a 14 mm gap with an M3 hole in it (8 lanes go each side), and CROSS-WALL-AUTO is the same wall with no gap: refused.

Neither happens silently: each is a warning in `report.issues` (`AROUND_DETOUR`, `AROUND_FORK`) that says what was in the way and where, and whose mechanical fix is the guide the bus was routed on, ready to write into the source.

**Sub-buses are opt-in** (`around: "split"`): they are slow (tens of seconds on a big bus) and add vias. With it, when the bus (or the plan picked) still can't be routed (`BUNDLE_DOES_NOT_FIT`, `OBSTACLE_COLLISION` or `SEGMENT_TOO_SHORT`), the last resort splits it into 2, then 3, sub-buses of neighbouring lanes, each on its slots' offset of the guide (or its own `path: "auto"`), routed together. No split leaves lone lines only: at least one sub-bus keeps 2 or more lines (3 lines split 1+2, never 1+1+1; a 2-line bus doesn't split), and the report's `around.together` (and the `AROUND_SPLIT` warning) says what share of the lines stayed in sub-buses (D-030). If nothing routes, the bus's first refusal is the error, with a question: draw a guide, or leave the bus to the autorouter. Without it, a bus refused with one of those codes asks a design question in its error (on `BUNDLE_DOES_NOT_FIT`, as the first option of "How should the bus make room?"): split it into sub-buses (the option's guide has `around: "split"`, one edit), keep it one bus, or leave it to the autorouter. A split changes the bus's shape and adds vias, so it is the designer's call: the fix loop never takes it alone (D-036).

With `around: "split"`, a `path: "auto"` bus also takes this fallback on `AMBIGUOUS_PAD_EXIT`, `UNCOUPLED_TOO_LONG`, `SWAP_NO_ROOM`, `LAYER_MISMATCH` and `TAP_OFF_PATH`, and tries one split before the even ones: by the **pad groups** at its ends (pads chained within 2.5× the end's typical pitch whose long axes run the same way, so a row with a skipped pin stays one group and the two sides of a chip corner are two). Each pair of groups (start group, far group) becomes a sub-bus that plans its own guide; at most 8. When a sub-bus can't route beside its siblings' copper, it is routed first and the rest tried again (once per part) before the next plan. Each part's refusal names it as `B/1`, `B/2`, …. On the 64 multi-drop benchmark buses this takes `path: "auto"` from 0 to 5 passes.

Each part is its own bundle in the report, labelled `<bus>/<part>`, with `around`: `kind`, `of`, `part`, `parts`, the `lines` it carries, the `path` it was routed on and `why`. It covers buses on a direct guide (drawn, or `path: "auto"`) without tree, taps, branches, `layers`, guard lanes, `farRow`, lane swaps or a fixed `order`. **A bus in parts stays one match group.** Its `maxLengthSkew` (and `lengthMatchTo`) holds across all its parts, as tscircuit's DRC checks the bus: when the parts as first routed break it, they are routed again one at a time, longest first, each tuned (stubs, then its tuning zone) with the parts already settled counting as fixed lengths. `report.matchGroups` has one group for the bus, listing its `parts`; if the parts still can't be matched, the bus fails with `SKEW_EXCEEDED`, saying which part couldn't be tuned and why. Delay matching (`match: "delay"`) is still checked per part. `around: false` refuses as drawn. In examples/cross.tsx, CROSS-HOLE forks both buses of CROSS-2L round an M3 hole where they meet, CROSS-HOLE-EDGE takes one bus round a hole at its edge, CROSS-HOLES forks each bus round holes at different points, CROSS-HOLE-PAIR forks bus H three ways round two holes across it, and CROSS-HOLE-MATCH forks a length-matched bus round a hole near its edge and matches its parts as one group.

## Splitting a bus across two layers

A bus too wide for its gap can run broadside: `layers: ["top", "bottom"]` puts half its lanes on each layer along the one guide, so it takes half the width.

```tsx
guidedLanes({ bundles: [{ bus: "DATA", path: [{ x: -26, y: 0 }, { x: 26, y: 0 }], layers: ["top", "bottom"] }] })
```

- **Which lanes.** `split: "halves"` (the default and, for now, the only choice): the first half of the lanes in lane order (the larger half when the count is odd) on `layers[0]`, the rest on `layers[1]`. Each layer keeps the lanes in order.
- **Both halves at the bundle's pitch, centred on the guide.** Near each end the lanes run at full width as usual, out of their stubs; the half whose pads aren't on its layer drops through a via row there (`placeViaRow`, the same rows a guide's layer change uses: one row, or two or three staggered rows when the pitch is under a via plus `viaToVia`); then each half shifts onto the guide as a block with one 45° jog, so every lane keeps its exact pitch through the shift. The half that stays starts its shift only once it clears the other half's vias. A lane whose pad is on its own layer (a through-hole pin) needs no via.
- **Clearance** is checked per layer, and vias against both layers, with the board's via rules (`viaToVia`, `viaToTrace`, via sizes from `minViaPadDiameter` and `minViaHoleDiameter`).
- **Report.** `report.bundles[i].split` lists the lanes on each layer; `viaRows` gives each row (where, the layers, how many staggered rows, the path length it took); each lane has its `layer` and `vias`. With a stackup, each lane's `viaLength` is its via barrels and `skewWithVias` the skew with them added (`skew` is the DRC's measure, 1.6 mm per via).
- **Fit check.** Each half is measured on its own layer, along the stretch where the bus is surely split (away from the ends by an upper bound on stubs, via row and shift); the full-width ends are left to stage 1.
- **Room.** The ends need straight guide for the stubs, the via row and the shift (`|half's offset| + …`) before the first bend; less is `SEGMENT_TOO_SHORT`, saying how much. A staggered row that has to widen the lanes next to the half that stays is refused with `PITCH_TOO_SMALL` and the pitch it needs.
- Buses only, with `entry: "direct"` or `"fanout"` along one guide (not taps or trees). `layer`, if set, must be `layers[0]`; both layers must be on the board and in the `<bus>`'s `pcbAllowedLayers`.

[SPLIT1](examples/SPLIT1.circuit.tsx) is a 16-line bus through a gap between two mounting holes that 9 lanes fit at its pitch: on one layer it fails the fit check ([SPLIT2](examples/SPLIT2.circuit.tsx), whose message suggests the split), split it routes with DRC 0. [SPLIT3](examples/SPLIT3.circuit.tsx) is the same bus on a loosely drawn guide that relaxing pulls taut. The via-row placer can be swapped for experiments with `pipeline: { viaRow }`. When the far connector is wired in another order, the halves aren't the first and last lanes any more: see [Lane swaps](#lane-swaps) (SWAP-SPLIT, SWAP-SPLIT-RIFFLE).

## T ends: leaving a long pin row from its middle (`tee`)

When a bus leaves a header column (or any row of pads wider than the bundle) square from its middle, the usual stubs fan the lines in as a V: each lane leaves its pin and jogs straight into its slot, and the triangle between the fan and the header is board nothing else can use. `tee` joins such an end like a T instead:

```ts
{ bus: "DATA", path: [{ x: -27, y: 0 }, { x: 27, y: 0 }], tee: "start" } // or "end", or true for both ends
```

- **The shape.** The pin on each side of the guide nearest it runs straight in as one of the bundle's middle lanes. The others leave their pins with a short square exit, run along the row close to it (the T's arms) and turn into the bundle beside the middle, nested, each at its own level. Along an arm the lanes taper: the lanes already running step out one pitch, with one 45° jog, just before each new pin joins, so an arm is only as wide as the lanes it carries there. Last, every lane closes onto its lane offset with one 45° jog, and the lane carries on.
- **What it needs.** The pads at that end in one row square to the path, all facing along it, wired in the same order across the row as the lanes; the path's end point at least 0.6 mm (two corner cuts) past the pads' copper; and the arms' corners room to turn between the pins (one pitch plus two minimum segments per pin gap: 0.6 mm lanes fit 2.54 mm pins).
- **When it can't.** An end that can't take a T keeps its usual stubs, and `report.bundles[i].tee.start` (or `.end`) says why; an end that got one lists the lines that run `straight` in. If a T fails a later check, the bundle is routed again without it and `tee.fallback` gives the refusal. Not at a taps start (tapered taps cover that), nor with pairs, lane swaps, guard lanes, split buses, layer changes or fanout exits.

On [TEE-OFF](examples/TEE-OFF.circuit.tsx), a 16-pin 2.54 mm header whose bus leaves from its middle, the V fan blocks 338 mm² beside the header, and beside each pin its copper reaches 7.8 mm out on average. As a T ([TEE](examples/TEE.circuit.tsx)) that is 195 mm² and 4.6 mm, for 3.9% more copper (1051 mm against 1011 mm). [TEE-BOTH](examples/TEE-BOTH.circuit.tsx) makes both ends of a header-to-header bus T's. A bus may change layer in via rows and still take T's ([TEE-VIAS](examples/TEE-VIAS.circuit.tsx)): the via rows need the same room beyond the pads as they do with the usual stubs.

## Two-row connectors: reaching the far row (`farRow`)

A dual-row connector whose pads sit too close to pass a trace between them can't be reached past its near row on one layer. `farRow` routes it as one bus:

```ts
{ bus: "DATA", path: [{ x: -17, y: 0 }, { x: 12, y: 0 }], farRow: true }
// or: farRow: { escape: "outside", viaToPad: "0.2mm", viaDiameter: "0.6mm", viaHoleDiameter: "0.3mm", layer: "bottom" }
```

- **The dip is as short as it can be.** Both rows' lines run side by side on the bundle's layer along the guide. Just before the connector the far row's half drops to the other layer in a via row, slides under the near row's half with one 45° jog, passes under the near row and comes straight back up through an escape via next to its pad. The near row's lines go straight into their pads.
- **`escape`.** `"inside"` (default): the escape vias sit between the two rows, as close to the far pad as the via-to-pad gap allows, and the stub enters the pad from its inner end. When one column of vias doesn't fit the pitch they stagger in columns, nearest the pad first. `"outside"`: the vias sit behind the far row and the stub enters the pad from its outer end. That works however close the rows are, but it needs free board behind the connector.
- **Rules.** The via sizes default to the bundle's vias (the board's smallest), and `viaToPad` to the board's via-to-pad clearance. Raise `viaToPad` for a wider solder-mask dam between pad and via; escape vias next to SMD pads should be tented. `layer` defaults to the other outer layer.
- **Lines.** Each row's lines must sit side by side at the start (lane swaps reorder lines within a row). Rows are told apart along the approach: the lines must end on exactly two rows.
- **Report.** The bus routes as two internal buses, `<bus>~near` and `<bus>~far`, which are two entries in `report.bundles`. A far lane's `length` includes its escape stub, and its `vias` include the escape via.
- **Refusals.** `ROWS_TOO_CLOSE` when the escape vias don't fit between the rows (it suggests `"outside"`). `PITCH_TOO_SMALL` when a via beside the next lane breaks the via clearance. `SEGMENT_TOO_SHORT` when the guide's last straight has no room for the dip. `LANE_ORDER_MISMATCH` when the rows' lines are interleaved at the start. `CONFIG_CONFLICT` with `layers`, taps, trees, `guardLanes` or an explicit `order`.

- **With `path: "auto"`.** The planner plans the guide on the bus's own layer (the dip is the only layer change) and the bus is expanded on it; the two-row part is the end the guide arrives at, so the planned guide is turned round when it starts there. The returned guide is the planned path with `farRow` kept, so it routes the same when passed back. [ROW2-AUTO](examples/ROW2-AUTO.circuit.tsx).

[ROW2-IN](examples/ROW2-IN.circuit.tsx) is a 16-line bus into a 2x8 connector at 0.5 mm pitch whose pads are 0.2 mm apart. Without `farRow` it is refused ([ROW2-PLAIN](examples/ROW2-PLAIN.circuit.tsx)). [ROW2-STAGGER](examples/ROW2-STAGGER.circuit.tsx) uses 0.6 mm escape vias in two staggered columns, [ROW2-OUT](examples/ROW2-OUT.circuit.tsx) uses `escape: "outside"`, and [ROW2-CLOSE](examples/ROW2-CLOSE.circuit.tsx) has rows too close for vias between them.

## Two-row through-hole headers: threading the near row

A through-hole pad is on every layer, so `farRow` can't pass under the near row of a pin header. A person threads the far row's lanes between the near row's pads instead, and so does the router, with no option to set: at a direct end (drawn or `path: "auto"`), a pad whose straight exit runs into a pad within 1.5 mm of its edge gets a lead of its own (src/thread.ts). It jogs 45° out of the pad into the gap beside the pad in its way, runs straight through the gap to just past that row, and joins its lane from there as a corner end's pins do (lanes are ordered by where the leads end).

- **Which gap.** When the pad in the way carries another line of the bus, the side that keeps the two lines in the far end's order (no lane swap between them); otherwise the side towards the guide. A gap takes as many lanes as fit at the bus's width and clearance (two in the 1.04 mm gap of a 2.54 mm header with 1.5 mm pads at 0.15 mm / 0.1 mm); a full gap sends the next lane to the other side.
- **When nothing fits.** If no gap beside the pad takes a lane, the usual stubs are tried and stage 1 refuses (`OBSTACLE_COLLISION`, or `ENTRY_PITCH_TOO_SMALL` when the pad in the way is the bus's). The refusal carries `refusal: { kind: "pad-row", pad, behind, through }`, and its fixes say the pad sits behind another row: `farRow` first as a whole guide where the pads are on one layer, then a breakout, pins on the near row, or a guide from the other side. Sub-buses are not offered: each would meet the same row.

[ROW2-TH](examples/ROW2-TH.circuit.tsx) takes six pins of a 2x4 header (the lower row and the upper row's middle two) with `path: "auto"`: the lower row's four lanes thread the gaps, two to a gap, with no via. [ROW2-TH-TIGHT](examples/ROW2-TH-TIGHT.circuit.tsx) is a 2.0 mm header with 1.7 mm pads, whose 0.3 mm gaps take no lane.

## Guard lanes, reference planes and crosstalk

**Guard lanes.** `guardLanes` puts lanes of a ground net inside a bus, at the bus pitch: beside the outermost lanes (`edges`, default on) and after every `every` lanes. Each guard is routed as a lane of the bundle, from a pad of its net at the start to one at the far end, so it keeps the exact pitch, corners, fit check and relaxation of the signal lanes. `stitch` adds stitching vias along each guard.

```tsx
guidedLanes({ bundles: [{ bus: "DATA", path, guardLanes: { net: "GND", every: 4, stitch: "5mm" } }] })
```

- **Pads.** At each end, a guard takes the pad of its net between the lanes either side of its slot (beyond the outermost lane for an edge guard), the nearest one within reach of the lanes' pads: a connector pinout such as G S S S S G S S S S G gives edge guards and one every 4 lanes. A slot with no such pad is `GUARD_NOT_CONNECTED`. A guard can't end on its own: tscircuit's DRC refuses a trace end that touches nothing, and a via counts only when it joins another trace or pad (a pour doesn't). Put the net in a phase that routes nothing (or one that routes the rest of it) and let the guards be its traces.
- **The net.** The routing data carries net ids (`source_net_0`), not names. With `circuit` in the config, `net: "GND"` is looked up by name (a name the circuit lacks is `GUARD_NOT_CONNECTED`); without it, the guards take the net of the pads in their slots, which must all be one net. A net id works too.
- **Stitching vias** go along each guard's run at pitch, aimed `stitch` apart and moved along the guard to the nearest spot where they keep the board's via rules: `viaToTrace` from other nets' traces on every layer (a through via), `viaToPad`, `viaToVia` and hole to hole from other vias (each other's included), and the board edge. A spot with no room is skipped; `report.bundles[i].guards[k].longestGap` is the longest stretch left without one. Sizes are the board's via minimums (or the bundle's `viaDiameter`). With an unbroken pour of the net on another layer, they tie the guard into the plane. Each via is emitted as a trace of its own on the net, touching the guard.
- **Report.** Guards aren't in `lanes`, `skew` or the length totals, and stub tuning leaves them alone. `report.bundles[i].guards` gives each one's net, pads, slot in the lane order, length and vias.
- Buses with `entry: "direct"` along one guide that stays on one layer, so far (not pairs, taps, trees, split bundles or via rows).

**Reference planes.** Where a lane runs over no copper pour on the layers next to its own (by stack order), it crosses a gap in its reference plane, and the bundle's report warns, with `referencePlane.gaps` (lane, from, to, length, plane). Only `<copperpour unbroken>` reaches a routing phase (tscircuit fills ordinary pours after routing), so a board without one isn't checked; with pours on neither neighbouring layer, `referencePlane.checked` is false and says why. Gaps that other nets' copper will cut in the plane later aren't seen.

**Crosstalk budget.** `maxParallel: { length, spacing }` on the phase config: two lanes of different bundles on one layer may run side by side (within 5° of parallel), `spacing` or closer edge to edge, for at most `length`, summed over the route. `report.crosstalk` lists the pairs over the budget (parallel length, closest gap, where); each bundle involved gets a warning. With `strict: true`, the route is refused with `CROSSTALK_EXCEEDED`. Guard lanes don't count.

[GUARD1](examples/GUARD1.circuit.tsx) is an 8-line bus with GND guards at its edges stitched every 5 mm into a bottom GND pour, [GUARD2](examples/GUARD2.circuit.tsx) adds a guard after every 4 lanes, and [GUARD3](examples/GUARD3.circuit.tsx) runs the bus over a notch in the plane, which the report flags. All route with DRC 0.

## Bundles that meet (negotiation, Phase 4)

Every bundle in a phase routes together, not one by one in the order you list them (`src/negotiate.ts`):

- **A fixed order.** Bundles route costliest first (lines × pad-to-pad length, then by name), so listing them in another order gives the same route. Every fixture with two bundles or more is tested both ways round.
- **Shove.** When a bundle can't route because of one already routed, the cheaper of the two has its guide shoved sideways: each straight of the guide that comes within the lanes' half width plus clearance of the other bundle's lanes moves square to itself, away from them, and its neighbours keep their directions. The path's ends never move. The shoved bundle then runs the whole pipeline again (stage 1, relax, recheck), so a shoved route passes every check an unshoved one does.
- **Local shove.** In a tap bundle, a line whose lane runs into a pad first tries tapping another straight of the guide, nearest first, before any bundle is shoved.
- **Rip-up.** If neither shove routes, the failing bundle routes without the other one, and the other routes again around it (a planned tree replans; a drawn guide may in turn negotiate).
- **`before`.** A bus with `before: ["J1_U1"]` routes ahead of the buses it names, and they plan round it instead of ripping it up: the fix for a small bus boxed in by a wide one. A refusal names the bus whose copper is in its way (`in its way: J1_U1's copper (saved)`), and its first fix is to route first (`before`), together with that bus when it was saved (`together`: leave its saved routes out of the next run) (D-031). It names every bus in the way at once: the refused bus is routed again without the blockers found so far until it routes, so one run settles it; each blocker's crossing stretch is given too, with the option of moving that stretch to the other layer (D-041).
- **Bounded, never worse.** Negotiation takes at most 3 actions per bundle. A failure no other bundle causes isn't negotiated. If negotiation can't route every bundle, the phase routes in config order as it did before, with that order's error, so it never routes fewer lines or has more errors.

`report.bundles[i].negotiation` gives `shoves`, `ripUps` and `tapShoves` for each bundle, `notes` on what each did, and `fallback` when the phase was routed in config order instead. `negotiate: false`, at the top level, routes in config order with each earlier bundle a fixed obstacle, as before.

[NEG1](examples/NEG1.circuit.tsx) has a bus whose guide dips too close to a wider one. Routed in config order with the wide bus first, the dip runs into it; negotiated, the dip is shoved off and the bus then relaxes straight, in either order. [NEG2](examples/NEG2.circuit.tsx) has two buses turning one corner, which used to route differently depending on which was listed first.

## Relaxing the guide (Phase 2)

Relaxing is on by default (`relax: false`, top level or per bundle, turns it off). Each bundle runs route → relax → tune → recheck (`src/pipeline.ts`):

1. **Route.** Stage 1 routes the bundle on its guide, exactly as above. Its failures are the bundle's failures.
2. **Relax.** `relaxTree` ([Relaxation core](docs/NOTES.md)) pulls the guide stage 1 used (the drawn path and branches, or the tree the planner found) taut and smooth on the same side of every obstacle, keeping the lanes' copper its clearance from other nets' pads, holes and traces. The path ends and branch starts stay put.
3. **Tune.** A hook between relax and recheck that may change the config the recheck routes with (nothing by default).
4. **Recheck.** Stage 1 again, on the relaxed guide, so a kept route passes every check stage 1's did.

A relaxed route is kept only if it rechecks cleanly and none of its total length, its bends or its via count rise (a shorter guide that makes two lanes cross needs a swap block, whose vias aren't worth the length). Otherwise the pipeline backs off: it pins the guide's stage-1 corners nearest the failure, then pulls the whole guide back towards stage 1's (stiffness 1, 4, 16), and in the end keeps stage 1's route. Relaxing never makes a routed bundle fail, longer, bendier or add vias. `report.bundles[i].relax` says what happened: `lengthBefore`/`lengthAfter`, `bendsBefore`/`bendsAfter`, `iterations`, `rechecks`, `backedOff`, `kept` (`"relaxed"` or `"stage1"`) and, when stage 1's route was kept, the `reason`.

Options: `relax: { guideStiffness, geometry, maxIterations }`. `guideStiffness` (default 0) pulls the relaxed guide towards the drawn one; `geometry: "45"` snaps it back to 45° runs; `"any-angle"` keeps its angles, and the recheck routes it with `geometry: "any-angle"` ([Corners and angles](#corners-and-angles)); unset, it follows the bundle's own `geometry`; `maxIterations` caps the relaxer (default 200). A bundle's own `relax` wins over the phase's, so `relax: false` on one bundle opts it out.

Tap bundles relax twice if they must. First the points where stage 1 joined each tap line to its lane, dropped square onto the guide, are held in place, so the straights lines tap into stay put and only what lies between taps is pulled taut (`relax.tapsHeld` counts them). If that guide doesn't route, or doesn't move, the guide is relaxed without them. Every relaxed straight is kept at least as long as stage 1's corner cut, so the innermost lane keeps its minimum segment after two 45° turns.

On the fixtures, relaxing shortens bent buses and pairs (G4 228.5 → 204.6 mm, G5 278.8 → 258.8 mm with 8 fewer bends, D2 78.0 → 67.0 mm, D4 95.7 → 86.9 mm), the MATRIX keyboard (994.7 → 960.5 mm), and DIRECT-AUTO-SUGGESTED (1696.7 → 1690.3 mm) and MATRIX-AUTO (572.3 → 571.0 mm) a little. G6's U-turn collapses to the short hop between its pad rows (422.8 → 111.1 mm): relaxing pulls a guide taut, so a detour drawn on purpose needs `guideStiffness` or `relax: false` (the fixtures that show a drawn shape, G5, G6, G12, G14 and D4, set `relax: false`). The other keyboards still keep stage 1's route: their lines tap in at the guide's corners, so the corners can't move without leaving a tap stub too short. `guidedLanes({ pipeline: { relax, tune } })` takes your own relaxer and tune step (`RelaxInput` → `RelaxResult`, as `relaxTree`).

## Design rules

The router routes by tscircuit's rules, never its own: wherever tscircuit has a value (including its defaults when the board leaves one unset), the router uses exactly that value, so a route it accepts passes tscircuit's DRC.

| Rule | From |
| --- | --- |
| Trace to pad, and trace to trace | `<board minTraceToPadEdgeClearance>` (default 0.1 mm; the DRC uses it between traces too) |
| Trace to non-plated hole | `minTraceToHoleEdgeClearance` (0.2 mm) |
| Board edge | the board's outline (or its rectangle), kept `minBoardEdgeClearance` (0.2 mm) clear |
| Vias | `minViaPadDiameter` and `minViaHoleDiameter` (0.3 / 0.2 mm) set every via's size; `minViaEdgeToPadEdgeClearance`, else `minPadEdgeToPadEdgeClearance`, keeps vias off pads |
| Width, skew, allowed and preferred layer | `<bus>`, `<differentialpair>` and `<trace>` props |
| Length bounds (`minLength`, `maxLength`, `targetLength` ± `lengthTolerance`) and `lengthMatchTo` | `<bus>` props (tscircuit sends them); a pair's from `<GuidedPair>`. Short lanes are [tuned in their stubs](#length-tuning), then in a [tuning zone](#tuning-zones) if the bus has one; a lane still out of bounds fails with `LENGTH_OUT_OF_BOUNDS`, and a `lengthMatchTo` skew over `maxLengthSkew` with `SKEW_EXCEEDED` (matched connections routed after this phase are noted in the report, not checked or tuned) |
| Lane pitch, spacing to other signals, impedance target | `<GuidedBus>` / `<GuidedPair>` (tscircuit declares these props but doesn't send them to a routing phase). A target sets the width per layer from the stackup ([impedance](#impedance)) |
| Stackup (layer order, copper and dielectric thickness, Dk) | the board's `pcb_stackup`, which tscircuit writes for a `<board fabricatorPreset>`; read through `circuit`. Else the config's `stackup` ([below](#stackup)) |

A bundle config value that disagrees with tscircuit's is refused with `CONFIG_CONFLICT`, naming both values, rather than silently ignored. Each bundle's report carries the rules it was routed by (`report.bundles[i].rules`), and `boardRules(srj)` returns the phase's rules. A test on every fixture (`tests/fixtures.test.tsx`, "no drift") measures each rule against `@tscircuit/checks` on the same board.

### `<GuidedBus>` and `<GuidedPair>`

Use them in place of `<bus>` and `<differentialpair>`, with the same props plus `phase`, the value `guidedLanes()` returns. They render tscircuit's own element with every prop as given, and hand the props tscircuit drops (`pcbTraceSpacing`, `pcbSpacingToOtherSignals`, `targetImpedance`, `targetDifferentialImpedance`, and a pair's length bounds) to the phase, so each value is written once:

```tsx
import { guidedLanes, GuidedBus, GuidedPair } from "guided-lanes"

const lanes = guidedLanes({ bundles: [{ bus: "DATA", path }, { pair: "USB", path: usbPath }] })

<autoroutingphase name="lanes" phaseIndex={1} algorithmFn={lanes} />
<GuidedBus phase={lanes} name="DATA" routingPhaseIndex={1} pcbTraceWidth="0.2mm" pcbTraceSpacing="0.6mm"
  pcbSpacingToOtherSignals="1mm" connections={["D1", "D2", "D3", "D4"]} />
<GuidedPair phase={lanes} name="USB" positiveConnection="DP" negativeConnection="DM" pcbTraceGap="0.15mm" />
```

`pcbSpacingToOtherSignals` is centre to centre (a length, or a multiple of the wider trace such as `"4w"`). It is checked against earlier phases' traces and earlier bundles, and same-net joins keep it; the tree planners don't yet steer by it, so a route that breaks it fails with `OBSTACLE_COLLISION`. Impedance targets set the width (and a pair's gap) from the [stackup](#impedance). A pair's name matches its bundle's `pair`; with several pairs in a phase, pass `circuit` in the config so the router can tell them apart.

### Stackup

The stackup sizes traces for [impedance targets](#impedance), gives via barrel lengths, and drives [delay matching](#matching-by-delay). tscircuit has one when the `<board>` names a fabricator: `<board layers={4} fabricatorPreset="jlcpcb_standard">` writes JLCPCB's stackup for that layer count and thickness into the Circuit JSON (`pcb_stackup`). The routing data doesn't carry it, so pass `circuit` in the config and the router reads it from there. That is the way to give a board a stackup.

For a board tscircuit has no stackup for (no preset, or a thickness the fabricator doesn't offer), give one in the config, in Circuit JSON's `pcb_stackup` shape, top to bottom. Lengths take units; copper also takes a weight (`"1oz"` is 0.035 mm):

```tsx
guidedLanes({
  bundles,
  circuit,
  stackup: {
    layers: [
      { layer_type: "soldermask", thickness: "15um", relative_permittivity: 3.8 },
      { layer_type: "copper", layer: "top", thickness: "1oz" },
      { layer_type: "dielectric", thickness: "1.5mm", relative_permittivity: 4.5 },
      { layer_type: "copper", layer: "bottom", thickness: "1oz" },
    ],
  },
})
```

Copper must be named `top`, `inner1`, …, `bottom` in order, with a dielectric between each two, and match the board's layer count; a malformed stackup is `INVALID_STACKUP`. When tscircuit has a stackup too, a config one that differs is `CONFIG_CONFLICT`. The stackup in use is in `report.stackup` (with `source: "tscircuit"` or `"config"`, and a warning when its layers add up to far more or less than the `<board>` thickness). `viaBarrelLength(stackup, "top", "inner1")` and `dielectricAround(stackup, "top")` (height and Dk to the neighbouring copper, for microstrip and stripline) query it. `examples/stackup.tsx` prints a 4-layer JLCPCB board's.

### Impedance

A bus with `targetImpedance` (single-ended) or a pair with `targetDifferentialImpedance`, declared on `<GuidedBus>`/`<GuidedPair>`, takes its trace width (and a pair's gap) from the [stackup](#stackup), for each layer it runs on. No width is written anywhere:

```tsx
const lanes = guidedLanes({ bundles: [{ bus: "DATA", path }, { pair: "USB", path: usbPath }], circuit })

<board layers={4} fabricatorPreset="jlcpcb_standard">
  <GuidedBus phase={lanes} name="DATA" routingPhaseIndex={1} targetImpedance="50ohm" pcbTraceSpacing="0.8mm" connections={...} />
  <GuidedPair phase={lanes} name="USB" positiveConnection="DP" negativeConnection="DM" targetDifferentialImpedance="90ohm" />
```

On JLCPCB's 4-layer 1.6 mm build (JLC04161H-3313) that gives 50 Ω at 0.175 mm on top and 0.160 mm on inner1, and a 90 Ω pair at 0.188 mm with a 0.188 mm gap on top (`examples/impedance.tsx`, fixtures IMP1 and IMP2).

- **Formulas** (`src/impedance.ts`, closed form, quasi-static: no dispersion or loss). Each result carries the formula's stated accuracy, used as extra tolerance when a width is checked:

  | Layer | Model | Formula | Stated accuracy |
  | --- | --- | --- | --- |
  | outer, bare | microstrip | Hammerstad–Jensen (1980) with strip thickness | 1 % |
  | outer, under a soldermask the stackup gives (thickness and Dk) | embedded microstrip | Hammerstad–Jensen, εeff moved toward the coated value by 1 − exp(−1.55·c/h) (IPC-2141A) | 5 % |
  | inner | stripline | Wheeler (1978) with thickness; off centre, the two centred striplines in parallel (Cohn) | 1 % centred, 3 % off centre |
  | outer, pair | edge-coupled microstrip | Hammerstad–Jensen even/odd modes | 2 % |
  | inner, pair | edge-coupled stripline | Cohn's even/odd modes (exact at zero thickness) with Wheeler's thickness correction | 3 % centred, 5 % off centre |

  The tests cross-check them against Pozar's worked examples (microstrip 3.7, stripline 3.5) and Steer's coupled microstrip example (within 1–2 %). An inner layer's neighbours count as planes, whatever they carry.
- **Per layer.** The bundle is planned at the widest layer's width, so the pitch stays exact centre to centre and clearance is kept at the wider width; once routed, each wire is narrowed to its own layer's width. A lane that changes layer through a [via row](#changing-layer-via-rows) changes width there. A pair keeps one pitch: its first layer takes tscircuit's `pcbTraceGap` (else gap = width, or the board's minimum width and the gap that fits it), and its other layers solve the width at that pitch.
- **Zero drift.** A width tscircuit sets (`<bus pcbTraceWidth>`, `<trace thickness>`) is kept when it meets the target (± `tolerance`, default 10 %, from a target such as `"50±5ohm"`, plus the formula's accuracy) on every layer; one that doesn't is `CONFIG_CONFLICT`, naming the width the stackup gives. The board's default trace width isn't a width set for the bundle, so a target overrides it. A width under the board's `minTraceWidth` is `IMPEDANCE_UNREACHABLE`, as is a target no width from 0.01 to 20 mm reaches.
- **No stackup.** A target on a board with no stackup (no `fabricatorPreset`, or `circuit` missing from the config, and no config `stackup`), or a dielectric without a Dk, is `NO_STACKUP_FOR_IMPEDANCE`.
- **Report.** `report.bundles[i].impedance` has the target, tolerance and, per layer, width, gap, z0 (and zdiff), εeff, model and accuracy; each lane's `impedance` lists the layers it runs on with the geometry and impedance there. `solveImpedance`, `analyzeImpedance` and `delayPerMm` (ps/mm from εeff) are exported.

### Other nets in the phase

By default every connection in the phase must belong to a bundle, else `UNGUIDED_CONNECTION`. With `unguided: "pass"` the router routes its bundles, then hands the rest (an enable line beside the bus, a power trace across it) to tscircuit's default autorouter, with the lanes as fixed copper (`examples/handoff.tsx`, `bun examples/handoff.tsx`):

```tsx
const lanes = guidedLanes({ bundles: [{ bus: "DATA", path }], unguided: "pass" })

<trace name="EN" from=".J1 > .pin4" to=".J2 > .pin4" routingPhaseIndex={1} />   // in no bundle: routed by the default autorouter
```

The hand-off runs inside this phase because tscircuit gives a phase's connections to no later phase: a connection a custom phase leaves unrouted stays unrouted, even with a default-router phase after it (`probes/p10-handoff.tsx`). It is the same follow-up core runs after its own fanout preset. The autorouter is tscircuit's default solver (`AutoroutingPipelineSolver9_PreloadedTraceGraph`) on this phase's routing data, so it routes by the board's rules as it would without this phase. `report.unguided` lists the connections handed on and those it routed. If it fails, the lanes are kept, the failure is in `report.unguided.error`, and tscircuit flags each trace it didn't route as missing.

Traces you don't tag with the phase's `routingPhaseIndex` never reach it: tscircuit routes them afterwards with its default router, around the lanes.

#### Later phases keep the lanes (`freeze`)

The lanes go out marked fixed (`isFixed`, as tscircuit marks `pcbPath` traces and its own bus-lanes output), so a later default-router phase routes round them and never reroutes them (D-044). Without it, tscircuit's default autorouter (core 0.0.2536) rewrote every one of a phase's traces when it routed the rest: on srj13 example-20, J5_U2 went from 34 vias to 64. `freeze: false` lets the autorouter rework them.

On a dense board the default autorouter can't plan round fixed copper: it treats the room the copper takes as free, then fails on the whole rest of the board. Run the rest through `routeAroundLanes()`: the same solver, with fixed copper handed to it as obstacles.

```tsx
import { guidedLanes, routeAroundLanes } from "guided-lanes"

<board autorouter={{ algorithmFn: routeAroundLanes() }} routeRemaining>
  <autoroutingphase phaseIndex={1} algorithmFn={guidedLanes({ bundles })} />
  {/* … */}
</board>
```

On srj13 example-20 with 9 saved buses, the rest then routes 256 of 367 connections, as many as before freezing, with every bus exactly as routed (frozen without the helper: 61). The rest pays for it: 1,330 vias on the board against 1,004, and twice the time. `unguided: "pass"` hands its lanes over the same way. So the simplest pattern needs no option at all: tag only the bundle's traces. `unguided: "pass"` is for the cases where other traces land in the phase anyway, such as a net with a `routingPhaseIndex`, or a phase that selects its connections.

## Config

| Field | Default | Meaning |
| --- | --- | --- |
| `bus` / `pair` | the phase's only bus or pair | Bus ID (its JSX `name`). Pairs: an index, or a name: the phase's only pair, or found through `circuit` (see [notes](docs/NOTES.md)) |
| `trace` | none | A single guided net: a `<trace name>` (with `circuit`), or the connection's name in the routing data ([Single nets](#single-nets-and-power-nets)) |
| `path` | straight between the pad-group centres | Centerline in absolute board mm, at multiples of 45° (any direction with `geometry: "any-angle"`). `"auto"` plans it around everything in the way (direct entry only, see below) |
| `layer` | the path's first vertex's `layer`, else the bus's `preferredLayer`, else its first allowed layer, else `"top"` | The bundle's (first) layer; one outside the bus's `pcbAllowedLayers` is refused. A path vertex's `layer` changes it there ([via rows](#changing-layer-via-rows)) |
| `layers`, `split` | none, `"halves"` | Buses: run half the lanes on each of two layers along the one guide ([Splitting a bus](#splitting-a-bus-across-two-layers)) |
| `maxUncoupled` | 5 mm | Buses: longest stub per end. Left unset, the guides planner retries at 14, 20 and 30 mm before falling back to search (`report.tree.maxUncoupledUsed` says which); set, it is never widened |
| `order` | `"auto"` | Expected lane order (line names: pins such as `J5.pin3`, or connection names); checked against the pads |
| `swaps` | `"auto"` | Buses: route a far end wired in another order by swapping lanes on the other layer; `{ place, layer }` or `"off"` ([Lane swaps](#lane-swaps)) |
| `cornerLength` | 0.83·d_max + L_min | Centerline cut at each 90° bend (each turn over 45° with `geometry: "any-angle"`) |
| `geometry` | `"45"` | `"any-angle"`: the path may run in any direction ([Corners and angles](#corners-and-angles)) |
| `corners`, `cornerRadius`, `maxChordError` | `"chamfer"`, d_max + max(3w, L_min), 0.01 mm | `"arc"`: corners become concentric arcs of that centerline radius, drawn as chords within `maxChordError` of the true arc |
| `entry` | `"direct"` | `"fanout"` ignores pad shape and starts from the points as given: the exits of a tscircuit `<fanout>` region, on either layer (see [Starting from a fanout](#starting-from-a-fanout)). `"taps"`: see below |
| `branches` | none | Taps only: extra paths, each ending on the main path or another branch, that collect lines and merge into their parent as one block (below) |
| `tree` | none | Taps only: `"auto"` (or options) lets the router find the tree; `path` and `branches` become guides (below) |
| `tee` | `false` | A row of pads wider than the bundle at an end joins like a T instead of a V fan: `"start"`, `"end"` or `true` ([T ends](#t-ends-leaving-a-long-pin-row-from-its-middle-tee)) |
| `taper` | 3 | Taps only: lanes run next to a row of taps and step out before each group of this many taps joins; `false` keeps every lane in its final slot (below) |
| `approach` | none | Taps only: waypoints a start pad's lane follows on the bundle layer before it joins; 90° corners are cut to 45° |
| `vias`, `viaLayer`, `viaDiameter`, `viaHoleDiameter` | none, the other layer, the board's `minViaPadDiameter` and `minViaHoleDiameter` | Taps only: a start pad runs to its via on `viaLayer`, then joins on the bundle layer. `"auto"` lets the router place them (below). Vias smaller than the board's minimums are refused |
| `pcbTraceSpacing` | `"3w"` | Bus pitch. Prefer `<GuidedBus pcbTraceSpacing>` (below); a different value here is refused |
| `pcbTraceWidth`, `pcbTraceGap`, `maxLengthSkew`, `maxUncoupledLength`, `clearance` | from tscircuit | Stopgaps for routing data that lacks the value. Where tscircuit has one, a different value here is refused with `CONFIG_CONFLICT` |
| `circuit` | none | The `RootCircuit`: names traces in errors, finds a named pair when the phase holds several, and reads the board's stackup |
| `match`, `maxDelaySkew` | `"length"`, `maxLengthSkew` at the layer's delay | `"delay"`: match the lanes by propagation delay, within `maxDelaySkew` (a time) ([Matching by delay](#matching-by-delay)) |
| `stackup` | tscircuit's | For a board tscircuit has no stackup for: its layers, top to bottom ([Stackup](#stackup)) |
| `unguided` | `"error"` | Top level, beside `bundles`. `"pass"`: connections in no bundle go to tscircuit's default autorouter after the bundles, instead of `UNGUIDED_CONNECTION` (above) |
| `freeze` | `true` | Top level. Later phases keep this phase's copper as routed (`isFixed`); `false` lets the autorouter rework it. On dense boards, route the rest with `routeAroundLanes()` (above) |
| `relax` | on | Top level or per bundle: relax the guide after stage 1 and keep the relaxed route only if it rechecks clean, shorter or equal, with no more bends or vias ([Relaxing the guide](#relaxing-the-guide-phase-2)) |
| `checkFit` | `true` | Top level, beside `bundles`: check that every bundle fits its guide before routing ([fit check](#fit-check)) |
| `timing` | `false` | Top level: record each stage's time and counts of the router's work in `report.timing` ([Performance](#performance)). Off by default so a board's report stays the same run to run |
| `negotiate` | `true` | Top level: route bundles in a fixed order whatever order they're listed in, and shove or rip up where they meet ([Bundles that meet](#bundles-that-meet-negotiation-phase-4)). `false`: config order, each earlier bundle a fixed obstacle |

Bad config (an unknown `tree.planner`, a negative `maxUncoupled`, `gridStep <= 0`, `rounds < 0`, a path with fewer than two points or a NaN coordinate, a bus with no or repeated connections) raises a `GuidedLanesError` before any routing starts: `CONFIG_INVALID` for an option value the router can't use, `UNKNOWN_BUNDLE` when a bundle names a bus, pair, trace or connection that isn't in the phase (or its bus has no or repeated connections), and `UNSUPPORTED_ANGLE` for a short path.

### Corners and angles

By default the path runs at multiples of 45° and every 90° bend is cut into two 45° turns. Two options loosen that:

```ts
guidedLanes({
  bundles: [{
    bus: "BUS",
    geometry: "any-angle",   // the path may run at 30°, 60°, any direction
    corners: "arc",          // round every corner instead of cutting it
    path: [{ x: -25, y: 0 }, { x: -10, y: 0 }, { x: 10, y: 11.55 }, { x: 25, y: 11.55 }],
  }],
})
```

- **`geometry: "any-angle"`.** Any segment direction is accepted; a turn may still be at most 90° (`UNSUPPORTED_ANGLE`). A turn θ over 45° is cut into two turns of θ/2 by the same `cornerLength` (the innermost lane's cut is c₀ − 2·tan(θ/4)·d_max); turns of 45° or less stay sharp, as on a 45° path. Lanes are offsets of straight segments, so the pitch stays exact. A pad turned off the 45° grid is left along its own axis, and stubs join their lane with one jog at 45° to it. tscircuit's routing checks warn about runs over 5 mm that aren't on the 45° grid (`pcb_trace_style_warning`, a warning, not a DRC error); with any-angle that is what you asked for.
- **`corners: "arc"`.** Every corner of the path becomes an arc of radius `cornerRadius` (default d_max + max(3w, L_min), so the innermost lane's radius is max(3w, L_min)), tangent to both straights. Each lane's arc is concentric with it, so the pitch is exact through the bend, and the length difference between two lanes d apart is about θ·d (π/2·d ≈ 1.57·d at a 90° bend, against 1.66·d for a cut one). Circuit JSON traces have no arcs, so each arc is drawn as equal chords, as many as keep every lane within `maxChordError` (default 0.01 mm) of its true arc. Chords are exempt from the minimum segment length L_min; every straight still has to meet it. A radius that leaves the innermost lane a radius under its own width, or an arc that doesn't fit its straights, is `SEGMENT_TOO_SHORT`. Works with either `geometry`; the report gives `cornerRadius` and counts each arc corner as one bend. Branch corners, and the corner where a branch merges, stay cut. Pair bumps go on the first straight after the arc.

Fixtures: G11 (30° bend), G12 (60° turn, cut into two 30° turns), G13 (90° bend with arcs), G14 (30° S-bend with arcs), D7 (a pair with an arc corner and bumps), E11 (radius too tight).

### Taps: collecting lines along the way

With `entry: "taps"` the start pads don't have to sit together at the path's start. Each one joins the bundle beside where it is: its lane leaves the pad square to the path and makes one 45° jog of about a pitch onto its lane. When its lane runs too close for that (a big through-hole pad beside a tight bus: room for the square exit out of the pad, a minimum segment and the jog is missing), it leaves the pad at 45° straight onto its lane instead, as long as what sticks out of the pad is still a minimum segment. [BIG-PAD-TAPS](examples/BIG-PAD-TAPS.circuit.tsx) taps a 1.7 mm through-hole header with the nearest lane 1.22 mm from the pad centres, which used to be refused with `SEGMENT_TOO_SHORT`. Lanes are ordered by where they join: on each side of the path, the first to join runs farthest out, so no stub ever crosses a lane that is already running. The far end is an ordinary end (a pad group at the path's end).

**Tapered taps.** Beside a row of taps, the lanes run next to the pads and step out as the row goes on, instead of each lane keeping its final slot from its own tap. Before each group of new taps joins on one side, the lanes already running on that side shift out by the group's width in one 45° jog, so the bundle widens as lines join and the stubs stay short. `taper` sets the group: 3 taps per jog by default, `1` jogs before every tap, `false` (or `0`) keeps every lane in its final slot, as before. On [TAPER-OFF](examples/TAPER-OFF.circuit.tsx) (a 16-pin 2.54 mm header column), pin 1's lane runs 9.6 mm out from the pins the whole way up. On [TAPER-3](examples/TAPER-3.circuit.tsx) it runs 1.9 mm out, two lanes in from the pins, and the copper is 2.5% shorter (1342 mm against 1375 mm); the strip the bus blocks beside the header shrinks from 515 to 359 mm². [TAPER-1](examples/TAPER-1.circuit.tsx) is the same header with a jog before every pin. If the tapered lanes fail a later check (a lane brought onto a pad the row runs past), the router leaves out the last group's jog, then the last two, before routing untapered; a jog left out is in `report.bundles[i].taper.skipped`.

- **Where a jog goes.** Each jog ends just before the group's first tap, on the straight the moving lanes tapped. It needs the group's width plus a minimum segment and a short stub jog after the previous tap: 3 lanes at 0.6 mm fit between pins 2.54 mm apart, but not 1.27 mm apart. A tapered tap steps onto its lane at the minimum segment rather than a pitch, to leave that room.
- **What it leaves out.** A jog that doesn't fit (a tap, a bend or a merging branch too near), or that would move a line coming in through a via or approach waypoints, is left out: those lanes keep the group's slots free from their taps on. Each side of a guide tapers on its own. Lanes from a branch don't move once they merge, so a parent's jogs stop at its first merge.
- **Where it's off.** Pairs, split buses, guard lanes, lane swaps, and trees that change layer or take vias are routed untapered (`report.bundles[i].taper.off` says why). If tapered lanes fail any of stage 1's checks, the bundle is routed again untapered and `taper.untapered` gives the refusal.
- **Pitch on a jog.** All lanes jog together, so on the 45° step neighbours sit pitch/√2 apart (0.42 mm at a 0.6 mm pitch), still clear of each other. Straights keep the exact pitch.

`report.bundles[i].taper` lists each jog (`before`: the group's first line; `width`: lines in the group; `moved`: lanes that stepped out) and the jogs it `skipped`, with the reason.

`vias` lets a start pad come from the other layer. Each via belongs to the nearest start pad; the lane runs pad → via on `viaLayer`, changes layer there and joins from the via. Clearance is checked per layer, and copper on a lane's own net (for example the link the next key's column hangs off) is allowed to touch it.

`examples/matrix.tsx` uses both: a 4 × 4 key matrix with rows on the top layer and columns on the bottom, each column coming up through a via above the keyboard. With the MCU below the right edge (`MATRIX`), one bundle collects the columns along the top and the rows down the right edge. With the MCU at the top right (`MATRIX-TR`), the columns and rows arrive from different directions, so each gets its own bundle into its own group of pins.

`vias: "auto"` lets the router decide. A line gets one via when its pad isn't on the bundle layer, or when all of its net's existing copper (earlier phases' traces) runs on the other layer: it stays on its own layer up to the bundle and changes layer only there. The via goes where the line, run straight from its pad, crosses its own lane, and the lane starts at the via: no stub and no jog. This needs a pitch of at least half the via plus half the trace plus the clearance (0.35 mm for the default 0.3 mm via, 0.2 mm traces and a 0.1 mm clearance), else `PITCH_TOO_SMALL`. Lines with `approach` waypoints never get one.

With the MCU level with the gap between the first and second rows (`MATRIX-GAP`), everything is collected in that gap: the columns rise through a via the router places on their column line (`vias: "auto"`), row 1 drops in from above, and rows 2–4 stay on top and come up just right of the keyboard, following `approach` waypoints. A `vias` entry may also be a chain of vias whose runs alternate layers, for a line that has to cross to the other layer and back.

`vias: "far"` crosses the bundle instead. Each start pad runs square across the bundle on `viaLayer`, over its lanes, to a via just past the bundle's far edge, and joins from that side. Joining from the far side mirrors the order the taps join in. So a tap row that would reach the far end reversed, such as a QFP corner wired into a connector, needs no swap block. On [FAR-VIAS-OFF](examples/FAR-VIAS-OFF.circuit.tsx) (`vias: "auto"`), a 10-pin corner reaches J1 reversed and swaps in a 4-section block: 40 vias. On [FAR-VIAS](examples/FAR-VIAS.circuit.tsx) the same bus takes 20 vias, one per line at its tap and one in the via row at J1. A pad needs a straight of the path square to its long axis, and the pads need room on `viaLayer` to cross the bundle.

### Planned guides (`path: "auto"`)

A bus from one connector straight into another needs no drawn guide: `path: "auto"` plans one (`src/autopath.ts`). Each end starts in front of its pads, heading the way the stubs leave them. Between the ends an A* search on a square lattice finds the cheapest octilinear corridor that keeps the bundle's half width plus clearance from other nets' pads, holes and copper and from the board edge. Turns are 45° only and the straight between two turns is at least the bundle's corner length, so no corner needs cutting. The planned guide is in `report.bundles[i].autoPath.path`: pass it back as `path` to edit it. On [AUTO-PATH-OFF](examples/AUTO-PATH-OFF.circuit.tsx) the default straight line runs into the part between the headers; [AUTO-PATH](examples/AUTO-PATH.circuit.tsx) routes around it. When no corridor fits on one layer, the search may change layer: a via-row move drops the whole bundle through a row of vias (the same rows as a guide vertex with `layer`), and the planned guide then carries that vertex. Layers the bundle's pads are not on cost a little more, so the bus comes back as soon as it can. By default the planner uses the top and bottom layers only (no inner layers), or just the bundle's layer when `vias: false`. It searches at a lattice step of a third of the bundle's corner length (0.2–0.5 mm) and retries once at half that step before refusing. [AUTO-PATH-VIAS](examples/AUTO-PATH-VIAS.circuit.tsx) dives under a wall of pads; the srj12 HDMI buses from the tscircuit-autorouter benchmark (samples 007–010, `tests/fixtures/srj12-sample00*.json`) each plan one via row and route with no drawn guide. Each end offers several starts: the average exit of its pads and every other way its pads face, an outward and (when the far end lies across the chip) an inward exit under the chip on the other layer, fitted stubs, and stand-offs of 0, 1 and 2 extra lanes. One search takes all of them as sources and goals at once and picks the cheapest path, where cost is length plus a turn cost per 45° plus a courtesy cost for copper in other parts' pad zones and over chip bodies (the same terms `quality` grades, see Guide quality). When stage 1 refuses because its stubs join the lane past the guide's first bend, it says how much longer that straight must be; the search keeps that end's exit and plans again with a lead at least that long (for every stand-off of that exit). When a route dips far onto a layer neither end's pads are on, the planner also plans with dips costing as much as the length they save, routes that too, and keeps whichever grades better (`quality`). Other refusals ban the start or goal at the end they name and the search runs again on the same field (at most 6 plans, 15 s), alternating between outward and inward exits. A sideways-facing pad's lane must run past it, so the guide starts offset far enough for that. The refused plans are listed in `report.bundles[i].autoPath.tries`; if none routes, the first refusal is thrown. The direct planner takes direct entry at both ends (no fanout); a tap tree is guessed instead, below. A bus with `layers` (split across two layers) is planned too: the corridor holds half the lanes on both layers at once, and stage 1 lays the via row near each end (brief D-034); where no corridor fits the whole bus, the refusal's first fix is `layers`.

`examples/direct.tsx` (`DIRECT-GAP`) wires the same 16 keys directly, one line per switch with no diodes, rows or columns, and collects all 16 in that gap. Row 1 drops in from above, row 2 rises in from below, and rows 3 and 4 run up the free channels between the switch columns (`approach` waypoints). All on the top layer; ground is chained on the bottom.


**Tap trees from nothing.** A bus whose lines all end on one part's row of pads (a connector, a breakout row) and whose other ends sit on several parts (keys, encoders, faders) is a tap tree. With `path: "auto"`, no branches drawn and `entry` unset or `"taps"`, the router guesses the tree the way a designer sketches one (`src/tap-guess.ts`, brief D-045): a trunk out of the row, a run parallel to the row a little over half the bus's width away, then straight spines square off the run down the open channels between the parts (each picked for how many pads it serves for its length; a pad taps the spine beside it), and a short run of its own for any pad left, ending beside it. The guides planner routes that as a drawn tree (`maxUncoupled` left unset widens to 14 mm first, as for any drawn tree). When it can't tap a pad, the next guess gives that pad its own run (at most 6 guesses). The returned guide is the tree it routed on (`path`, `branches`, `tapPoints`): write it into your source and edit it from there. When the guess doesn't route, the refusal's design fix "Start from the guess" carries it as a whole guide; when the row is wired in another order than the guess delivers, "Rewire the row" does too (run `suggestPinOrder(board, guide)` for the wiring). The pin order stays yours: set `tree: { pins: "free" }` only on a stand-in row. A tap bus with no part holding one pad of every line is refused with `AUTO_NO_ROW`. On the mixer (`mixer/p7.tsx`: four channel strips and two key columns, 32 lines to one breakout row) the guess routes 32/32 with no vias in about 3.5 s, in the shape of the hand-drawn tree.
### Corner ends: pins on more than one side of a chip

A direct end whose pads face more than one way (pins on two or more sides of a QFP or QFN, or one pin peeling off round the corner) has no single exit that suits them all. Each pad that doesn't face along the guide then gets its own lead first (`src/corner.ts`), and its stub is built from the lead's end as for any pad: straight, then one 45° jog onto its lane.

- A pad facing 45° off the guide leaves along its exit and turns once onto it.
- A pad facing square to the guide (a side of the chip) leaves along its exit, turns 90° (two 45° turns) and runs along the guide beside the chip.

Each side of the bundle is a chain of its side pins, the one nearest the front first. Each next lead runs a pitch further out than the last, so the leads nest and never cross, and the lanes take the order round the chip. The stubs at a corner end then jog one at a time, each straight lengthened until it clears the stubs already placed and every pad near the end (the chip's other pins too). [CORNER](examples/CORNER.circuit.tsx) has 3 pins on a chip's top side and 2 on its right; [CORNER-PEEL](examples/CORNER-PEEL.circuit.tsx) runs a drawn guide from 5 top pins with one more peeling off round the corner. `path: "auto"` plans from the leads' ends and leaves along the pads' average exit, or, when that gives no valid leads, along the side that faces the other end most.

Which end of a pin is its way out: a long pad leaves along its long axis, from the end that faces the path. A QFP or QFN side pin on the chip's far side would then face into its own chip, so the router checks for the chip's neighbouring sides (pins turned square to it, just past either end of its row and within 4 mm): when they lie ahead and none lie behind, the pin leaves from its other end.

Limits: a pad facing away from the guide (135° or 180°, a chip's far side) refuses with AMBIGUOUS_PAD_EXIT, so an end with pins on three or four sides of a chip needs its pins fanned out first. Parts rotated off the 45° grid also refuse, as do clusters of square pads with no row direction. The leads pass in front of the chip's other pins, so those pins' own escapes are left to later phases. Leaving at 45° instead of straight doesn't change the lane order at a pad row, so it never saves a lane reversal: on a 96-bus sample of the tscircuit-autorouter srj13 boards, 63 of 86 buses need their lanes reordered, and none of them is fixed by a 45° departure.

### Branches: a tree of paths

`branches` turns the path into a tree. Each branch is a polyline whose last point lies on the main path or on another branch (its parent). Pads join whichever path runs nearest them, exactly as above. A branch's lanes then merge into the parent as one block, on the side the branch arrives from, at the parent's pitch: the branch is just one more joiner, placed where it meets its parent. The 90° merge corner is cut to 45° like any other bend. Branches may nest.

A branch that doesn't end on the tree, or that forms a loop, raises `TAP_OFF_PATH`. One that doubles back into its parent (a turn of more than 90°) raises `UNSUPPORTED_ANGLE`. `branches` needs `entry: "taps"`.

`DIRECT-TREE` (`examples/direct.tsx`) rewires `DIRECT-GAP` as a tree: one branch up each channel between switch columns collects that column's rows 2–4, and the four branches merge into the trunk in the gap, where row 1 drops in from above. No `approach` waypoints are needed.

`DIRECT-SKETCH` uses a hand-sketched tree exactly as drawn: the trunk, two runs along the gaps between key rows that turn up a channel, and a climb up the last channel. U1 is wired in the order that tree delivers, and `maxUncoupled` is 12 mm.

`MATRIX-SKETCH` puts the same tree on the key matrix. On top its climbs would cross every row line, so the whole matrix moves to the bottom, diodes too.
- In phase 0 each row hops over the columns it crosses: two vias 3 mm apart, with the top in between.
- The top is left to the bundle. Every line comes up through one via where it leaves for the tree (`vias: "auto"`).
- The bottom ground pour fills around the matrix and through the hops, which leave room for it beside each column.
- Rows 2–4 leave from the diode nearest a climb. The runs under the rows end up unused, because every line has a climb closer.
- The last climb is 4 mm longer than drawn, to reach row 4.

### `tree` options

| Option | Default | Meaning |
| --- | --- | --- |
| `planner` | `"guides"` | `"guides"` takes the drawn guides as the tree (below) and falls back to `"search"` if they cannot carry every line, or when `vias: "auto"` is set; `"search"` grows the tree over a grid |
| `comb` | `true` | Before any grid search, try the comb: the trunk and one straight branch per column of pads, as drawn by hand (below). `false` for the grid search alone |
| `pins` | `"fixed"` | `"fixed"`: the end pads' order is the circuit's; `"free"`: the tree picks the order |
| `merge` | 0.5 | 0–1: how much cheaper a shared run is |
| `guideWeight` | 0.5 | Cost of a run along a guide relative to elsewhere |
| `bendCost` | 2 mm | Cost of a bend, in mm of run |
| `viaCost` | 3 mm | With `vias: "auto"`: what a via costs |
| `gridStep` | 0.5 mm | Planning grid spacing (must be above 0) |
| `rounds` | 4 | Rip-up-and-reroute rounds (0 or more) |
| `thorough` | `true` | Build the tree from several starting orders (farthest first, nearest first, nearest a guide first, and with free pins two seeded shuffles), keep the cheapest, and reroute in reverse build order. Deterministic. `false` for one build, farthest first |
| `runs` | `"square"` | Search planner: `"45"` adds diagonal runs (turns of 45° and 90°, merges at 45° or square); `"square"` keeps runs horizontal and vertical |
| `branchRounds` | 0 | Search planner: rounds of branch rip-up (reroute every line of a branch together, keep it if the tree is cheaper) |
| `mergeNets` | `false` | Guides planner only: same-net pads join one lane, for power nets (below; refused with `planner: "search"` or `vias: "auto"`) |
| `layers` | the bundle's layer | `"all"` or a list of layer names the tree may use (Phase 3, below). Search planner: runs may change layer through a via row. Guides planner: a line may tap a straight on another layer through a via |

### `tree: "auto"`: the router finds the tree

With `tree: "auto"` the drawn `path` and `branches` are only guides. The bundle still ends at the path's last point, arriving along its last straight (which must be horizontal or vertical); everything else is up to the planner, which hands its trunk and branches to the exact routing above.

**The comb comes first** (`src/comb.ts`, `comb: true` by default). It draws the tree a person would: the guide is the trunk, and every group of pads too far from it to tap it gets one straight branch, square to the trunk, beside the group and ending on it; each pad then taps its branch square. In detail:
- Pads whose stub reaches the trunk within `maxUncoupled` tap it directly. The rest are grouped per straight and side by where they sit along it (a column: pads within 2.5 mm, or four pitches, of each other along the straight). A column's branch runs from just past its farthest pad to the trunk, on the side and at the offset nearest the column where its block of lanes clears everything and every pad keeps room for its exit and jog. A group spread along the trunk (a row) gets an L: a run beside the row, then a stem to the trunk.
- If the drawn straight guide's band runs into pads, the trunk moves: first a trunk that stays parallel to the guide but steps sideways with 45° jogs in the gaps between columns (it runs straight past every column, so branches join it square), as near the drawn line as it can; then the nearest clear parallel line on each side, stepping back onto the drawn end past the pads. Drawn branches keep the drawn trunk.
- Each candidate goes to the guides planner below, with stage 1 as the check, and the first that routes is the tree. With fixed pins it must also deliver the pins' order. Otherwise (and with `vias: "auto"`, `layers` or `mergeNets`, which it doesn't plan) the grid search runs as before; `report.tree.attempts` says which (`planner: "comb"`).
- With free pins, a comb whose trunk had to leave the drawn line is checked against the grid search: both trees go through stage 1 and the one with the better routed grade (`quality.score`, see Guide quality) is kept, the comb on a tie. A tree stage 1 refuses loses to one it routes.

On `STAGGER-AUTO` (one half of a column-staggered split keyboard) the comb's trunk follows the stagger between the first two rows and each column gets one branch up: 7 straight branches instead of the grid search's 12 bent ones, planned in under a second instead of 10 s, for 9% more copper (1494 mm against 1375). On `DIRECT-AUTO` it gives one branch down each column and a short one up to each top-row key, for 1680 mm against 1666.

**The grid search** (`src/tree.ts`, or `comb: false`):

- It searches a grid of horizontal and vertical lines through every pad, every guide vertex and the bundle's end (`gridStep`, 0.5 mm). With `runs: "45"` it also steps diagonally, where a grid node lies exactly on the 45° line (see below).
- A line leaves its pad square, then either lands on the tree there or starts a new run that meets the tree square, away from its bends. From there it follows the tree to the end.
- A run carrying n lines costs length × n^(1 − `merge`): sharing is cheaper than running apart, so lines merge early and stay grouped. `merge: 0` is plain shortest paths; the default is 0.5. A run along a guide costs `guideWeight` (0.5) as much; each bend costs `bendCost` (2 mm). A run through another part's pad zone costs 0.5 more per mm, and over a part's body 1 more (the courtesy areas `quality` grades, at half the direct planner's rates).
- A run's width grows with the lines it carries and must clear every obstacle (holes at the hole clearance). A new run may cross the band beside the tree only heading straight for it, and never crosses another line's exit.
- Lines are routed farthest first, then ripped up and rerouted until nothing changes (`rounds`, 4). With `thorough` (the default) the tree is also built nearest first, nearest a guide first and, with free pins, from two seeded shuffles; the cheapest wins, so the result doesn't depend on luck and is the same every run. With fixed pins, nearest a guide goes first (it wins most often), and a later starting order gives up as soon as its tree costs more than 1.1 times the plan already found, while its lines go in or once it is built: fitting a tree to the pins only adds cost. Rip-up rounds can take back more than that tenth, so on some board this may keep a dearer plan than a full run would, never fail one; on the 111 example boards every plan is the same as before, and `STAGGER-AUTO` plans in about 8 s instead of 17. Stage 1 may refuse a fixed-pin tree up to twice per line before the planner gives that tree up. `branchRounds` adds branch rip-up: every line through one branch (and the branches on it) is taken out and rerouted together, farthest first, and kept only if the tree gets cheaper; that moves a shared climb as a whole. A line whose merge or tap ends up on a bend, or too near one, is rerouted. No run passes through the fan between the bundle's end and its pads.
- Before a line is accepted, the planner works out the lane order the tree would give, with the same ordering code as stage 1 (`src/order.ts`). From that order it checks the line's exit and stub at its exact lane offset (`maxUncoupled` included), and that the lines it pushes aside still fit.
- The finished tree is handed to stage 1 as a check. A line stage 1 can't route is moved off its join and the tree settles again, so a plan is only returned once stage 1 accepts it.

**Pins.** By default (`pins: "fixed"`) U1's pins are fixed by the circuit, and the planner fits the tree to them:
1. It builds the cheapest tree. If that already arrives in pin order, it's done.
2. Otherwise it builds again holding the order from the start: lines are placed in pin order, then in reverse.
3. Last, it reroutes the cheapest tree's out-of-order lines.

If no tree fits, you get `LANE_ORDER_MISMATCH`. It names a line that has no place, and gives the order free pins would deliver.

When the pins really are free (an MCU's GPIOs), ask for the cheapest tree's order:

```bash
bun run pin-order DIRECT-AUTO    # prints U1.pin1 L_K8, U1.pin2 L_K12, ...
```

`suggestPinOrder(board, bundle)`, exported by the package, does the same from code (see [Getting the pin order](#getting-the-pin-order); `tools/pin-order.tsx` is the script's wrapper for fixtures). It plans with `pins: "free"`, which skips the order checks, and maps each connection to its trace name and pin. With free pins the plan isn't checked against stage 1 (the pins aren't wired for it yet). Route the board once it's rewired to check it.

The report's `tree` field gives the trunk and branches found. A pad that can't reach the tree raises `TREE_NO_ROUTE`. `approach` isn't supported with it (the planner chooses where each line leaves its pad); `vias: "auto"` is: see below.

`DIRECT-AUTO` (`examples/direct.tsx`) wires the 16 keys from one guide, the straight line through the gap. U1 is wired in a plain order:
1. from pin 1, rows 2–4 column by column, nearest column first;
2. then row 1.

The comb puts a branch beside each switch column that collects rows 2–4, and a short branch up to each row-1 key. The grid search alone (`comb: false`) finds a climb beside each column too, with row 1 dropping straight into the trunk.

`DIRECT-AUTO-SUGGESTED` wires U1 in the order `pin-order` suggests instead. Both wirings get the same comb (1680 mm of copper, 96 bends). The grid search also finds one tree for both (1666 mm, 88 bends) because it tries several starting orders; with a single build it didn't (the plain order's tree was 1694 mm).

**45° runs.** `tree: { runs: "45" }` lets runs go diagonally. Runs turn by 45° or 90° (never sharper), and a run may merge into another at 45° heading on with it, as well as square. Pad exits and taps stay square, and diagonal runs keep away from pads (a diagonal band over a pad would leave it no square tap). A diagonal step must not cross the tree or another line's exit between grid nodes. If a starting order finds no tree with diagonals, that order is planned square. It pays on staggered layouts, where square runs climb in steps: on `STAGGER-45` (`examples/stagger.tsx`, one half of a column-staggered split keyboard, each column ¼ key above the last, planned by the grid search alone) total copper drops from 1524 mm to 1376 mm, bends from 154 to 122 and the worst detour from 3.25 to 1.41, against the same board planned square (`STAGGER-SQUARE`). The comb doesn't use `runs`: its trunk steps at 45° and its branches are square. On the square key grids (`DIRECT-AUTO`, `MATRIX-AUTO`) it finds the same trees and takes two to three times as long, so `"square"` stays the default.

Limits:
- Square runs by default (above); corners are cut to 45° as usual.
- Some routes still detour (the first column's lines in both examples). Route quality is the next step; see `docs/PLAN-tree-v2.md`.

A single path (without branches) collects lines only along itself heading towards its end; it can't merge two arms that meet at a corner. Use branches, or one bundle per direction.

Clearance defaults to the board's `minTraceToPadEdgeClearance`, then `defaultObstacleMargin`, then 0.15 mm.

### `vias: "auto"` with `tree: "auto"`: columns on the other layer

A line whose net already runs on the other layer (a key-matrix column) may start from any point on that copper: it gets a via there and a zero-length exit. The planner picks the site (axis-aligned with the pad, along its own copper, clear of other nets) and charges `viaCost` (default 3 mm) for the via. Rows never change layer. `MATRIX-AUTO` (`examples/matrix.tsx`) is the 4 × 4 matrix with one guide line and no approach points or vias. Limits: one via per line, a column's copper must run straight from its pad, and a line that needs a via but has no site fails with `TREE_NO_ROUTE`.

### `tree.layers`: planning on two layers (Phase 3)

```ts
tree: { layers: "all" }          // or ["top", "bottom"]
```

By default both planners plan on the bundle's layer alone, exactly as before. With `layers`:

- **Search planner.** The grid gets a layer dimension: every node exists once per layer, and obstacles, pads and earlier copper only block the layers they are on (holes and other nets' vias block every layer). Any run may change layer on a straight through a via row (the trunk or a branch, before or after taps, as stage 1 routes them): every line it carries there gets a via, so the planner charges `viaCost` per line, plus the via barrel's length when the stackup is known. That price is how it decides **when** to change layer: only when the cheaper tree goes through a row, for example under a part that blocks the top, or from pads on the bottom up to a trunk on top. The row is sized by `placeViaRow` (`src/viarow.ts`, the same code stage 1 uses: one row, or staggered rows when the pitch is tighter than a via), and its whole footprint must be clear on every layer, off pads (by `viaToPad`) and holes, with a straight before and after it. Nothing joins or taps a run at a via row's centre; a line that joins after a row joins on its new layer. Lines leave their pads on the pad's own layer (any planned layer the pad is on), and the bundle ends on the drawn path's last layer. Guides that name layers turn the search planner's layers on by themselves. 45° runs work per layer. The plan's path and branch vertices carry `layer` (the shared contract: a vertex's layer holds until the next vertex that names another), and a layer change is a vertex at the row's centre.
- **Guides planner.** Guides may name layers per vertex (`path: [{ x, y }, { x, y, layer: "bottom" }, …]`, also without `tree.layers`). A line taps the nearest straight on its pad's layer; a straight on another layer costs a via more (`viaCost`). Taps may land on either side of a layer change; stage 1 refuses one inside a row, and the planner tries the next straight.
- A bundle that uses one layer only is planned exactly as without the option (the tests check this), and single-layer boards don't change.

Limits: two layers is what's tested. [LA3](examples/LA3.circuit.tsx) plans a branch that starts on bottom-side pads and changes up to the top trunk in its own row. `tests/layers-planner.test.ts` routes a three-line tree under a top-only wall end to end (two rows, every lane clear).

### `planner: "guides"`: the drawn tree is the tree

```ts
tree: { planner: "guides" }
```

Nothing is searched. The `path` and `branches` are the tree, and each line takes the nearest guide straight it can reach square (room for its exit and a 45° jog, clear of pads and other lines' stubs, within `maxUncoupled`). When a pad's own neighbours are in the way it takes one bend: out along the guide, then square onto it. Arms nothing taps are dropped.

Then everything follows from the taps: each arm orders its lines by where they tap, and a branch joins its parent as one block (the leading-order rule of stage 1), so the end pins' order is just the trunk's order and `pins: "free"` and fixed pins always agree. Corners are sized by the lanes each part carries. Every tree is routed by stage 1; a tap it refuses moves to another spot, then another straight, and the tree is rebuilt.

When to use it, and the contract: it is much faster (seconds for 32 lines; the search planner takes minutes on that board) and predictable, but it only ever taps guides you drew. A pad with no guide within `maxUncoupled` gives `TREE_NO_ROUTE` naming it: draw a guide nearer the pad or raise `maxUncoupled`. The search planner (`planner: "search"`) invents routes and so needs fewer guides. Guides is the default. If a bus left `maxUncoupled` unset and the default gives `TREE_NO_ROUTE`, guides is retried at 14, 20 and 30 mm (at most three more plans; the first that works is used and reported as `report.tree.maxUncoupledUsed`); an explicit `maxUncoupled` is never widened. If guides still gives `TREE_NO_ROUTE` the bundle is re-planned: the comb first, then the grid search; set `planner: "guides"` explicitly to get the error instead. `report.tree.attempts` lists every planner run in order: `planner`, `maxUncoupled` (guides), `pins: "free"` and `swaps` (`"checked"`, or `"unchecked"` as a last resort) when pins no tree delivers were planned again for lane swaps, and `result` (`"ok"` or the refusal's code).

With `planner: "guides"` set explicitly, a `TREE_NO_ROUTE` ends with a computed hint, also on the error as `err.hint` (`{ pad, nearestGuide: { at, distance }, suggestMaxUncoupled?, exit? }`). For a pad out of reach it names the nearest guide and a `maxUncoupled` (on a 0.5 mm grid) that was checked by re-planning the bundle with it; for a pad that is boxed in it names the pad's nearest clear exit, where a guide would have to pass. For example: `... Hint: pad far's nearest guide is 25.50 mm away at (-10, -20); raising maxUncoupled to 30mm would route it.`

#### Suggesting guides

Don't start from a blank board: `suggestGuides` proposes a guide tree to accept or edit.

```ts
import { formatGuides, suggestGuides } from "guided-lanes"

const g = suggestGuides(srj, { bus: "KEYS", entry: "taps", path: [{ x: -75, y: 20 }, { x: 30, y: 20 }], maxUncoupled: "10mm" })
console.log(formatGuides(g)) // path: [{ x: -72, y: -27.5 }, { x: -72, y: 20 }, { x: 30, y: 20 }], branches: [...],
```

It takes the search planner's tree (pins `"free"` unless `tree.pins` is set), starts each leaf 1 mm past its pad, snaps it to a 0.5 mm grid (`{ snap }`, 0 to turn off) and merges collinear points; the path's end point and last straight stay where they are. Then it plans the tree with the guides planner. A pad the guides planner can't seat gets a guide of its own beside its search route, and a straight stage 1 finds too near a pad is moved 0.5 mm away from it. If the snapped tree never routes, the unsnapped one is tried, then the raw search tree, else `TREE_NO_ROUTE`. The result carries the guides planner's `plan` (its `order` is the order the guides deliver the lanes in) and `notes` (what was added or moved, and whether the end pins need rewiring). `vias: "auto"` is refused: the guides planner places no vias.

The workflow: suggest, paste, edit, route. `bun tools/suggest-guides.tsx DIRECT-AUTO` prints the snippet for a fixture; paste it into the bundle, set `tree: { planner: "guides" }`, move or delete guides as you like, and route.

The mixer boards in `mixer/` are the worked examples (`PLANNER=guides`; see `mixer/problems.tsx`; `MAXU=unset` leaves `maxUncoupled` to the planner's ladder): one strip (p1), two (p5), four (p6), and four plus the key column (p7, 32 lines to one breakout row).

**Same-net lanes (power nets).** With `mergeNets: true`, a connection that has several pads is one lane. It taps at the pad nearest a guide (the next nearest if stage 1 refuses that one), and is routed like any other lane. Then every other pad of the net is joined to the net's copper (the lane, its tap stub, or an earlier join) by a path found on a 45° lattice against the finished layout (`src/joins.ts`): other nets' pads, holes, traces and the routed lanes are obstacles at the bundle's clearance, same-net copper may be touched, and a pad that can't reach the net's copper is a `TREE_NO_ROUTE` naming the net. Joins go around the ends of the guides, so pads on both sides of a guide connect; they never cross a lane. Nets with fewer pads are joined first, so a big net (a ground) finds its way around the small ones. On the mixer board `GNDTRACE=1` routes p7's 37-pad GND this way (33/33 lines, no errors, no DRC), and `GNDTRACE=1 V3TRACE=1` adds 3V3 (34/34). A pad must lie within `maxUncoupled` of a guide for the lane to tap there, so a net whose pads are all far from the guides needs a guide near one of them (p7's 3V3 needs the trunk extended to the fader ends).

## Starting from a fanout

A fine-pitch part (a QFN, a BGA, a 0.5 mm connector) is escaped by tscircuit's own fanout, not by this router. Put the part in a `<fanout>` group (`<breakout>` is the same element); tscircuit routes the region before every phase, and hands the lanes phase each connection starting at the region's exit instead of the pad. Set `entry: "fanout"` on the bundle so it starts from those points (`examples/fanout.tsx`: fixtures F1–F5, and the benchmark board FANOUT-QFN, a 0.4 mm QFN-64 whose 16 escaped lines run on the bottom layer):

```tsx
<fanout name="FO" pcbX={-20} padding="1.5mm" busFanoutDirections={{ BUS: "rightside_center" }}>
  <chip name="U1" footprint={...} />   {/* 8 pads at 0.5 mm */}
</fanout>
<autoroutingphase name="lanes" phaseIndex={1} algorithmFn={guidedLanes({ bundles: [{ bus: "BUS", entry: "fanout", path: [...] }] })} />
{/* traces from .U1 > .pinN to .J2 > .pinN, routingPhaseIndex={1}, and the <bus> (or <GuidedBus>) */}
```

- **Use the group, not a phase preset.** `<autoroutingphase autorouter="fanout">` runs tscircuit's default router straight after the fanout, which routes the bus before the lanes phase sees it.
- **Layer.** The exits are on the layer the fanout ends on (tscircuit puts every exit of one bus on one layer, the top unless `fanoutRoutingLayers` says otherwise; `fanoutRoutingLayers={["bottom"]}` puts them on the bottom, F2). The bundle may run on either layer. Where an exit is on the other layer, its lane changes layer through one via of the board's minimum size (`minViaPadDiameter`, `minViaHoleDiameter`):
  - exits at least a via and its clearance apart (`minViaPadDiameter` + `minPadEdgeToPadEdgeClearance`, and the via to the next exit's trace) take the via on the exit itself, and the whole lane runs on the bundle's layer (FANOUT-QFN: exits 0.4 mm apart, 0.3 mm vias);
  - closer exits keep their stubs on the exit's layer and change layer where each stub joins its lane, at the bundle's pitch; the stubs' straight exits are lengthened until every via clears the other vias and stubs, so the vias stagger along the lanes (F3, F4: exits 0.25 mm apart). This needs a pitch of at least half a via, half a lane and the via clearance (0.325 mm for 0.3 mm vias and 0.15 mm lanes). At a tighter pitch, when every exit is on the other layer, the bus leaves on the exits' layer and changes layer through a [via row](#changing-layer-via-rows) a few mm along its first straight (the guide gets that layer-change vertex; F5), with a report warning; if the row doesn't fit there either, `PITCH_TOO_SMALL` says why.
  - `report.bundles[].lanes[].vias` lists each lane's vias (with their layers). When the fanout itself went to the other layer inside the region (its trace has a via) and the bundle comes back, the report warns that routing the fanout on the bundle's layer saves those vias (F3). A one-layer board can't change layer: `LAYER_MISMATCH` names the exit.
- **Order.** The lanes keep the exits' order along the fanout's edge, which is the order the fanout delivers them in; a far end wired in another order is `LANE_ORDER_MISMATCH`, with the wiring that would fit. Exits on both sides of the bundle's start in an order a stub can't keep (one round the region's corner, behind the bundle, while others face it) are `FANOUT_EXITS_CROSS`, naming the two exits.
- **Width.** tscircuit's fanout escapes at the board's trace width (0.15 mm by default), not the bus's `pcbTraceWidth`, and may space its exits as tightly as that allows (0.25 mm in F1). A bus wider than the gap between two exits can't start there and fails with `OBSTACLE_COLLISION` against the fanout's trace. Keep the bus at the board's width, or give the fanout more room (`padding`).
- **What the router does with the region.** The region's keepout is shrunk so lanes can start on its edge while no centreline enters it (its pads and fanout traces keep their full clearance); a fanout trace counts as copper of the lane it leads into; exits that sit closer than the pitch jog in turn, each lengthening its straight exit until it clears its neighbours; and a jog at an exit may be shorter than the minimum segment, since tscircuit decides where the exit is. The pads at the bundle's other end keep their shapes: each lane leaves its pad along its long axis, as on any bundle.
- **Length.** tscircuit's DRC measures a connection pin to pin, fanout trace included, so the router does too: a lane's `length` (and its `delay` under `match: "delay"`) includes the fanout trace from the pin to its exit, given on its own as `fanoutLength`. `maxLengthSkew`, the length bounds and length tuning all see that total (MIXED-4L's USB pair: the MCU's two fanout traces differ by 0.12 mm, which the pair's stub tuning takes up).

## Partial results and issues

**One bus that can't be routed doesn't blank the phase.** The other bundles are routed, the failed one is left out (tscircuit marks its traces missing), and `report.failed` names it. The phase fails only when nothing routes. `strict: true` in the config gives the old all-or-nothing behaviour: the first failure fails the phase.

**Issues.** `report.issues` lists everything the phase has to say, in one shape for all three severities:

- `error`: the bundle wasn't routed.
- `warning`: it was routed, with a compromise worth a look: a detour, fork or split it wasn't asked for (`AROUND_*`), a reference-plane gap, crosstalk.
- `info`: it was routed and something changed that needs no action: an end snapped onto its pads, relaxing kept the guide as routed.

```ts
{ id: "H-1", severity: "error", code: "BUNDLE_DOES_NOT_FIT", bus: "H", at: "path (-40, 0)–(40, 0)", what: "16 lanes need 9.2 mm …",
  fixes: [{ kind: "mechanical", why: "let the router go round what's in the way (around) …", guide: { bus: "H", around: true, path: [ … ] } },
          { kind: "design", question: "The lanes don't fit beside this stretch. How should the bus make room?", options: [ … ] }] }
```

A **mechanical** fix is the bus's whole replacement guide: swap it in for the bus's entry and route again. A **design** fix is a question with options, for the user to decide. Some options carry a guide. Fixes aren't tried before they're offered: the next run checks them. A bus that went round something gets a warning whose mechanical fix is the guide it was routed on, so accepting it writes the way round into the source. `AMBIGUOUS_PAD_EXIT` asks about pin assignment first (pins on one side, in lane order), then a `<breakout>` before this phase, then `entry: "fanout"`. `UNCOUPLED_TOO_LONG` asks whether to allow longer stubs: its first option's guide sets `maxUncoupled` to the longest stub's length, rounded up to 0.5 mm (a header whose bus pins sit in two rows, `autoPathRowsBoard` in examples/auto-path.tsx, routes straight with 7 mm stubs). It is a question, not a mechanical fix: how far lanes may run apart is the designer's signal-integrity call.

**In circuit JSON.** Only an error's message reaches circuit JSON, so every message ends with a short tag naming its issue: `[guided-lanes:v1 H-1 BUNDLE_DOES_NOT_FIT]`. When the phase routes with some bundles left out, it completes, so tscircuit records only the missing traces. With `circuit` in the config, each left-out bundle's error is also written as a `pcb_autorouting_error` with its tag. Warnings and notes stay in the report, because tscircuit has no way for a routing phase to return them (an upstream ask).

## Checking a board: the lanes file

```sh
bunx guided-lanes check board.tsx            # writes board.lanes.json beside it
bunx guided-lanes check board.tsx --json     # also prints the file
bunx guided-lanes check board.tsx --candidates 0   # no runners-up (one route per bus)
```

`check` renders the board (its default export: a component or an element) and writes one file with everything an agent needs after a run, one entry per bus, pair or trace:

```json
{ "version": 1,
  "buses": {
    "H": { "status": "failed", "guide": { "bus": "H", "around": false, "path": [ … ] },
           "issues": [ { "id": "H-1", "severity": "error", "code": "BUNDLE_DOES_NOT_FIT", "fixes": [ … ] } ] },
    "V": { "status": "routed", "guide": { … }, "issues": [] } } }
```

- `status`: `routed`, `failed`, or `skipped` (the phase failed as a whole before reaching it).
- `guide`: the guide it was routed on (`report.guides`), or its entry as written when it failed. `guidesOf(file)` gives them back as a phase's `bundles`.
- `quality` (routed buses): the guide's grade (see [Guide quality](#guide-quality-reportbundlesiquality)).
- `candidates` (`path: "auto"` buses): up to 2 runners-up, other guides the planner found that also route, each `{ guide, quality }`, best grade first. The router keeps its own pick in `guide`; to route on a runner-up instead, put its `guide` there. `check` prints each one's grade and says when it grades higher than the guide. They cost a route each, so only `check` asks for them; a phase can too with `candidates: n` (they come back in `report.bundles[i].candidates`).
- `candidates` and `tried` (refused buses, design time): the other ways to route the bus that `check` tried against the rest of the phase: two layers (`layers`), the planner's guide for a drawn one, the other layer, sub-buses (`around: "split"`). Each candidate routed and says `what` it changes, with its grade, best first; put its `guide` in the bus's entry to take it. Each `tried` entry was refused too, with its refusal. A phase gets them as `report.options` (by bus) when it sets `candidates`.
- `issues`: as in the report, each with its fixes. Issues about the phase as a whole (connections in no bundle) are under `phase`.
- `key`, `routes` (routed buses): its saved routes and the key they replay under (see [Saved routes](#saved-routes-and-stable-output)). Pass the file's `buses` back as the phase's `saved`.

The exit code is 1 when any bus isn't routed. The file's JSON Schema is [schema/lanes-file.schema.json](schema/lanes-file.schema.json), generated from the types in src/lanes-file.ts (`bun run schema`; a test fails when it is out of date). A board with several guided-lanes phases names each with `name` in its config, and each entry carries its `phase`.

**The fix loop.** An agent reads the file, swaps each failed bus's guide for a mechanical fix, routes again and repeats; a design fix goes to the user. tests/lanes-file.test.tsx runs that loop on CROSS-HOLE-EDGE: one round of mechanical fixes routes every bus.

## Errors

The router never returns a partial bundle. Each error names the bundle, where it failed, and a fix; tscircuit shows it as an autorouting error.

`UNKNOWN_BUNDLE`, `CONFIG_INVALID`, `UNGUIDED_CONNECTION`, `UNSUPPORTED_ANGLE`, `LANE_ORDER_MISMATCH`, `SWAP_NO_ROOM`, `SWAP_ACROSS_GUARD`, `MULTI_DROP_NET`, `SEGMENT_TOO_SHORT`, `AMBIGUOUS_PAD_EXIT`, `ENTRY_PITCH_TOO_SMALL`, `PITCH_TOO_SMALL`, `LAYER_MISMATCH`, `MISSING_PAIR_GAP`, `UNCOUPLED_TOO_LONG`, `BUNDLE_DOES_NOT_FIT`, `OBSTACLE_COLLISION`, `SKEW_EXCEEDED`, `SKEW_UNCORRECTABLE`, `PAIR_POLARITY_SWAP`, `TAP_OFF_PATH`, `CONFIG_CONFLICT`, `LENGTH_OUT_OF_BOUNDS`, `INVALID_STACKUP`, `UNKNOWN_LAYER`, `FANOUT_EXITS_CROSS`, `NO_STACKUP_FOR_IMPEDANCE`, `IMPEDANCE_UNREACHABLE`, `NO_STACKUP_FOR_DELAY`, `DELAY_SKEW_EXCEEDED`, `TUNE_ZONE_UNSUPPORTED`, `GUARD_NOT_CONNECTED`, `CROSSTALK_EXCEEDED`.

## Limits

- A bundle changes layer only through a via row on a straight of its trunk or a branch ([via rows](#changing-layer-via-rows), [in a tap tree](#layer-changes-in-a-tap-tree)), a tap via, or a via of its own at a fanout exit on the other layer ([Starting from a fanout](#starting-from-a-fanout)); with `tree.layers` the search planner may place rows itself. Rows add no ground return vias.
- A split bus (`layers`) changes layer only near its ends, in its via rows, and splits in halves only (no alternating lanes), along one guide (no taps or trees).
- `farRow` handles two rows at the far end only (with `path: "auto"`, the end the planned guide arrives at), on direct buses along one guide, with each row's lines side by side at the start (no interleaved pinouts yet). Each row is matched on its own: the far row's lines are longer than the near row's by the dip, and a bus `maxLengthSkew` isn't checked across the two rows. With `escape: "outside"` and staggered vias, the far row's lines differ by two via columns.
- A tuning zone needs one straight that every lane runs along, on one layer; split buses and pairs don't take one. Its meanders are the same height on a lane, and the bus fans out to one side of the lane that stays put (no tuning in the corners or on a tap's branch).
- Guard lanes run on direct buses along one guide on one layer; their pads must sit in their slots at both ends. The reference-plane check sees only unbroken pours. Lanes of one bundle share a width on each layer (it may differ between layers, for [impedance](#impedance)); a lane's width follows its layer only where the bundle has an impedance target.
- Impedance is closed form and quasi-static (no dispersion, loss or roughness); a pair's coupling to the bus's other lanes and to other bundles isn't counted, and an inner layer's neighbours are taken as planes.
- Paths are absolute board coordinates, given in the bundle config; port-relative waypoints on `<GuidedBus>` are future work.

## Development

**Branches.** Work lands on `dev`: open pull requests against `dev`, not `main`. A release is a pull request from `dev` into `main`, opened when the maintainer decides to release; `main` (the default branch) only changes that way, and the documentation site deploys from it. CI runs on every pull request and on pushes to `main` and `dev`; the nightly run tests `dev`.

```bash
bun install
bun run test         # the quick suite, about 50 s on 4 cores (bun test --parallel): geometry, validation, planners, every spec fixture rendered in tscircuit with DRC
bun run test:all     # every test, about 8 minutes on 4 cores (SLOW=1 bun test --parallel): adds the fuzz runs, the mixer boards and the auto-planned keyboards
bun run typecheck
bun run render       # renders every fixture to snapshots/*.svg and screenshots/fixtures/*.png
bun scripts/plan-overlay.tsx DIRECT-AUTO out.png   # one fixture, with its guides, planned tree and tap points drawn on top
bun run build
bun run site         # the documentation site (site/dist); slow the first time
bun run bench        # the benchmark: every board against tscircuit's default router, with each phase's gate
bun run perf         # the perf bench: router time per stage, work counts and an output check for the slowest boards
```

### Performance

`bun run perf` renders each board in [`PERF_BOARDS`](scripts/perf/perf.ts) (or the ids you name, or `--all`) in its own process, three times (`--runs n`), and prints the median router time with the stages that took it and a fingerprint of the output (traces, errors and the report). Each board gets a fresh process because one that has rendered many boards runs later ones slower (LA3: 0.9 s alone, much slower after a hundred others). It writes `bench/perf-latest.json`; `--baseline` writes the committed [`bench/perf-baseline.json`](bench/perf-baseline.json).

`bun run perf --compare` measures and compares with that baseline. It fails when a board's output changes, when a board starts failing, or when a work counter rises; `--time-gate` also fails a board more than 1.5× (`--ratio`) and 200 ms (`--min-ms`) slower, for runs on the machine that wrote the baseline. A change meant to alter routes passes `--expect-route-change` and records a new baseline. CI runs `--compare --runs 1` on every pull request, on the Bun version the baseline records, and shows the table in the job summary; time is shown there, not gated, since runners differ from the machine that wrote the baseline. The fingerprint rounds numbers to 1e-6 mm, and on another Bun version a changed fingerprint is a warning, not a failure: the last bits of a float can differ between versions.

`bun run perf --profile <id>` writes a CPU profile of one board to `bench/profiles/` (and a text summary, Bun's `--cpu-prof-md`), then sums it by router stage and lists the functions with the most self time ([`scripts/perf/agg.ts`](scripts/perf/agg.ts)). The `.cpuprofile` opens as a flame graph in Chrome DevTools (Performance, Load profile) or at speedscope.app. `--heap` adds a heap profile. Nothing needs installing: Bun writes both.

The stage times come from `timing: true` (`src/perf.ts`): `report.timing` holds the phase's time, exclusive time per stage (fit, plan, stage1, relax, recheck, tune, swaps, negotiation, checks, handoff, other), work counters (searches, failed searches, candidate checks, stage-1 checks from the planner, via rows sized, tuning checks) and each planner seed's time and outcome. `handoff` is tscircuit's autorouter on the nets left to it (`unguided: "pass"`), so it isn't ours.

Renders in the tests, probes, site and benchmark set `schematicDisabled` on the `RootCircuit`: tscircuit's schematic trace solver was 57 of 130 s over every fixture (26 of 27 s on CROSS-2L) and changes nothing on the PCB. `suggestPinOrder` does the same for its capture render.

### Benchmark

`bun run bench` renders the same boards as the site (cached in `site/.cache`, so a second run is quick), measures the benchmark boards (mixer p1–p7, the DIRECT and MATRIX keyboards, STAGGER-AUTO, F1, F2, FANOUT-QFN, the hand-off board and the crossing-buses board CROSS-2L) against tscircuit's default router, and prints each phase's gate: completion, DRC, length ratio to the default router, worst-line detour, bends and runtime. It writes `bench/latest.json`; `--baseline` also writes [`bench/baseline.json`](bench/baseline.json), the committed baseline with the tscircuit versions it was measured on, and `--gate <phase>` exits 1 unless that phase's gate passes. The nightly run uses `--gate 1`; the site's Benchmark page shows the latest numbers next to the baseline.

Gate 3 (Layers) adds the crossing-buses board [`examples/cross.tsx`](examples/cross.tsx) (`CROSS-2L`): two 16-line buses cross on a 2-layer board, and bus V's guide names a layer on two vertices (`{ x, y, layer: "bottom" }` before bus H, `layer: "top"` after it), so it drops under bus H through one via row and comes back up through another. `--gate 3` passes when every benchmark board and `CROSS-2L` complete with DRC 0 and no bundle places more via rows than its guide has layer changes. The table shows each board's vias and, where a bundle changes layer, via rows over layer changes. Gate 3 passed on 7 December 2026 (every board DRC 0; `CROSS-2L` 32/32 lines, 2 via rows for 2 layer changes, 0.98× the default router's length); the baseline in `bench/baseline.json` is from that run. `CROSS-2L-AUTO` (the same board with `tree: "auto"`) isn't benched: a header-to-header bus isn't a tap tree, so the search planner can't plan it yet.

Gate 4 (Signal integrity and coexistence) adds two boards, both on JLCPCB's 4-layer stackup (`fabricatorPreset`): [`examples/mem32.tsx`](examples/mem32.tsx) (`MEM32`), a 32-line data bus and its strobe pair in one 0.1 mm match group (`maxLengthSkew` with `lengthMatchTo`), routed top → inner1 → top along one guide; and [`examples/usb-eth.tsx`](examples/usb-eth.tsx) (`USB-ETH-4L`), USB 2.0 (90 Ω) and Ethernet (100 Ω) pairs, each length-matched, whose widths and gaps come from the stackup. `--gate 4` passes when both complete with DRC 0, every match group the router reports passes, and every lane with an impedance target has the width and gap the stackup gives for it. Both are in the table above and on the site, and `bun run bench` lists their match groups and impedance after the table. The impedance check solves each target under the board's own minimum trace width, as the router does: USB-ETH-4L's 100 Ω pairs would need traces under JLCPCB's 0.15 mm at gap = width, so they run at 0.15 mm with the 0.266 mm gap that gives 100 Ω under the stackup's soldermask. Gate 4 passed on 7 Dec 2026 (Phase 4 U).

**tscircuit's bus-lanes-solver benchmark.** [`scripts/bus-lanes-adapter.ts`](scripts/bus-lanes-adapter.ts) runs our router under tscircuit's [bus-lanes-solver](https://github.com/tscircuit/bus-lanes-solver) harness: clone that repo, `bun install`, then `./benchmark.sh --output baseline.json` for their solver and `./benchmark.sh --solver /path/to/scripts/bus-lanes-adapter.ts --output guided.json` for ours, on the same 11 cases (an AM3352 SoC and a DDR3 RAM in four placements and several layer sets, 47 signals, two byte buses, three pairs, fixed power dogbones). The adapter exports `BusLanesPipelineSolver`; each bus gets `path: "auto"`, then a tree on a straight guide between its two chips (`tree.runs: "45"`, then the default runs), and connections in no declared bus route as one extra bus. On 17 Dec 2026 their solver routed 10/11 (it timed out on the inner1-only case at 30 min) and ours 0/11: every signal ends on a ball inside a 0.8 mm BGA, which has no row to leave along (AMBIGUOUS_PAD_EXIT; the tree finds no way out, TREE_NO_ROUTE). A BGA escape step would have to come first.

CI runs typecheck, build and the quick suite (in two shards) on every pull request and every push to `dev` or `main`, and builds the site on pushes to `dev` and on release PRs; the Pages deploy reuses that build. `test:all` runs nightly in two shards and on demand (`.github/workflows/nightly.yml`), and before a release. Both suites start the slowest files first from `tests/timings.json`; refresh it with `bun run test --update-timings` after adding a slow test file. A slow test is marked with `slowTest` / `slowDescribe` from `tests/helpers/slow.ts`, which skip unless `SLOW=1`.

`examples/fixtures.tsx` defines every fixture from the spec (G1–G10, E1–E10, D1–D6, I1–I3), plus the fanout boards F1–F5 and FANOUT-QFN (`examples/fanout.tsx`, checked in `tests/fanout.test.tsx`), FIT1 for the fit check, and the crossing-buses board CROSS-2L (`examples/cross.tsx`, checked in `tests/cross.test.tsx`); the Phase 4 gate boards MEM32 and USB-ETH-4L (`examples/mem32.tsx`, `examples/usb-eth.tsx`, checked in `tests/phase4.test.tsx`) are in `allFixtures` through `examples/phase4.tsx`. The showcase board MIXED-4L (`examples/showcase.tsx`, checked in `tests/showcase.test.tsx`) puts the Phase 4 features together on one realistic 4-layer board: a delay-matched QSPI bus from a QFN-64 `<fanout>` with a tuning zone, a 90 Ω USB pair, GND guard lanes on an ADC's inputs, a 3V3 lane with `mergeNets`, and SWD, crystal, VBUS and ground vias left to the default router (`unguided: "pass"`), DRC 0. Each also has its own `examples/<id>.circuit.tsx`. E8 needs a multi-pad connection that tscircuit doesn't currently produce, so it is tested on hand-built routing data in `tests/srj.test.ts`. Snapshots are rendered with `circuit-to-svg`, which produces the same PCB view as `tsci snapshot`.

**The site's examples.** The gallery (`scripts/site/entries.ts`) shows a few realistic boards first (`SHOWCASE`), then one or two boards per feature, then four error boards and a table of every error code. Every other fixture is unlisted: each site build still routes it with guided-lanes (gate 1 checks every fixture), and the gallery's "All test fixtures" table lists it with links to its pictures, but it skips tscircuit's default router unless the features page or the benchmark compares it (`DEFAULT_RENDER_ALSO`). Adding a fixture to `allFixtures` doesn't put it in the gallery: add it to a family in `catalogGroups`, and to a gallery group only if it shows something no gallery board does. `tests/site-entries.test.ts` checks that every fixture is in the catalog and that every board the features page or the benchmark compares renders with the default router. The relaxing pair RELAX-OFF and RELAX-ON (`examples/relax.tsx`) is the same hand-drawn guide with `relax: false` and with relaxing on.

## Notes and license

What tscircuit core gives a routing phase (M0 findings) and where this package departs from the original spec are in [docs/NOTES.md](docs/NOTES.md); the tree-planner roadmap is in [docs/PLAN-tree-v2.md](docs/PLAN-tree-v2.md), and how the relaxation core (`relaxTree`, Phase 2) pulls a route taut is in [its notes](docs/NOTES.md#relaxation-core-w2-srcrelaxts). MIT, see [LICENSE](LICENSE).

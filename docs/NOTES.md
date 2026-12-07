# Notes on the spec

Background for contributors: what tscircuit core hands a routing phase, and where this package departs from the original spec.

## M0 findings (tscircuit core 0.0.2506, props 0.0.748)

Probe scripts are in `probes/`. `bun run m0` reruns the `bus_lanes` baseline.

| Question | Answer |
| --- | --- |
| Bus ID equals its JSX `name`? | Yes: `busId` and `name` both carry it |
| Bus width and skew reach the router? | `traceWidth` and `maxLengthSkew`: yes. `pcbTraceSpacing`: **no** |
| Pair data | `traceGap`, `maxUncoupledLength` and `lengthTolerance` (its `maxLengthSkew`): yes. **No pair name**, so pairs are picked by index |
| Pair reaches the phase | Only if its traces carry `routingPhaseIndex` |
| Separately declared traces on one net | Arrive as separate connections |
| Traces joined through `net.X` | Don't reach a custom phase at all, so a multi-pad lane can't be produced from a board today |
| Port selectors (`port_selector`) | Field exists, but was empty in every probe |
| Through-hole pads | End point reports `top`; the obstacle lists `top` and `bottom` |
| Earlier phases' copper | Arrives in `traces`, not `obstacles`; the router treats it as obstacles |
| A phase's unrouted connections | Go to no later phase: core assigns each trace to one phase, and a connection that phase leaves unrouted ends as `pcb_trace_missing_error`, even with a default-router phase after it (`probes/p10-handoff.tsx`). Untagged traces go to the implicit last phase (the default router). Core's own follow-up stage (default router after `fanout`/`dogbone`) is skipped for `algorithmFn` phases, so `unguided: "pass"` runs `SOLVERS.AutoroutingPipelineSolver9_PreloadedTraceGraph` itself |
| Router result cache | Disabled for custom `algorithmFn` phases (`custom_algorithm`), so a config-only change always reroutes |
| Hook | Core awaits `algorithmFn(srj)`, calls `start()`, and waits for `complete` or `error`; `GenericLocalAutorouter` is exported from `@tscircuit/core` |
| `bus_lanes` on the same boards | Straight 8-lane bus: spacing 0.64–1.90 mm, lanes split across both layers. Offset ends: lanes spread to 11.9 mm. Hole in the way: 2 DRC errors. Pair: constant 0.30 mm, zero skew |

Board rules (core 0.0.2506): the `<board>` record always carries tscircuit's defaults (`minTraceToPadEdgeClearance` 0.1, `minTraceToHoleEdgeClearance` 0.2, `minBoardEdgeClearance` 0.2, `minViaPadDiameter` 0.3, `minViaHoleDiameter` 0.2 mm), and they reach the phase. `outline` is sent only when the board isn't a rectangle equal to the routing bounds. A pair's name is in the circuit's `source_bus` (with `differential_pair.positive_source_trace_id`), not in the routing data.

**Decision:** `bus_lanes` lanes are uneven and split, so this package uses its own exact-offset engine for buses, per the spec's M0 decision. `bus_lanes` routes pairs well, so guiding pairs is only worth it when you want to choose the path.

## Departures from the spec

- **Bump leg rule.** The spec caps bump height at 2 × gap *and* asks for each 45° leg to be at least 3 × width. A 45° leg is h·√2, so both can hold only when gap ≥ 1.06 × width, which rules out every stackup in the spec (0.25/0.15, 0.24/0.13). Legs are therefore held to the general minimum segment, L_min. The flat top keeps the 3 × width rule.
- **Pairs by index.** The routing data carries no pair names. `pair: "USB"` works when the phase holds one pair (with a warning in the report), or with `circuit` in the config, which finds the pair through the circuit's `source_bus`.
- **Design rules (W1).** Every rule comes from tscircuit, with @tscircuit/checks' defaults where the routing data has none (`src/rules.ts`); a config value that disagrees is `CONFIG_CONFLICT`. The props tscircuit drops (bus pitch, spacing to other signals, impedance targets) come from `<GuidedBus>`/`<GuidedPair>` (`src/wrapper.ts`).
- **Stackup (W1).** tscircuit core 0.0.2506 writes a `pcb_stackup` (JLCPCB's templates) for a `<board fabricatorPreset>`, and none otherwise; the routing data never carries it, so the router reads it through `circuit` (`src/stackup.ts`). The config's `stackup` (Circuit JSON's shape) is only for boards without one; one that differs is `CONFIG_CONFLICT`. A fabricator's layers add up to less than the finished board (JLC's 1.6 mm two-layer is 1.49 mm of copper and core), so a mismatch with the `<board>` thickness is a report warning only past 15 %.
- **Extra error codes:** `UNGUIDED_CONNECTION` (a connection in the phase belongs to no bundle, instead of being silently left unrouted; `unguided: "pass"` hands it to the default autorouter instead), `PITCH_TOO_SMALL`, `LAYER_MISMATCH` and `MISSING_PAIR_GAP` (the spec says "Error: a pair needs a gap" without a code).
- **Skew report.** Fan-in stubs add real pad-to-pad skew even on a straight bundle (G1: 1.67 mm). The report gives `skew` (pad to pad), `pathSkew` (along the guide path, the spec's "zero skew" for G1), `localSkew` and `bendSkew` (per bend, with the running total).
- **Bus length tuning (Phase 2, W4).** The spec left buses untuned. Short lanes now get meanders in their stubs, within `maxUncoupled`, until the bus meets `maxLengthSkew`, `lengthMatchTo` and its length bounds exactly as @tscircuit/checks measures them (pad to pad, planar, 1e-8 mm slack). Only a broken rule triggers it, so valid routes never change. Headers entered straight at their own pitch rarely have stub room (E9 stays an error); tap stubs do (T1). The search planner's skew term waits for its 45° work; the guides planner has one.
- **Two-row headers (G8).** Staggered rows route. An aligned 2 × N pin header with direct entry doesn't: a back-row lane can't pass its front-row twin with one jog. Use `entry: "fanout"`.
- **135° turns** in the path are refused as `UNSUPPORTED_ANGLE`; they would leave an acute corner.
- **Multi-pad lanes (USB-C doubled pads)** are supported. Extra pads within max(3p, 2.5 mm) of a lane's end pad are joined to it with a straight link. Pads farther out raise `MULTI_DROP_NET`.
- **Clearance check (W1).** Stage 1's clearance check and the fit check query per-layer flatbush indexes (`src/spatial.ts`) instead of scanning every obstacle and trace for every segment. The clearance check collects every violation in the order the old all-pairs loops met them and throws the first with `also: [...]`, like `SEGMENT_TOO_SHORT`, so messages are unchanged; `tests/spatial.test.ts` keeps the all-pairs check as a fuzz oracle. The guides planner's blame (which lines a refusal names) now sees every collision, not just the first. Most planner time on the auto boards is in `src/tree.ts` (segment-to-obstacle distance in its own search), which doesn't use the index yet.
- **Relax back-off (Phase 2, brief C).** The brief asks to move failing vertices back towards stage 1 by bisecting per vertex. A relaxed guide can have more vertices than stage 1's (a 90° corner becomes two 45° turns), and a straight blend of two 45° paths isn't at 45°, so vertices are not blended. The pipeline backs off through the relaxer instead: it pins the stage-1 corners within 1.5 envelope widths of the coordinates the recheck's error names, then raises the guide stiffness towards stage 1's guide (1, 4, 16), and keeps stage 1's route if none passes. A recheck that comes out longer or with more bends counts as a failure. Planned trees are rechecked as planned (`routePlan`): tap points move to the nearest point of the same line, and a same-net join that no longer meets its lane is a failure.
- **Relax envelope.** The brief gives `halfWidth` as lanes × pitch / 2 + clearance; `relaxTree` keeps `halfWidth + obstacle.clearance` from each shape, so counting clearance in both would keep it twice. The pipeline splits it: `halfWidth` is the copper's half width, (lanes − 1) × pitch / 2 + width / 2, with lanes counted where stage 1's lanes cross each straight's midpoint, and each obstacle carries its own clearance (the hole clearance for holes, the trace clearance otherwise). The recheck, not the envelope, decides what is kept.
- **Relaxing tap trees.** Two things made every tap tree back off at first. Relaxed corners came back as short as stage 1's minimum segment for one trace, but a straight between two 45° turns loses 2·tan 22.5°·d on its inner lanes, so the pipeline passes stage 1's corner cut (0.83·d_max + L_min, or `cornerLength`) as `minSegment`. And moving a straight that lines tap into leaves a pad off its straight (TAP_OFF_PATH) or its stub too short: the pipeline inserts each tap's join point, dropped square onto the guide, as a pinned vertex, which relaxTree keeps along with the guide's direction for `minSegment` either side. Held taps can stop a relax altogether (DIRECT-SKETCH taps right at its corners), so the guide is relaxed once more without them before backing off. Back-off by stiffness rarely changes relaxTree's output, because its 45° re-snap takes the shortest valid shortcut regardless of the pull.


## Fanout exits on any layer (Phase 3, brief J)

Probe: `probes/p11-fanout-layers.tsx` (core 0.0.2506), a pad row and a 0.4 mm QFN in a `<fanout>` region, with `fanoutRoutingLayers` unset, `["top"]`, `["bottom"]` and `["top", "bottom"]`.

| Question | Answer |
| --- | --- |
| Where does the phase learn an exit's layer? | `pointsToConnect[0].layer` of the connection (the `pcb_breakout_point_*`); the Circuit JSON's `pcb_breakout_point` carries the same `layer`. No `layers` list |
| One layer per bus? | Yes in every probe: all exits of a bus are on one layer. Unset or `["top", "bottom"]`: top. `["bottom"]`: bottom |
| Vias | The fanout's own vias are inside its traces (`srj.traces`, `route_type: "via"`, the board's minimum via, 0.3/0.2 mm); with `["bottom"]` each trace goes pad (top) → via → exit (bottom). Core writes no `pcb_via` element for them, and no terminal via on the exit |
| Exit spacing | Uneven: 0.25–0.63 mm on the 0.5 mm row with `["top", "bottom"]`, 0.7 mm with one layer; 0.4–0.6 mm on the QFN-64 |
| Exit order | Up the edge in pin order; the breakout point ids are not in that order |
| Which edges | One edge per bus, even with corner `busFanoutDirections` (`top_right`, `center_right`); a QFN-32 at `["bottom"]` fails (no room for its vias between 0.4 mm pads) |

The router reads each exit's layer from its point. An exit on another layer than the bundle (2+ layer boards) gets one via (`exitViaPlace` in src/fanout.ts): on the exit when the exits are a via plus `viaToVia` apart (and a via, half the fanout's trace and `viaToTrace` apart), else at the stub's join point on its lane, where the bundle pitch must leave `viaToTrace` beside a via. The exit-stub stagger (each lane jogs after the lanes it jogs towards) also keeps every via clear of the other vias and stubs, lengthening the straight exit until it does, so join-point vias stagger along the lanes. The lane's runs are split at the via (sliver removal never crosses it), copper is checked on each run's layer, and the via on both. Lane order is the exits' order along the fanout keepout's edge, counter-clockwise from the point behind the region (`crossingExits`); where that differs from their order across the bundle, a one-jog stub would cross and the bundle is refused (`FANOUT_EXITS_CROSS`). Once Phase 3's via rows (brief H, `placeViaRow`) land, tight exits on a tight pitch could widen into a staggered row instead of the `PITCH_TOO_SMALL` refusal.

## Any-angle and arc corners (Phase 2, brief D)

- `geometry: "any-angle"` drops only the 45° check in `cleanPath`; the 90° turn limit stays. `chamferPath` cuts every turn over 45° (on a 45° path that is exactly the 90° turns, so 45° routes are unchanged bit for bit; the 90° case keeps the old `c0/√2` formula). `buildStub` and `padExitDirection` keep their old 45° code whenever both the lane and the pad exit are on the 45° grid, and use a general construction (exit along the pad axis, one jog at 45° to the lane) otherwise.
- Arc corners are built on the centerline only (`arcCorners` in src/geometry.ts) as n equal chords, n chosen from the outermost lane's radius so every lane stays within `maxChordError`. Lanes are the usual mitred offsets of that polygon: each lane's chord k lies on a line square to the same radius, `R·cos(δ/2) ∓ d` from the centre, so neighbouring lanes are exactly a pitch apart through the arc. A lane's first and last chord can reach slightly past the tangent points (the mitre with the straight), which is why chords are recognised by direction (`isArcChord`: the line is square to a chord-middle radius) rather than by angle range.
- Arc chords are exempt from L_min (Step 6 and the final check), counted as one bend in `report.bends`, and skipped when choosing the straight for pair bumps. tscircuit's DRC doesn't mind short segments; its `pcb_trace_style_warning` (runs over 5 mm off the 45° grid) is the only thing any-angle routes trigger, and the fixture tests accept exactly that warning for any-angle fixtures.
- The site worker (and so `bun run bench`) counts tscircuit's 45° style warnings apart from DRC (`styleWarnings`), for both routers; before, G11, G12 and G14 would have failed gate 1 on warnings alone.

## Relaxation core (W2, `src/relax.ts`)

`relaxTree(input)` pulls a stage-1 centreline (trunk and branches) taut and smooth without changing which side of any obstacle it passes, then snaps it back to 45° so stage 1 can route it again. It is a pure function: nothing calls it yet; the route, relax, tune, recheck pipeline (`src/pipeline.ts`) wires it in and rechecks its output with stage 1.

- **Envelope.** `halfWidth(part, segment)` is the bundle's half width on an input segment (lanes on it × pitch / 2 + clearance). The centreline keeps `halfWidth + obstacle.clearance` from every other-net shape on its layer, and `halfWidth + boardEdge` from the outline. Where the input is already closer (a neighbouring pad at a path end), the result may be as close, never closer.
- **Springs.** Each free vertex moves towards the midpoint of its neighbours (tension and bend stiffness), or slides along one of its own segments (round an obstacle's corner), optionally pulled towards the drawn guide (`guide.stiffness`, 1/mm). A move is taken only if it lowers the energy, keeps the clearances and sweeps across no obstacle, so obstacles act as a wall at the clearance and the homotopy class can't change. Vertices the line doesn't need are dropped, the line is densified again, and this repeats until a round no longer shortens it.
- **Fixed points.** Path ends, pinned points, layer changes and pad-side branch starts stay. The first `minSegment` from a pinned end keeps its direction, so lane order and pad exits at that end don't change. A branch's merge point slides along its (already relaxed) parent; if the parent moved off it, the branch is trimmed at its first crossing or its last segment extended to meet it, and if neither works the parent is left as it was.
- **Re-snap ("45").** Greedy shortcuts (one 45° run, or a two-leg elbow with both legs at least `minSegment`) along the relaxed line and, separately, along the input; each is checked for clearance, turns ≤ 90° and homotopy (the loop between old and new encloses no obstacle). The shorter valid one wins. `"any-angle"` keeps the relaxed line as it is (routable once stage 1 accepts any angle).
- **Never worse.** A line whose result breaks any rule, or is longer, comes back as its input; if the trunk plus branches would get longer in total, everything comes back unchanged. Same input, same output.

## Gate 3 and the crossing-buses board (Phase 3, brief L)

- `CROSS-2L` (examples/cross.tsx): 1.27 mm headers 100 mm apart, buses at the default 0.6 mm pitch, so `maxUncoupled` is 12 mm for the fan-in. Each bus alone routes on top with DRC 0 (tests/cross.test.tsx). Before via rows land, a vertex's `layer` is ignored and the full board fails with OBSTACLE_COLLISION where the buses cross; that is why it isn't in BENCH_BOARDS or on the site yet.
- Gate 3's Vias measure counts layer changes on the guide the bundle routed: the planner's tree when it reports one, else the drawn path and branches. A vertex counts when it names a layer other than the one in force. Via rows come from the bundle report's `viaRows` array (one entry per row, whatever its stagger); a bundle fails when it has more rows than layer changes. Tap vias (`entry: "taps"`) are not via rows and don't count.
- `CROSS-2L-AUTO` (straight guides, `tree: "auto"` on bus V) is defined for the layer-aware search planner but not benched.


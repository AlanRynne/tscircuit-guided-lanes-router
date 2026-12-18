# Decisions

Decisions in force. Each has an id, the date it was made (Alan's time, CET), the decision, why, and the code that carries it. A changed decision is marked **Superseded by D-n**, never rewritten. Status is **in force** (built) or **agreed** (built later; see [roadmap.md](roadmap.md)).

### D-001 · 2026-12-17 · Scope: a supplement, not a general router · in force
Guided lanes routes chosen nets along preferred paths in an early phase, so the autorouter's job is easier. It relies on tscircuit patterns (fanout, bus) and extends them or offers targeted alternatives; it never replaces user-controllable tscircuit features with black boxes. Lanes connect directly when they can; otherwise a separate fanout phase runs first. Semantic errors (what went wrong, fixable or not, how) are a key value for agents.
Why: Alan's scope statement, 17 Dec 12:51. Code: src/index.ts.

### D-002 · 2026-12-17 · The contract is JSON, in the shape that goes in · in force
What comes back (guides, issues, saved routes, the lanes file) is structured JSON in the same shape the config takes, never JSX or text to paste.
Why: Alan: "why text based when we can return a structured output in json like the cached routes do?" Code: src/guide.ts, src/lanes-file.ts, schema/lanes-file.schema.json.

### D-003 · 2026-12-17 · The returned guide is the one routed on, geometry only · in force
`report.guides` / `bundles[i].guide` hold the guide each bus was actually routed on (after relaxing, snapping, shoves, forks, planning), with the user's own choices: path, branches, parts, layer, vias, tapPoints, entry. Never widths, pitch or clearances read from the board. Passed back with `relax: false`, it gives the same copper within 1e-6 mm.
Why: agents loop guides back with small fixes instead of guessing. Code: src/guide.ts, tests/helpers/roundtrip.tsx.

### D-004 · 2026-12-17 · Issues: severities, mechanical and design fixes · in force
One shape for errors, warnings and notes. A mechanical fix is the bus's whole replacement guide; a design fix is a question with options. Fixes are never marked "verified": the next run checks them.
Why: sanity-check review, approved by Alan 17 Dec. Code: src/issues.ts.

### D-005 · 2026-12-17 · Partial results by default; `strict` for all or nothing · in force
A bus that can't be routed is left out and the rest of the phase is routed. The phase fails only when nothing routes.
Code: src/solver.ts.

### D-006 · 2026-12-17 · Errors carry a short tag in their message · in force
Only an error's message reaches circuit JSON, so each ends with `[guided-lanes:v1 BUS-n CODE]`. Warnings stay in the report until tscircuit lets a phase return them (upstream ask U-4).
Code: src/index.ts, src/issues.ts.

### D-007 · 2026-12-17 · Saved routes: a keyed route cache, replacing `lock` · in force
Each routed bus comes back with its routes in tscircuit's saved-path shape and a key of three hashes, guide . pads . rules, with no router version in it. Passed back as `saved`, a matching bus is replayed; a changed one is rerouted from its guide with an info issue. A replayed bus is fixed copper in its phase: it routes before every other bus, and negotiation never shoves it or rips it up (18 Dec 2026: treating replayed buses as movable made each new bus plan once per slot among them, up to 290 s a run). Freezing for good is tscircuit's own `pcbTracePaths` / `pcbPath`, with the drift documented (upstream asks U-1 to U-3).
Why: Alan: setting saved paths is what locking means; the cache must work like tscircuit's. Code: src/saved.ts, tests/saved.test.tsx.

### D-008 · 2026-12-06 · Read rules from the board · in force
Zero drift between the tscircuit board and our values: widths, clearances, via sizes and length rules come from the board; a config value that disagrees is refused (`CONFIG_CONFLICT`).
Code: src/rules.ts.

### D-009 · 2026-12-17 · Pin assignment is the first fix offered · in force
Where a bus can't leave its pads cleanly (`AMBIGUOUS_PAD_EXIT`), the first option is to put its pins on one side in lane order; then a `<breakout>`; then `entry: "fanout"`. For BGA balls see D-020.
Why: PCB-designer scope review. Code: src/issues.ts.

### D-010 · 2026-12-17 · Fanout belongs in the `<breakout>` seam · agreed
Escaping dense parts is a breakout stage before our phase (dogbone, tscircuit's fanout, or our own algorithm through `<breakout autorouter={{ algorithmFn }}>`), not a step inside lanes. Our own fanout algorithm is fine where tscircuit's is lacking, as a separate algorithm. PR 69 (fanout inside our phase) is parked.
Code: src/fanout.ts (reads breakout exits today).

### D-011 · 2026-12-17 · `around`: loud, sub-buses opt-in, a forked bus matched as one group · in force
Forks and detours stay on by default and are reported loudly: an `AROUND_DETOUR` / `AROUND_FORK` warning that says what was in the way and where, whose mechanical fix is the guide the bus was routed on. Sub-bus splits are opt-in (`around: "split"`); a refusal they might fix offers `around: "split"` as a mechanical fix (narrowed by D-036: now a design question). A bus routed in parts is one match group: its `maxLengthSkew` holds across all its parts (parts are re-tuned against the settled ones), else the bus fails with `SKEW_EXCEEDED`.
Why: Alan approved the way-forward plan and this step (17 Dec 15:10). On 31 sampled no-room buses all 11 wins came from sub-buses, at ~47 s each with more vias than default: too costly to happen unasked. Per-part matching let a forked bus pass its parts' checks while the bus broke its rule.
Code: src/around.ts, src/solver.ts (matchParts, checkLengthMatch, matchGroups), src/issues.ts.

### D-012 · 2026-12-17 · Planners work at design time · agreed
`path: "auto"`, comb and tree planners, `around` plans and `suggestGuides` produce guide JSON for the source, rather than deciding silently at route time.
Code: src/autopath.ts, src/suggest-guides.ts.

### D-013 · 2026-12-17 · Two-ended trees only for row-shaped ends · agreed
A tree with taps at both ends is for two row groups at one end. Pins on 3 or 4 sides of a chip are a breakout job.
Why: both scope reviews; paused until the agent contract landed.

### D-014 · 2026-12-07 · Relax on by default; users and agents may turn it off · in force
Relaxing smooths the guide after stage 1. To take a returned guide exactly, set `relax: false`.
Code: src/pipeline.ts.

### D-015 · 2026-12-17 · Benchmark by intent · agreed
A bus counts as a success when it routes cleaner than the default, or is refused with a working fix. Pass rate against the default autorouter on the 1,168-bus set is a nightly regression, not the goal. To add: a designer-shaped staged set, a fix-loop count, a hand-off test.
Code: scripts/bench.ts.

### D-017 · 2026-12-17 · A tap tree's trunk band may slide off its drawn line · in force
Lanes centred on the trunk guide are refused where keys a millimetre or so beside the trunk sit inside the band. Instead the router slides the trunk sideways, as little as clears those pads (or as lines up a key's own lane with its pad, which then joins end-on, straight out of the pad), and brings it back onto the drawn line by one 45° jog before its end. It only acts on such refusals, so a bus that routes on its drawn trunk never moves. It is reported (`slid`, info issue `SLID`) and the returned guide is the slid one (D-003). `slide: false` refuses instead.
Why: Alan's dragged keyboard board (17 Dec): a straight trunk through the columns, one tap per key, is what a person draws; centred lanes refused it and the search went round (317 mm against 303 mm slid). Alan approved the plan 17 Dec 15:44.
Code: src/slide.ts, src/router.ts (slideAndRetry, end-on join in stage 1's taps, `endOnTrunk` in the guides planner).

### D-018 · 2026-12-17 · The fix loop climbs a ladder · in force
A refusal's fixes go from the planner's guide, to the planner with sub-buses, to a drawn guide, to a breakout or a pin change ([flow.md](flow.md#the-ladder-d-018)). A planned bus that fails returns its entry as written (`path: "auto"`), so it loops back to the same plan and its refusal offers `around: "split"` (narrowed by D-036: a design question, so the loop stops there). A drawn guide that fails offers the planner's guide as a design option, decided by Alan. Split is not offered for a drawn guide's `SEGMENT_TOO_SHORT`.
Why: run as-is on srj12-007, the fix loop never routed the bus: the planner's switch was dropped from the failed bus's guide, so split was never offered and the guide looped back as a straight line. With it, srj12 007-010 route in two runs each. Split on a drawn guide's short segment failed on every try (designer benchmark, srj12-007). Plan: [errors that steer the fix loop](https://claude.ai/artifact/E9WXnCWKzi9SvNrNxzgNAd).
Code: src/guide.ts, src/issues.ts.

### D-019 · 2026-12-17 · The router builds local fixes for a drawn guide · in force
Where a drawn guide fails on a small piece of its own geometry, the router works out the edit of the guide's points that clears that refusal and offers it as the first mechanical fix (src/local-fix.ts): move a via row's layer change along its straight to where every lane runs straight (else say it fits nowhere there, and how much room there is), lengthen an end straight the stubs join past, move a straight away from a pad by the shortfall, keep a snap shift that clears a short jog even when the guide then fails on something else. The edit is checked only for the refusal it was made for (D-004): the next run shows what comes after it. Errors name the part of a bus in parts and the end of a lane.
Why: on srj12-007 a hand-drawn guide took 10 runs with an agent reading each error and editing the guide by hand. From run 4 of that loop, the agent loop alone (first mechanical fix each run) routes the bus in 6 runs with no hand edits (19/19, 0 vias, 480 mm). Approved with the plan [errors that steer the fix loop](https://claude.ai/artifact/E9WXnCWKzi9SvNrNxzgNAd).
Code: src/local-fix.ts, src/via-rows.ts, src/router.ts, src/issues.ts.

### D-020 · 2026-12-17 · A BGA ball asks for a breakout first · in force
Where the pad a bus can't leave is a round pad that states no exit (a BGA ball), `AMBIGUOUS_PAD_EXIT` offers a `<breakout>` first, then pins on the outer rows, and no mechanical fix: sub-buses can't leave a ball either. This narrows D-009 for balls; D-009 stands for other pads. On a planned guide (`path: "auto"`) the "Start from given points" option carries no guide, since the planner plans direct entries only (it was refused as `CONFIG_INVALID`).
Why: the fix loop on tscircuit's bus-lanes-solver benchmark (11 AM3352 + DDR3 cases) spent its runs on `around: "split"` and a self-contradictory option before reaching the breakout question. Code: src/router.ts, src/issues.ts.

### D-021 · 2026-12-17 · Guide quality is defined, measured and graded · in force
A good guide is one a designer would draw and stage 1 can route as drawn. Every routed bundle reports `quality`: detour, bends, escape, courtesy, vias, dip (time on another layer before coming back), margin, with a grade A/B/C and a score. Running under a chip on the other layer is allowed; the grade falls the longer the dip runs. Copper on a chip's pad layer over its own body counts against courtesy (beyond 2 mm of its own pads, where inward stubs reach their via row); `quality: { overChip: false }` turns that off. Guides stay exact (no tolerance band), to keep routing deterministic. The benchmark reports grades and their change per bus; later planner steps (C to E of the rethink) minimise these same terms, so the score that gates and the cost that plans are one thing.
Why: the planner minimised corridor length and the benchmark counted passes and copper, so PR 68 made 52 passing buses over 10% longer without failing any gate. Alan accepted the terms, the under-chip rule and exact guides on 17 Dec 23:02, and counting copper over the chip's own body as a configurable penalty on 17 Dec 23:30, with the plan [Rethinking the guide planner](https://claude.ai/artifact/PCSsuZCmKM9WD2FuiyBkRt).
Code: src/quality.ts, src/solver.ts (getReport).

### D-022 · 2026-12-17 · `path: "auto"` picks its exits by one search · in force
The planner no longer fixes each end's exit by rule and retries other rules after a refusal. Every plausible start and goal (each way the pads face, outward or inward under the chip, fitted stubs, extra stand-off) enters one search as a source or goal, and the search cost is the quality terms of D-021 (length, turns, courtesy). A refusal from stage 1 bans the start or goal at the end it names and the same field is searched again. The searched corridor, not a retry order, decides between wrapping round a chip and diving under it. When nothing fits at the lattice step, the search runs once more at half the step, bounded at 12M states expanded (Alan, 18 Dec: a fine search that finds nothing took up to 50 s; on the designer benchmark's bus-by-bus runs, found guides took 8M at most).
Why: step C of the planner rethink (Alan "lets do A to F", 17 Dec). The retry ladder replanned the whole field per try and chose exits by a fixed order, which made QFP buses wrap round the chip (PR 68) and needed the inward-exit stopgap (PR 91).
Code: src/autopath.ts (endVariants, planOnce), src/pipeline.ts (planAndRoute).

### D-023 · 2026-12-18 · `path: "auto"` learns from stage 1 and picks between dips by grade · in force
Two of stage 1's limits feed back into the planner (step D of the planner rethink). When the stubs join a lane past the guide's first or last bend, stage 1's refusal says how much longer that straight must be, and the end is planned again with a lead at least that long instead of being banned. When a route dips far onto a layer neither end's pads are on (more than the `dip` term's good value), the planner plans once more with dips costing as much as the length they save, routes both, and keeps the better grade. No single dip cost fits both cases: a dive under a big part is often worth it, but a long run on the other layer beside the parts rarely is.
Why: on 337 srj13 buses, C left 5 refusals at QFP corners and some 40 mm runs on the bottom layer that the grade marked down. With D, passes went from 276 to 277 with none lost, 18 grades improved and 1 dropped, and total time fell 10%.
Code: src/pipeline.ts (planAndRoute), src/autopath.ts (EndVariant.minLead, dipCost).

### D-024 · 2026-12-18 · Trees are graded, and planned on the same courtesy cost · in force
Tap trees get `quality` like direct buses (D-021), measured per line: a tree's detour is the median line's copper over the 45° distance between its pads (the worst line is reported as `detourWorst`), bends count the trunk and branches, and escape is taken at the trunk's end only. Where `tree: "auto"` has both a comb with a moved trunk and a grid-search tree (free pins), both go through stage 1 and the better routed grade wins, instead of an estimate of copper. The grid search pays courtesy per mm in other parts' pad zones and over part bodies, at half the direct planner's rates: it grows a tree one line at a time and can't trade a detour against courtesy the way one path search can. The tree search keeps its own grid, with lines through every pad centre and guide vertex, so taps land square on their pads; the direct planner keeps its square lattice. A merged grid is to be looked at after step E2 (Alan, 18 Dec). `bendCost` is unchanged.
Why: on 79 srj13 buses planned as trees, both tree modes kept every pass, 9 grades improved and 1 dropped, and copper in other parts' zones fell about a quarter. At the direct planner's full rates one tree was lost to OBSTACLE_COLLISION. On a board where the comb moves its trunk round an obstacle, the copper estimate had picked a search tree that stage 1 refuses.
Code: src/quality.ts (trees), src/router.ts (gradeTree, treeCourtesy), src/tree.ts (TreeProblem.courtesy).

### D-025 · 2026-12-18 · `check` shows the planner's runners-up; a returned auto guide routes as planned · in force
Step F of the planner rethink, the first part of D-012. At design time (`guided-lanes check`, or `candidates: n` on a phase) every `path: "auto"` bus also routes up to 2 other guides and lists those that pass in the lanes file as `candidates`, each a whole guide with its grade, best first, beside the guide's own `quality`. Runners-up are: a plan that routed and lost (the dip-averse one), the best plan leaving a chip's pins the other way (inward/outward), and plans that keep away from every guide found so far (copper near one costs 2 per mm, except near the ends, where every guide leaves the pads). The router's pick doesn't change: a person or agent picks a runner-up by putting its guide in the bus's entry, which routes to at least the grade it was listed with (55 of 55 runners-up on the srj13 sample did; 6 graded a little higher, as relaxing runs again). A build (no `candidates`) routes once per plan, as before.
A drawn guide that starts inside a chip's pin ring now leaves those pins inward, as the planner's inward plans do: before, the returned guide of a bus planned inward (D-022) didn't route when passed back (AMBIGUOUS_PAD_EXIT), because the inward choice was an internal flag.
Why: the planner's grade and the router's first passing plan don't always agree (on 30 srj13 path: "auto" passes, 28 got runners-up and 7 had one grading higher than the pick; the pick stayed the same on all 30; check took a median 2.1x as long), and the choice of where a bus goes is the designer's (D-001, D-012).
Code: src/pipeline.ts (planAndRoute candidatesOf), src/autopath.ts (AutoPathOptions.avoid), src/router.ts (insideChip), src/lanes-file.ts, src/cli.ts (`--candidates`).

### D-027 · 2026-12-18 · Returned guides and saved routes name lines by pin, not by trace id · in force
A guide hands its lines back (`parts[].lines`, `order`, `tapPoints` and `vias` by line) named by a pin each line connects: `J5.pin3` where the router knows the part names (`circuit` in the config, or the board `guided-lanes check` is rendering), else the pad's port id (`pcb_port_16`). Where both ends' pins are shared with other connections, by both ends (`J5.pin3>U2.pin7`). Saved routes without a tscircuit selector are anchored the same way, and a bus's key hashes these names. Read back, a line may be named by either pin, both, a tscircuit selector (`.J5 > port.pin3`), the connection's name or trace id, or a `<trace name>` (with the circuit), so guides written before still route on the board they were made on. A single net's `trace` also takes a pin name.
Why: tscircuit numbers trace ids in render order, so adding or taking off any trace or bus renumbers a bus's lines. A returned guide or saved route keyed by those ids then broke (CONFIG_INVALID "not in the bus"), or pointed a split bus's parts at other nets (AMBIGUOUS_PAD_EXIT on J5_U2 in the srj13-20 bus-by-bus run). Port ids are numbered with the parts, so traces and buses coming and going leave them alone; part and pin names survive moving parts too.
Code: src/line-names.ts, src/declared.ts (read back), src/solver.ts (`guideOf`), src/saved.ts, src/capture.ts (`designCircuit`).

### D-028 · 2026-12-18 · Round and square pads in an off-grid row leave by the nearest 45° · in force
Pads with no long axis (round, or square: through-hole pads reach a phase as squares) take their exit from the normal of the row their group forms. Where that row is turned off the 45° grid (a few pins of a two-row header, say), the exit now snaps to the 45° direction nearest the normal instead of refusing with `AMBIGUOUS_PAD_EXIT` ("the pad exits at 102.9°"). Such a pad can be left in any direction, so the snap is no guess. Long pads turned off the grid are still refused (their axis says how they're left), and so are clusters with no row (D-020).
Why: srj13 example-20's J13_U3 (four lower-row and two upper-row pins of a 2x4 header) was refused at the pad before anything was tried. It now gets to stage 1, where its lower-row lanes meet the upper-row pins (a two-row entry, still to come).
Code: src/router.ts (padExitDirection), examples/tilted-row.tsx, tests/tilted-row.test.tsx.

### D-029 · 2026-12-18 · A two-row header's far row threads between the near row's pads · in force
At a direct end, a pad whose straight exit runs into a pad just in front of it (within 1.5 mm: the near row of a two-row part) leaves through the gap beside that pad, on the same layer: a 45° jog out of the pad, straight through the gap, then its stub as at a corner end. The gap is the side that keeps the far end's order when the pad in the way is the bus's own, else the side towards the guide; a gap takes as many lanes as fit. Nothing is configured. Where no gap takes a lane, stage 1's refusal says the pad sits behind another row (`refusal.kind: "pad-row"`, with whether the pad in the way is on every layer): its fixes are `farRow` (pads on one layer only), a breakout, pins on the near row or a guide from the other side, never sub-buses. `farRow` now works with `path: "auto"`: the guide is planned on the bus's layer and the bus expanded on it.
Why: on srj13 example-20, J13_U3 takes four pins of a 2.54 mm through-hole header's lower row and two of its upper row. Every lower-row stub ran straight into an upper-row pad (`OBSTACLE_COLLISION` with only "Move the centerline"), and `farRow` can't help a through-hole part (its pads are on every layer) and refused `path: "auto"`. A person threads the 1.04 mm gaps, two lanes to a gap. Alan: "take a holistic view and route things differently" (18 Dec).
Code: src/thread.ts, src/router.ts (threaded ends, `pad-row` refusals), src/issues.ts, src/dualrow.ts (expandPlanned), src/index.ts.

### D-030 · 2026-12-18 · A split keeps lines together, or the bus is refused · in force
`around: "split"` never splits a bus into lone lines only: every split it tries keeps at least one sub-bus of 2 or more neighbouring lines (3 lines split 1+2, never 1+1+1; a 2-line bus doesn't split, and isn't offered `around: "split"`). A bus routed in parts reports `around.together`, the share of its lines in sub-buses of 2 or more, and its `AROUND_SPLIT` warning says it. A bus that sub-buses couldn't route either is refused with a design question: draw a guide (or route it with the buses beside it), or leave it to the autorouter.
Why: on srj13 example-20 (bus-by-bus run, 18 Dec) J6_U3's 3 lines were split into 3 one-line parts, each planning its own way: 15% of the copper ran together, it took 13 minutes, and it still counted as routed. Lone lines each taking their own way are the autorouter's job (D-001).
Code: src/around.ts (aroundPlans, aroundReport), src/issues.ts (fixesFor), src/solver.ts (linesOf).

### D-031 · 2026-12-18 · A boxed-in bus names who is in its way, and can route first · in force
When a bus is refused and another bus's copper is in its way, the refusal says whose (`in its way: J1_U1's copper (saved)`): stage 1 names the copper it ran into; a `path: "auto"` refusal (no room to leave an end, no corridor) is planned again without each nearby bus (the 3 nearest), and a bus without which the planner finds room is named. Worked out once the phase is done, not on every negotiation try. Its first fix is mechanical: blocked by saved routes, "route together, and first" (`together: [names]`: leave their saved routes out of the next run, and `before: [names]` on this bus); blocked by a bus routed earlier in the same run, "route first" (`before`). `before` on a bus moves it ahead of the buses it names in the phase's order, and they can't rip it up: they plan round it. Saved routes still replay first (D-007): `before` orders the buses that route.
Taking `together`: drop the named buses from `saved`; a named bus that was planned should go back to its entry as written (`path: "auto"`), so it can plan round this one.
Why: on srj13 example-20, routed bus by bus widest first, J2_U1, J7_U1 and U_AUX13_U1 were boxed in by wider buses locked before them, and the refusal only offered a split. With J2_U1 routed before J1_U1 in one run (J1_U1 unsaved, `path: "auto"`), both route: J2_U1 4/4, J1_U1 15/15 with 44 vias instead of 46.
Code: src/pipeline.ts (blameFor, blockersOf), src/solver.ts (blockersOf, fallback order), src/negotiate.ts (beforeHints, rip-up), src/issues.ts (fixesFor, MechanicalFix.together), src/types.ts (`before`).

### D-032 · 2026-12-18 · `check` spots a fix that brings back the same refusal · in force
`guided-lanes check` reads the lanes file it is about to replace. A bus whose error is the same refusal as last run (same code, place and words) gets `repeated` (runs in a row), and the mechanical fixes already tried are taken out of it: the one the loop took last time (that refusal's first mechanical fix) and any that changes nothing. With none left, the loop goes on to the next fix or the design question instead of going round. `markRepeats(prev, next)` does the same for a loop run in code.
Why: on srj13 example-20 (bus-by-bus run), J6_U2's stub passed 0.097 mm from J2_U2's trace (0.1 mm needed), and the fix the loop took brought back the identical refusal, so the loop made no progress until a person looked.
Code: src/lanes-file.ts (markRepeats), src/cli.ts, src/issues.ts (LaneIssue.repeated).

### D-033 · 2026-12-18 · Ends wired in different orders are the designer's question · in force
`path: "auto"` counts how many pairs of lanes must cross: on its best pair of exits, the order the lanes leave one end (left to right, looking along the exit) against the order they reach the other (looking the way they arrive). Along any strip of lanes, bends, dives and via rows included, the left lane stays on the left, so only lane swaps (or wiring) can undo that. Where swaps can't run (`swaps: "off"`, guard lanes, a one-layer board) a bus with crossings is refused before any search with LANE_ORDER_MISMATCH. Any other refusal of a bus with crossings carries `laneOrder` and a design question: rewire the far end (each of its pins and the start pin that crosses nothing), flip a part where one end is (nearly) the mirror image of the other, swap lanes where they are off, or leave the bus to the autorouter. LANE_ORDER_MISMATCH may still split a bus by pad groups, as each group may leave in order.
Why: on srj13 example-20 (bus-by-bus run), J7_U1 and U_AUX13_U1 have one header row reversed against U1's pins (30 and 18 of 91 pairs cross); the refusals said SWAP_NO_ROOM and BUNDLE_DOES_NOT_FIT, which sent the fix loop searching for room instead of to the designer. J1_U1 is a full mirror (105 of 105) and only routed with swap vias; flipping J1 or rewiring would cross nothing.
Code: src/autopath.ts (laneOrderCrossings), src/pipeline.ts (planAndRoute), src/errors.ts (LaneOrder, orderWords), src/issues.ts (orderQuestion), src/around.ts (AUTO_SPLIT_ON).

### D-034 · 2026-12-18 · `path: "auto"` plans a bus split across two layers · in force
A bus with `layers` (halves, D-018's sub-buses aside) can be planned: one search on the pads' layer through points that hold half the lanes on both layers at once (the smaller room of the two), so the guide runs where each half fits. Stage 1 then lays the via row near each end as for a drawn guide. Where the planner finds no corridor for a whole bus of 4 lines or more, the first mechanical fix is `layers`, before `around: "split"`: it keeps the bus whole, with vias only at the ends. Not offered when the pads themselves leave no room (the ends run at full width either way).
Why: on srj13 example-20 path "auto" refused `layers` (CONFIG_INVALID), so the loop could only split a bus into sub-buses. On that board's stuck buses (J1_U1, J7_U1, U_AUX13_U1) both layers are taken by saved buses, so two layers don't route them either; the fixture SPLIT board shows the gain (straight through the gap instead of round the holes).
Code: src/autopath.ts (planOnce: split field), src/pipeline.ts (planAndRoute), src/issues.ts (BUNDLE_DOES_NOT_FIT fixes).

### D-035 · 2026-12-18 · `check` tries a refused bus's other ways and lists those that route · in force
At design time (`guided-lanes check`, or `candidates: n` on a phase), a bus the phase refused is routed again, after the phase, against the copper the phase kept, in each of the other ways its own fixes name: half the lanes on each of two layers (`layers`, any direct-entry bus of 4 lines or more), the planner's guide (`path: "auto"`, for a drawn guide), the whole bus on the other layer (a drawn guide whose pads are on both), and sub-buses of neighbouring lines (`around: "split"`, each plan's parts routed in turn beside the parts before). Those that route go in the lanes file's `candidates` with `what` they change and their grade (a bus in parts takes its worst part's), best first; those that don't go in `tried` with their refusal. Ways the bus can't be set up for (pads not on that layer) aren't listed. The refusal and its fixes stay as they were; the phase's routes don't change, and a build (no `candidates`) tries nothing more. Pitch stays the designer's (`pcbTraceSpacing`): a tighter pitch is a design question, never tried on its own.
Sub-buses are tried as the phase routes them: every split plan (by pad group, 2 or 3 even parts) on its own, a part that can't route beside the parts before it moved to the front. A bus the phase routed in parts gets the same options (less its own split), and one more per runner-up of each part (D-025): that part on its runner-up, the others as routed, all routed again together and graded by the worst part. On srj13-20 J5_U2 (routed in 3 parts) that is 9 options that route; two layers and the even splits are listed as tried.
Why: D-025 listed runners-up only for buses that routed, so a refused bus (J1_U1 on srj13 example-20: no 6.45 mm corridor) got fixes to try one run at a time but never saw which of them route or how they grade. On that board check now lists sub-buses (C 44, 32 vias) as a candidate and says two layers found no 3.3 mm corridor.
Code: src/solver.ts (optionsOf, options), src/index.ts (failureReport), src/lanes-file.ts, src/cli.ts (summary), src/types.ts (BusOptions).

### D-036 · 2026-12-18 · Splitting a bus into sub-buses is the designer's call · in force
A refusal that sub-buses might route no longer carries `around: "split"` as a mechanical fix. It asks a design question, "The bus can't be routed as one. Split it into sub-buses of neighbouring lines?", with three options: "Split it into sub-buses" (its guide is the bus's guide with `around: "split"`: one edit, the router still picks the parts), "Keep it one bus" (draw a guide with room, or move what's in the way) and "Leave it to the autorouter". This narrows D-011 and step 2 of D-018's ladder. Where the error already asks how to make room (`BUNDLE_DOES_NOT_FIT`), the split is that question's first option and "Leave it to the autorouter" its last, instead of a second question (Alan, 18 Dec 15:32 CET); likewise, where the lanes must cross (D-033), the split is an option of the lane-order question, just before "Leave it to the autorouter"; elsewhere the question follows the error's own questions. It is offered where the mechanical fix was (same codes and exclusions, D-018, D-020, D-030). The fix loop therefore stops at a split and asks; a user or agent that already wants sub-buses sets `around: "split"` in the source, and the bus then splits by itself as before (D-011). At design time `check` still routes the split for a refused bus and lists it in `candidates` with its grade (D-035), so the designer answers the question with the picture and grade in hand. Once routed in parts, the `AROUND_SPLIT` warning's mechanical fix still writes the parts into the source, since the user chose the split.
Why: PCB-designer review (18 Dec): a split changes the bus's shape and adds vias (J1_U1: 46 vias on 15 lines; some lines change layer 4 times in 15 mm), yet the loop applied it on its own and graded the result as fixed. On the designer benchmark all 4 buses the loop fixed (srj12-008, srj12-010, srj13-04 J9_U2, srj13-20 J5_U2) were fixed by a split; they now ask. Alan agreed 18 Dec 15:03 CET.
Code: src/issues.ts (fixesFor).

### D-037 · 2026-12-18 · The routed copper is graded per line, beside the guide · in force
`quality` (D-021) also grades the copper each line ended up with, since a split or swap fallback can route a clean guide into copper that weaves between layers or doubles back. Three terms: `hops`, the most layer changes on one line within any 15 mm of its copper (good ≤ 2, gate > 3); `hairpins`, lines whose copper turns 180° or more one way within 10 mm, with straight legs of at least 2 mm into and out of the turn (any is grade C; a tuning meander's loop and a short hook onto a pad don't count); and `viasPerLine`, reported only (`vias` already grades the worst line). `quality.lines` names up to 5 offending lines by pin, each with its vias, hops, hairpins and where to look (`at`). A bus routed in parts takes its worst part's grade in the lanes file (it took its first part's). The benchmark's gate 5 also fails a bundle that gains a hairpin line, a run of more than 2 layer changes in 15 mm beyond what it had, or half a via per line against the baseline. Since `path: "auto"` keeps the better graded of its plans (D-023, D-025), the copper terms also steer that pick.
Why: the PCB-designer review of the srj13-20 bus-by-bus run (18 Dec). J1_U1 routed in two parts with 46 vias on 15 lines, lines changing layer 4 times in 7 mm and 7 lines hooking back at the QFP, yet the lanes file showed its first part's grade (score 87) and the designer benchmark counted it as intent kept. Now it reads C, score 33, with the lines named. On the 124 quick fixtures the copper is unchanged; four keyboard tap trees with a sketched trunk (DIRECT-TREE, DIRECT-TREE-SWAP, DIRECT-SKETCH, MATRIX-SKETCH) drop from B to C, where a column's top line runs 4.5 mm past its pad to the branch and back.
Code: src/quality.ts (hopsIn, hairpinsIn, lineCopper), src/lanes-file.ts, scripts/site/bench.ts (qualityRegressions).

### D-038 · 2026-12-18 · A pad-group split folds a line alone in its group into its neighbour first · in force
When a planned bus is split into sub-buses by the pad groups at its ends (`around: "split"`), a line that is alone in its group first joins the neighbouring group in lane order (the smaller one where it has two), and that split is tried before the plain pad-group split, which stays as the fallback.
Why: on srj13-20 J5_U2 (Alan, 18 Dec) the pad-group split made a one-line sub-bus that took a long detour of its own round the bottom; joined with its neighbour, the bus routes as 10 + 7 lines, 17/17, 0 DRC, the same 34 vias. A one-line sub-bus is a lone trace, which a bus is there to avoid (D-030).
Code: src/around.ts (aroundPlans).

### D-039 · 2026-12-18 · At design time a bus split into sub-buses takes its best-graded split · in force
At design time (`check`, or `candidates: n`), every split plan of a bus the phase routed in parts is already routed for its options (D-035). The bus then takes the split whose worst part grades best, not the first that routed; the first split stays among the options with its grade, and the routes, the returned guide and saved routes are the best split's, with a negotiation note saying which split was swapped for which. A build (no `candidates`) routes splits as before (first that routes, D-011), so a build that replays the guide check hands back keeps today's speed and gives the same copper.
Why: Alan (18 Dec) asked why srj13-20 J5_U2's pick wasn't its better split; it had never been compared, only the first split that routed was kept. Grading every split costs nothing more at design time (the splits are routed for the options anyway) and nothing at build time. Splits rank like a bus's parts in the lanes file: grade, then score, worst part. On J5_U2 with the 3-part split forced first (C 74, a part crowding other pads), check hands back the 10 + 7 split (C 79, 32 mm less copper); both guides replay in about 1.2 s with the grade check gave them (17/17, 34 vias, 0 DRC).
Code: src/solver.ts (preferBestSplits, optionsOf).

### D-040 · 2026-12-18 · A stub jog under the minimum segment may join at a shallower angle than 45° · in force
Where a bus's pitch differs from its pads' (0.4 mm lanes from 0.5 mm pads), some lanes sit only a little off their pads, and a 45° jog onto them is under the minimum segment. When snapping the guide's ends doesn't clear that, the bus is routed once more with those jogs joining at a shallower angle, exactly the minimum segment long; every other segment stays at 45°. It is a last try: a bus that routes with 45° jogs (directly or snapped) is unchanged, and `snap: false` still refuses. The report lists the stubs (`shallowJogs`) with an info note `SHALLOW_JOGS` saying that setting the bus's pitch to its pads' keeps them at 45°. The pitch stays the designer's (D-035).
Why: srj13-20 J1_U1 at 0.4 mm pitch couldn't leave J1's 0.5 mm pads (jogs of 0.07 to 0.21 mm against a 0.225 mm minimum). Alan chose this over strict 45° and over a staggered neck-down (card, 18 Dec 15:41 UTC); short angled fan-ins are normal at fine-pitch parts, and a pair's fan-in jog already may be short (Phase 1). On J1_U1 with around: "split" it now routes as 7 + 8 lines instead of 3 × 5, in 16 s instead of 40 s, though with 46 vias against 44 (C 60 against C 67).
Code: src/router.ts (buildStub, shallowAndRetry), src/issues.ts.

## Retired

Things decided against. They must not come back without a new decision; `tests/brief.test.ts` checks each one stays out of the code it names.

| Retired | Since | Replaced by | Check |
| --- | --- | --- | --- |
| The `lock` option and its blob | 2026-12-17 | `saved` (D-007) | `absent: src/types.ts /\block\?:/` |
| `LOCK_PAD_MOVED`, `LOCK_STALE` | 2026-12-17 | `SAVED_STALE`, `SAVED_CLASH` notes (D-007) | `absent: src/errors.ts /LOCK_/` |
| `report.bundles[i].locked`, `fromLock` | 2026-12-17 | `report.saved`, `replayed` (D-007) | `absent: src/types.ts /\blocked\?:|fromLock/` |
| "Verified" fixes | 2026-12-17 | the next run checks a fix (D-004) | `absent: src/issues.ts /verified\s*[?:]/` |
| `onPadMoved` | 2026-12-17 | the key's pads hash reroutes (D-007) | `absent: src/types.ts /onPadMoved/` |
| Ready-to-paste JSX in errors | 2026-12-17 | JSON fixes (D-002) | `absent: src/issues.ts /jsx\s*:/` |
| Our own whole-phase route export | 2026-12-17 | per-bus saved routes; tscircuit's own `pcbTracePaths` to freeze (D-007) | none |
| `around: "split"` as a mechanical fix | 2026-12-18 | a design question whose first option carries it (D-036) | `absent: src/issues.ts /kind: "mechanical".*around: "split"/` |

### D-041 · 2026-12-18 · A boxed-in bus names every bus in its way at once, and where each crosses · in force
Extends D-031. Stage 1 names only the first copper it runs into, so the "route together, and first" fix named one blocker per run. Now, once the phase is done, a refused bus is routed again without the blockers found so far (stage 1 and the planner as the phase runs them, no relax; a bus in parts part by part), and whoever it runs into next is added, until it routes or nobody new is named (at most 4 more routes). The mechanical fix then names them all (`together: [all]`, `before: [all]`), so one run settles it. Where the bus routed without them, each blocker also gets its `stretch` (layer and two ends of its copper that route would cross), and a design question offers, beside routing them together, moving a blocker's stretch to the other layer (a layer change on its guide before and after that stretch), as Alan suggested.
Why: on srj13 example-20 (fresh bus-by-bus run), U_AUX8_U3 named J13_U3; routed together with J13_U3 it then named J2_U2, and the fix loop ran out. Named together from the start (J13_U3 and J2_U2) and routed first, all three lock in one run (11 of 14). J6_U3 now names J6_U2, J5_U2 and J2_U2 at once.
Code: src/pipeline.ts (blameFor, everyBlocker, stretchOf), src/solver.ts (blockersOf: retry), src/issues.ts (BlockedBy.stretch, the layer question).

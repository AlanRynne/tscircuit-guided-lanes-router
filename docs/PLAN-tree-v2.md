# Plan: tree planner v2 (fix the rough parts, ground pour, harder tests)

Status: M1–M6 and most of M7 are done. Builds on `tree: "auto"` (commit 8125b81).

**Where it stands**
- M1 ground pour, M2 shared ordering module, M3 fixed pins and exact exits: done.
- M4: the measuring part is done (`detour`, `grouped`, total length, bends and longest line in the report, `src/metrics.ts`). Several starting orders are done (`thorough`: farthest, nearest, nearest a guide, and two seeded shuffles with free pins; the cheapest wins). Branch-level rip-up is done but opt-in (`branchRounds`): it lowers a single build's cost (DIRECT-AUTO farthest-first 556 → 534) but the extra starting orders already find cheaper trees (512) and it triples planning time. Guide corridors (M4.4) are not done.
- M5: done for the search planner (`MATRIX-AUTO`).
- M6 (45° runs): done, opt-in (`runs: "45"`). On the staggered board `STAGGER-AUTO` it cuts copper 1524 → 1376 mm and bends 154 → 122 against `STAGGER-SQUARE`; on the square key grids it finds the same trees, 2–3× slower, so square stays the default.
- M7: invariants, equivalence and scenario tests for both planners are in (`tests/plan.test.ts`), plus the guides planner's fuzz and the mixer boards. Open: one `test.todo` for a search-planner bug (a free-pin order refused when wired and re-planned with fixed pins).
- New since this plan: the guides planner (README), and same-net lanes for power nets (experimental, not yet on p7's GND).

## What's rough today

| # | Problem | Where it shows |
|---|---|---|
| R1 | The tree decides the order lines arrive in; U1's pins are fixed by the circuit. A mismatch is an error, so the example's pin list was matched to the tree by hand (it changed three times). | `DIRECT-AUTO`, `AUTO_ORDER` |
| R2 | The planner guesses each lane's offset (`runFlow`, `needSlack`) because stage 1 orders lanes later. Exits can come out too short (repaired by eviction) and stubs can run over `maxUncoupled` (the example raised it to 12 mm). | `src/tree.ts` `shortExit`, `reach` |
| R3 | Some routes are roundabout: a line crosses to the next column's climb, or exits up then sideways. Rerouting moves one line at a time, so a shared branch can't move as a whole (local minima). | screenshot 11, left columns |
| R4 | Runs are horizontal and vertical only. | all planned trees |
| R5 | `vias` and `approach` are refused with `tree: "auto"`, so the key matrices (columns on the bottom) can't use the planner. | `planFor` |
| R6 | Direct-wired examples chain ground by hand on the bottom (15 traces). | `DIRECT-GAP`, `DIRECT-TREE`, `DIRECT-AUTO` |
| R7 | Tests cover a few hand-picked cases; there's nothing on invariants, robustness or speed. | `tests/` |

## Milestones

### M1: ground pour for single-routed buttons (R6). Small, already proven.

Verified on this tscircuit version (spike, not committed):
- Put the `GND` net in a routing phase that routes nothing: `<net name="GND" routingPhaseIndex={0} />`, `<trace from=".SWn > .pin2" to="net.GND" routingPhaseIndex={0} />`, and a phase-0 `algorithmFn` that returns no traces.
- Add `<copperpour layer="bottom" connectsTo="net.GND" />`. The pour gets the net and fills the bottom layer around the signal holes.
- Result on the full `DIRECT-AUTO` board: 16 traces (only the signal lines), 1 pour, no errors, DRC 0. The DRC counts pour contact as connectivity, so it really checks that every switch's pin 2 touches the pour.
- A plain `<copperpour>` alone is not enough: core still routes the net (it drew a top-layer trace between two pin 2s).

Work:
1. `examples/lib.tsx`: a `groundPour()` helper (net, no-op phase, pour) and a shared `noRouting` algorithmFn.
2. Switch `DIRECT-GAP`, `DIRECT-TREE` and `DIRECT-AUTO` to it; delete the chained ground traces.
3. Router: ignore `isCopperPour` obstacles for lanes and for the planner. They're poured after routing and keep their own clearance. Keep them for vias, where a via through a pour of another net needs an antipad; check that the pour solver cuts one.
4. Tests:
   - each direct fixture has 0 ground traces, 1 bottom pour on GND, and DRC 0;
   - **negative:** a switch moved outside the pour's `outline` makes the DRC report it unconnected, which proves the check is real;
   - the bundle is the same with and without the pour (identical plan).

### M2: one ordering rule shared by the planner and stage 1 (prerequisite for R1, R2)

Move stage 1's lane ordering into a pure module, `src/order.ts`:
- **Input:** a tree (nodes, joiners with s and side, child blocks).
- **Output:** each node's lane order, each lane's offset at its tap, and the order at the end.
- `routeBundle` uses it unchanged. The planner calls it on its current tree.

Tests:
- the module against today's stage-1 results for every existing fixture (byte-identical traces);
- unit cases: both sides, nested blocks, ties at equal s.

### M3: fixed pins: the planner fits the tree to U1 (R1), exact exits and stubs (R2)

1. **Order constraint during the search.** When a candidate join is offered (a tap, or a merge at node X from side σ), compute with `order.ts` the order the tree would deliver with that join. Reject it if that order isn't consistent with the end pads' order. Consistent means: the lines placed so far keep their relative order at the end, and the newcomer's slot sits between its neighbours' end ranks.
   - Cost: one O(N) check per offered join, a few hundred per line.
   - Joins whose only problem is the side get a second chance: the pad may exit to the other side.
2. **Exact geometry.** With the order known, each tap's lane offset is exact, so:
   - check `|qLat| ≥ half + lmin + jog` and the stub length ≤ `maxUncoupled` exactly at join time;
   - remove the `runFlow`, `needSlack` and `reach` heuristics.
   - `DIRECT-AUTO` goes back to `maxUncoupled: 10mm`.
3. **When no consistent tree exists,** fail with `LANE_ORDER_MISMATCH` and name the first line that couldn't be placed and the pins it sits between. Also give the order an unconstrained plan would deliver, by **trace name**, not `source_trace_N`.
4. **`suggestPinOrder(board, bundle)` helper**, plus a `bun run pin-order <fixture>` script, for when pins really are free (an MCU's GPIOs). It runs the planner without the order constraint and returns the order to wire U1 in.
   - `DIRECT-AUTO` then uses a plain order (K1…K16 by column) and the planner must fit it.
   - A second example uses the suggested order. Comparing the two trees shows what fixed pins cost.

Tests:
- a scrambled but achievable order is met;
- an impossible order (two lines whose pads force a crossing) gives the named error;
- after the `order.ts` refactor the planner's predicted order equals stage 1's, on every fixture and every fuzz case below;
- no stub over `maxUncoupled` and no `SEGMENT_TOO_SHORT` from stage 1 on any planned tree (the planner's checks are now exact, so stage 1 never disagrees).

### M4: route quality (R3)

1. **Measure first.** Add to the report, per line: `detour` = routed length ÷ shortest obstacle-free path length to the end (one extra Dijkstra per line), and `grouped` = the share of its length run alongside other lines. Per bundle: total copper, bends, and longest single-line run.
2. **Branch-level rip-up.** Besides single lines, remove every line of a branch (or of a subtree below a node) and reroute them together, farthest first. That moves a shared climb as a whole, which per-line rerouting can't.
3. **Several starting orders.** Plan from a few deterministic seeds: farthest-first, nearest-first, by guide distance, and two seeded shuffles. Keep the cheapest; the result stays deterministic.
4. **Guide corridors instead of exact lines.** The discount fades over a corridor about one bundle width wide, not just exactly on the guide, so a guide still helps when the tree must sit slightly off it.
5. **Scale bend cost by the lines a bend carries** (already done for following lines; apply it to new runs once they're shared).

Tests (quality bounds, not exact geometry):
- `DIRECT-AUTO`: every line's `detour` ≤ 1.6;
- no line runs alone for more than X mm where a shared run within Y mm was available;
- total cost does no worse than v1's plan on every fixture;
- planning the same board twice gives the same plan.

### M5: vias and `vias: "auto"` in the planner (R5)

- A line whose net already runs on the other layer (a matrix column) may start from any point on that copper. It gets a via there (with a via cost) and a zero-length exit. The planner's start set grows from "square exits from the pad" to "square exits from the pad, or a via on its own-net copper".
- The plan hands stage 1 explicit via points per line. Stage 1 already routes these.
- `approach` stays refused in auto mode: the planner replaces it. Say so in the error.
- New fixture `MATRIX-AUTO`: the 4 × 4 matrix with diodes, rows on top, columns on the bottom, one guide line. The planner picks where each column comes up.

Tests:
- vias land on their column's own copper;
- rows never change layer;
- DRC 0.

### M6: 45° runs (R4). Optional, last.

- 8-direction moves on the uniform part of the grid (where neighbouring spacings are equal), with turns limited to 45° and 90°.
- Bands and the "meet square" rule extend to diagonal parents: merges at 45° are allowed, and stage 1 already accepts them up to 90°.
- Worth it for staggered layouts (split and ergonomic keyboards), where vertical and horizontal runs staircase.

Tests:
- a staggered-column board (each column offset by ¼ key) has fewer bends than with 4 directions;
- every angle is a multiple of 45°.

### M7: harder tests (R7). Runs alongside every milestone, with its own pass at the end.

**Invariants, checked on every plan in the suite (a `checkPlan` helper):**
- the tree is a tree: every line reaches the end, no cycles, and each run's flow equals the lines through it;
- every merge and tap is at least `minRun` / `tapBack` from a bend and meets its run square (or at 45°, after M6);
- no two runs come closer than their bands allow; no run crosses another line's exit;
- every run's width clears obstacles at its flow;
- the predicted order equals stage 1's (M2), and stage 1 succeeds.

**Generated cases (seeded, 200 per run, kept small for speed):**
- random pads either side of a random guide;
- random rectangular obstacles;
- random end side.

Each case must either plan and route cleanly or fail with one of a small set of error codes: `TREE_NO_ROUTE`, `LANE_ORDER_MISMATCH`, `PITCH_TOO_SMALL`. Never another exception and never DRC errors.

**Equivalence tests:**
- mirroring the board (and the pin order) gives a mirrored plan of the same cost;
- rotating it 90° gives the same cost;
- moving the whole board gives the same plan, moved;
- an obstacle far from every run changes nothing.

**Scenarios (rendered in tscircuit with DRC, plus snapshots):**
1. **Obstacle in the way:** a connector between the keys and U1. The tree splits around it, then merges.
2. **Narrow neck:** a gap that fits 10 lanes but not 16. The trunk must find a wider corridor, or fail with `TREE_NO_ROUTE` naming the neck.
3. **Split keyboard:** two 3 × 5 halves, U1 in the middle, ends arriving vertically. Two subtrees meet at the trunk.
4. **Interleaved sides:** pads alternating above and below the trunk with a fixed pin order, so M3 must choose exit sides.
5. **Two bundles in one phase:** the second plans around the first's copper.
6. **Earlier copper on the same layer** (a phase-0 trace across the board).
7. **A deliberately bad guide** running through obstacles: the planner leaves it and still succeeds.
8. **Ground pour:** the M1 positive and negative cases.

**Speed:**
- 16 lines plan in under 1.5 s;
- a 6 × 15 direct-wired board (90 lines) in under 20 s, run with the full suite only.

Today the whole `DIRECT-AUTO` render, tscircuit included, takes about 3 s; the planner's own share isn't measured yet (M4 adds that). If 90 lines are too slow: cache the clearance field per grid, add A* bounds for the first line, and cap the search area per line.

## Order of work

M1 → M2 → M3 → M4 → M5 → M6 (optional). M7 tests land with each milestone; the fuzz and equivalence tests land after M3, once failures are exact rather than heuristic.

Each milestone ends with:
- the full suite and typecheck green;
- screenshots of the affected fixtures;
- a commit.

## Open questions

1. **Fixed pins (M3):** fit the tree to U1's pins by default and offer `suggestPinOrder` for free pins? (Recommended.) Or have the router renumber the example's pins automatically?
2. **45° runs (M6):** do them now, or leave them until a staggered layout needs them?
3. **Pour scope (M1):** only the direct-wired examples, or the key-matrix ones too (ground isn't routed there today, but a pour gives a return plane under the bundle)?

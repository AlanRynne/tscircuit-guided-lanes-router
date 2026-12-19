# Roadmap

The way forward Alan accepted on 2026-12-17 ([plan doc](https://claude.ai/artifact/ELvF3AzJ41GNoJaerKg3Ki)), in order.

| # | Step | Status |
| --- | --- | --- |
| 1 | **Agent contract**: returned guides, issues with fixes, the lanes file and `check`, saved routes (D-002 to D-007) | Built as stacked PRs 75-78, merging together into `dev` |
| 2 | **Partial results** (D-005) | Built with step 1 (PR 76) |
| 3 | **`around`**: sub-buses opt-in, forked matched buses stay matched (D-011) | Built, stacked on step 1 |
| 4 | **Fanout in the `<breakout>` seam**: probe dogbone plus lanes on the BGA bench; PR 69 parked (D-010) | Not urgent |
| 5 | **Swaps**: on matched buses and pairs, `LANE_ORDER_MISMATCH` with the suggested wiring before vias; return vias owed | Later |
| 6 | **Planner rethink** ([plan](https://claude.ai/artifact/PCSsuZCmKM9WD2FuiyBkRt), Alan "lets do A to F", 17 Dec): A faster refusals; B guide quality graded (D-021); C escape candidates replace exit rules and the retry ladder; D stage 1's limits inside the search; E one field and cost for direct and tree buses (contiguous-lane splits later); F planners at design time (D-012) | A (PR 89), B (PR 90), C (PR 92, D-022), D (PR 93, D-023), E1 (PR 94, D-024) merged; E2 (row trees) parked; F: runners-up in the lanes file (D-025), and a refused bus's other ways tried and graded (D-035) |
| 7 | **A first guide guess for any bus** ([plan](https://claude.ai/artifact/1EgqZdn9MBbV2qTCFj2kGK), Alan 19 Dec): A refusals reach the lanes file named by pin; B+C `path: "auto"` guesses tap trees (D-045); D measure the mixer and keyboards from nothing | A (PR 119), B+C (D-045) in review; D next. Overlaps E2 (row trees) |

Open: the two-ended tree's scope (D-013 recommends row-shaped ends only).

Testing for this flow (D-015): a designer-shaped staged set (20-40 buses, guide plus breakout where needed), the fix-loop count (started in tests/lanes-file.test.tsx), a hand-off test (does the autorouter finish the board more easily after our phase). The 1,168-bus run stays a nightly regression.

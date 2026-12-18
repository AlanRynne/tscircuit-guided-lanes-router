# Guided lanes on tscircuit-autorouter's benchmark datasets

Work in progress, started 15 Dec 2026. This branch keeps the probe, the raw results and the hand-drawn guides so the work can be picked up again. Nothing here changes the router.

## Question

Can we run guided lanes on the benchmarks in [tscircuit/tscircuit-autorouter](https://github.com/tscircuit/tscircuit-autorouter) (`benchmark.sh`, `scripts/benchmark/`), and how do we score?

## How that benchmark scores

- A dataset is a set of SimpleRouteJson (SRJ) problems, pulled in as git dependencies: `dataset01`, `srj05` … `srj33`.
- Per sample it records solved or not (all-or-nothing), relaxed DRC pass (`lib/testing/evaluate-relaxed-drc.ts`), DRC error count, time, vias and memory.
- Nothing scores bus quality: lane order, parallel runs and skew don't count.

## What we ran

1. **Bus finding** (`scripts/jobs.ts`). Only srj29 declares `buses`. For the other datasets, a bus is any group of 4 or more two-pin connections between the same two pad clusters (pads chained within 2.6 mm). A bus with a pad inside a ball grid (other pads within 1.6 mm on all four sides) is left out, because we have no BGA escape. Multi-point nets are also left out. Result: 1,168 buses in 12 datasets. Each one becomes a job: the board's SRJ cut to that bus's connections, with every other pad still an obstacle.
2. **Auto-guide run** (`scripts/runjob.ts`, `scripts/runall.sh`). Both routers run on each bus on its own:
   - **Ours:** a straight 45° guide between the two pad-group centres, each end 2 mm off its pads, with `maxUncoupled: 15mm`. If that refuses, it tries `entry: "taps", tree: "auto"` from the same guide.
   - **Default:** tscircuit's `AutoroutingPipelineSolver9_PreloadedTraceGraph`, taken from `@tscircuit/core` in this repo.
   - Both are scored with tscircuit-autorouter's own `evaluateRelaxedDrc`. A bus passes when every line routes and DRC finds 0 errors.
3. **Hand-drawn guides** (`scripts/hand.ts`, `guides/hand-guides.json`). Guides drawn by looking at the obstacle map (`scripts/plot.py`), keyed by job id.

## Results (15 Dec 2026, dev at 72393d2)

### Auto guides: we pass 29 of 1,168 buses, the default passes 927

| Dataset | Buses | Ours | Default |
|---|---|---|---|
| srj13 (MCU + connectors) | 972 | 25 | 869 |
| srj24 | 89 | 0 | 15 |
| srj18 | 45 | 1 | 13 |
| srj05 (SparkFun boards) | 26 | 2 | 11 |
| srj16 / 19 / 20 | 18 | 0 | 11 |
| srj12 (bus routing) | 5 | 1 | 5 |
| dataset01, srj23, 27, 28 | 13 | 0 | 3 |

- 1,010 of our 1,139 failures are BUNDLE_DOES_NOT_FIT: the straight guide runs through parts. The rest are guide-shape refusals (angle, short segment) and a few multi-drop nets.
- On the 27 buses both routers pass, we use 20 vias against their 128. Our median length is 1.25 times theirs.
- The 2 buses only we pass are both on the srj05 SparkFun SIM socket board.
- A few runs were killed for lack of memory (4 parallel workers on 16 GB). They count as fails.
- Gallery of the 29 passes: https://claude.ai/artifact/8d13VHaFbu6wrU8mgU4uTr

### Hand-drawn guides

| Job | Ours | Default |
|---|---|---|
| srj12 sample007 | pass, 19 vias, 484 mm, 0.13 s | pass, 3 vias, 466 mm |
| srj12 sample008 | pass, 19 vias, 749 mm, 0.15 s | pass, 36 vias, 624 mm |
| srj12 sample009 | pass, 19 vias, 574 mm, 0.13 s | pass, 12 vias, 458 mm |
| srj12 sample010 | pass, 19 vias, 717 mm, 0.15 s | pass, 22 vias, 588 mm |

The parts between the srj12 connectors have copper only on top. Each guide drops the bus to the bottom layer in one via row by the HDMI connector and runs it to J1's through-hole pins. Each guide took 2–3 tries, mostly for SEGMENT_TOO_SHORT: a fanned end needs a long last straight, and a via row needs straight on both sides.

Round 2 (16 Dec):

| Job | Guide | Ours | Default |
|---|---|---|---|
| srj12 sample010 `#T` | L-shaped tap guide along J1 (trunk 4 mm off the pins) | pass, 19 vias, 706 mm | pass, 22 vias, 588 mm |
| srj12 sample010 `#T2` | true T at J1: two arms parallel to the pins | **refused**: TAP_OFF_PATH | — |
| srj13 example-18 B3 | bottom layer, via rows at both ends, `pcbTraceSpacing: 0.5mm` to match the pad pitch | pass, 16 vias, 405 mm, 0.12 s | pass, 10 vias, 360 mm, 6.2 s |
| srj13 example-40 B4 | tap guide along the THT column, bottom layer, via row before the SMD row | pass, 6 vias, 322 mm, 0.33 s | pass, 7 vias, 267 mm, 4.8 s |
| srj13 example-30 B4 | lanes must reverse (the ratsnest crosses) | **refused**: `placeSwapBlock: a section's gaps never all held` | pass, 14 vias |

Lessons from drawing them:

- **T ends aren't possible yet.** The trunk's 90° corner is cut into 45° bevels about 2.4 mm long (the minimum for the innermost lane), and a branch can't end inside a bevel. Pins at 1.27 mm pitch near the junction then have no straight to tap. Alan wants this (16 Dec), so it needs a T-end feature: the trunk arrives square and splits into two arms at the path end, and the junction counts as a tap point.
- **Taps need about 4 mm from pin to trunk.** At 2–3 mm a tap is too short for a square exit plus a 45° jog.
- **A via row needs straight on both sides.** Keep it clear of the end's fan-out (about half the pad span, at 45°).
- **Match the bus pitch to the pad pitch for direct ends.** Otherwise the inner lanes get 0.07 mm jogs (SEGMENT_TOO_SHORT). The guide must also be centred exactly on the pad group.
- **Reversals inside a tap or bottom-layer bundle fail in the swap placer.** That looks like a bug.

`scripts/try.sh <jobId> '<entry json>'` saves an entry to `guides/hand-guides.json` and routes it. `scripts/plot2.py` draws the obstacle map with a grid, which is what the guides were read from. A `note` field on an entry records why it fails.

Pictures are in `screenshots/autorouter-bench/`.

## Files

- `results/results.csv`: one row per bus, with both routers' pass/fail, reason, vias, length and time.
- `results/raw.jsonl`: every raw run record, including our tries and error text.
- `results/hand-*.jsonl`: hand-guided runs against the default.
- `guides/hand-guides.json`: hand-drawn guides, `{ jobId: { path, extra? } }`. `extra` is merged into the bundle config.
- `scripts/`: scratch scripts. Their paths are hard-coded to the layout below.

## Reproduce

The scripts assume this scratch layout:

- `/tmp/ext/ar`: clone of tscircuit-autorouter. Its `bun install` fails here, because codeload.github.com tarballs return 403. Work around it by removing the git/http dependencies from package.json and running `bun install --ignore-scripts`. Then `git clone` `tscircuit/high-density-repair03` at `166b615` into `node_modules/high-density-repair03`. That gives everything `evaluateRelaxedDrc` and `convertSrjToGraphicsObject` need.
- `/tmp/ext/d_<dataset>`: shallow clones of the dataset repos. `dataset-srj12-bus-routing` and `dataset-srj29-ddr3-bga-pairs` are cloned without the `d_` prefix.
- `/tmp/scan/node_modules`: symlink to `/tmp/ext/ar/node_modules`, so `graphics-debug` resolves.
- Then run `bun scripts/jobs.ts /tmp/ext/d_* …` (writes `/tmp/jobs`), then `scripts/runall.sh` (writes `/tmp/res` and `/tmp/routes`; about 35 min on 4 cores), then `python3 scripts/report.py`.

## Next steps (proposed, not approved)

1. An obstacle-aware guide suggester. It should find a 45° corridor as wide as the bundle, and on two layers use the layer the parts in the way don't occupy (the srj12 trick). This is what moves the auto-guide numbers.
2. A BGA breakout hand-off for srj29 and the BGA datasets.
3. Bus-quality columns (lane order, skew, length) next to completion and DRC.

## Round 3 (16 Dec)

- `tree: { runs: "45" }` rerun of the 1,139 failed buses (`runjob.ts <id> ours45`), stopped by Alan at 614: 7 pass, all srj13. Mostly TREE_NO_ROUTE / AMBIGUOUS_PAD_EXIT because the straight auto guide still crosses parts. `results/tree45-partial.jsonl`.
- 84 failures of the full run were an internal swap-block livelock ("a section's gaps never all held"), fixed on branch `claude/swap-livelock-fix`. Rerun with the fix: 4 pass, the rest fail cleanly (75 BUNDLE_DOES_NOT_FIT). `results/swapfix-rerun.jsonl`.
- srj13 ex-30 B4 (reversed order) passes with the fix and guide `#R`: swap block on a clear vertical leg, 0.5 mm pitch.

## Representative set (16 Dec)

Alan asked for a small set to develop against before expanding. `guides/representative-set.json` holds 21 of the 1,017 buses that failed BUNDLE_DOES_NOT_FIT with the straight auto guide, picked deterministically (median-distance bus per stratum): srj13 by bus size (2-4, 5-8, 9-16, 17+ lines) and blocker kind (top-only SMD parts on the straight line, or through-hole parts), the 4 srj12 HDMI buses (hand guides pass), 2 srj24 (4 and 8 layers), 2 srj18, 1 srj05. Fields: blockers counted along the straight line (`top`, `th` = through-hole, `bot`), centre distance `d`, and the default router's result (`def_ok`, `def_vias`, `def_len`).

## Run 5: planned guides, all 1,168 buses (16 Dec night)

Dev at 3d2783c (PRs 63 to 67: `path: "auto"` planner with layer changes and retries, big-pad taps). No hand guides. Each bus alone: `path: "auto"` first, then the tree planner with `tree.runs: "45"` on a straight guide, then `tree: "auto"` (`scripts/runjob5.ts`, `scripts/runall5.sh`, 3 workers, 240 s each). Raw results: `results/run5-auto.jsonl`; analysis `scripts/analyze5.py`.

- Ours: **253 of 1,168 pass** relaxed DRC (last full run: 33). None that passed before fails now. 233 by the planner, 20 by the 45° tree, none needed the default-runs tree.
- tscircuit default: 933. We pass 2 it fails (srj05 SIM socket).
- Both pass (251): ours 74.0 m of copper vs 68.6 m (+8%), 2,202 vias vs 1,966; fewer vias on 86, more on 115. Median time 1.2 s vs 4.9 s.
- Refused (915): AMBIGUOUS_PAD_EXIT 380 (corner and scattered pins; PR 68 targets these, not in this run), BUNDLE_DOES_NOT_FIT 254, SEGMENT_TOO_SHORT 116, MULTI_DROP_NET 64, SWAP_NO_ROOM 35, OBSTACLE_COLLISION 31, others 35.
- Side-by-sides (ours vs default, same crop): https://claude.ai/artifact/8Vi5q3wyR8cwRXZY22T3Vo

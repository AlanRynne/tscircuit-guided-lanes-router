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

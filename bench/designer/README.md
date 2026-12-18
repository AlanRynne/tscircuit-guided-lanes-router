# Designer benchmark

Measures the workflow guided lanes is pitched for: a designer (or an agent) picks the buses that matter, draws a guide for each, and lets the default autorouter do the rest. Decisions: brief D-015 and D-016. Plan: [designer-shaped benchmark](https://claude.ai/artifact/FjQXt1qyifpGrVMhyAnYfr).

```sh
bun run bench:designer                    # fetch the dataset boards, then run every case
bun --no-install bench/designer/run.ts srj13-04 MEM32     # some cases
bun --no-install bench/designer/run.ts --seeded           # also the seeded mistakes (group E)
bun --no-install bench/designer/run.ts --handoff          # also the hand-off, per srj13 bus neighbourhood (--whole: whole boards, hours)
bun --no-install bench/designer/run.ts --reuse            # keep finished results in runs/; delete runs/<case>/ to redo one
```

Output goes to `.bench-data/designer-run/` (gitignored): `summary.md`, `results.json`, and one side-by-side PNG per bus under `png/` with guides on top (green: as written, orange: as routed).

## The cases (cases.ts)

| Group | Boards | Buses |
| --- | --- | --- |
| A. Connector to connector | srj12 samples 006-010 (tscircuit dataset, MIT) | one 19-line HDMI bus each |
| B. MCU boards | srj13 examples 04, 20, 24 (tscircuit dataset, MIT) | five buses each, in one phase |
| C. Breakout first | FANOUT-QFN, F1, F2 (ours) | a bus that starts at `<fanout>` exits |
| D. Matched groups and pairs | MEM32, USB-ETH-4L, MIXED-4L, CROSS-HOLE (ours) | byte lanes, pairs, guards, a fork |
| E. Seeded mistakes (`--seeded`) | 12 buses from A-D that kept intent | one mistake each: shift, jog, straight |

The dataset boards render through tscircuit itself (`fetch.ts` pins their commits; `stage.tsx` and `srj13.tsx` turn the chosen traces into `<GuidedBus>`es in our phase). Guides are in `guides.json`, keyed by board; our own boards use their fixture guides. A guide written as `path: "auto"` is the planner's suggestion (D-012).

## Grades (grade.ts)

- **Intent kept**, for a bus that routes: every line routed, no DRC errors on its copper, no lanes crossing, at least 80% of its copper within 1 mm of another of its lanes, no more vias than the default router on the same bus, and no line whose copper stitches between layers or turns back on itself (the copper grade's `hops` and `hairpins` flags, brief D-035; needs dev with PR 104).
- **Refusal quality**, for a bus that doesn't: its error code and fixes; then the agent's fix loop (swap in the first mechanical fix, route again, at most 8 runs; `--rounds N`). Verdicts: fixed by the loop, the fix fails, asks the user (design questions only), no fix.
- **Hand-off** (`--handoff`), per srj13 bus: the bus plus every other trace on its two parts (`NEAR_BUS`); the default autorouter on all of it, against our phase first and the default on the rest. `--whole` uses the whole board instead (hours). The nightly workflow's manual `designer-handoff` job runs it on GitHub Actions.

## Worker variants (worker.tsx)

`guided` (our phase, the rest unrouted), `default` (the default router on the same buses), `whole-default` and `whole-guided` (hand-off). Each runs in its own process with a timeout, since the default router can't be cancelled.

## Notes on the datasets

- srj13 placements break two checks in core 0.0.2536: decoupling caps give their traces a 1 mm `maxLength`, and a placement error stops all routing. `srj13.tsx` sets `maxLength` on traces and the worker turns placement checks off for dataset boards. Routing DRC stays on.
- srj12 headers use `gender="unpopulated"`, which core refuses; `fetch.ts` makes them `female` (same pads).
- Many srj13 buses are generated: some wrap a chip corner or arrive in reverse order. Those are kept, since the right answer there is a refusal that names the pin change (D-009).

# Scope

Guided lanes is **not a general router**. It supplements tscircuit: it cleanly routes chosen nets along preferred paths in an early phase, to make the autorouter's job easier (D-001).

## What we cover

| Area | Notes |
| --- | --- |
| Buses, differential pairs, single guided nets | N lanes at an exact pitch along a guide; pairs keep their gap; `trace` for one net |
| Guides with branches, taps and trees | `branches`, `tapPoints`, `tree` planners; T ends from the middle of a pin row (`tee`); a trunk that slides off keys beside it (`slide`, D-017) |
| Layer changes | via rows on a guide vertex, split buses across two layers (`layers`, also planned with `path: "auto"`, D-034), two-row connectors (`farRow`, also with `path: "auto"`; a through-hole header's far row threads between the near row's pads on one layer) |
| Length, delay, impedance, guards | stub tuning, tuning zones, `match: "delay"`, impedance targets from the stackup, guard lanes, crosstalk budget |
| Lane order | lane swaps where the far end is wired in another order (`swaps`); pin order suggestions (`suggestPinOrder`); `path: "auto"` counts crossing lanes and asks rewire / flip / leave it (D-033) |
| Several buses in one phase | negotiation: shoves and rip-ups where they meet (never of a bus replayed from saved routes); `before` to route a boxed-in bus first, refusals that name the bus in the way (D-031) |
| Going round what's in the way | `around`: detour or fork, reported loudly with the guide used, also planned by `path: "auto"` round a small island when no corridor holds the whole bus (D-042); sub-bus splits only with `around: "split"`, never into lone lines only (D-030) |
| Agent contract | returned guides, issues with fixes, partial results, the lanes file and `check`, saved routes |
| Planners | `path: "auto"` (row-to-row buses, and a guessed tap tree, D-045), `suggestGuides`, comb and search tree planners, as helpers that write guides |

## What we don't cover, and why

| Not covered | Why | Instead |
| --- | --- | --- |
| Routing a whole board, or nets nobody guided | That is the autorouter's job; we make it easier | tscircuit's default autorouter, after our phase (`unguided: "pass"` hands them over inside our phase) |
| Escaping dense parts (BGAs, 4-sided QFNs) | A breakout problem, not a lanes problem (D-010, D-013) | `<breakout>` before our phase: dogbone, tscircuit's fanout, or our own fanout algorithm through its `algorithmFn` |
| Replacing user-controllable tscircuit features with black boxes | Users must stay in control of their board (D-001) | Extend tscircuit patterns: `<bus>`, `<differentialpair>`, `<breakout>`, saved paths |
| Choosing where a bus goes when the user hasn't said | The guide is the user's intent | Planners suggest guides at design time; the user (or agent) keeps them in the source |
| Winning a general-router benchmark | We are judged by intent: routed cleaner, or refused with a working fix (D-015) | The 1,168-bus run stays a nightly regression, not the goal |
| tscircuit's own `autorouter="bus-lanes"` as a competitor | It is what this project replaces | — |

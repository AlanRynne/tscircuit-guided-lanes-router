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
Each routed bus comes back with its routes in tscircuit's saved-path shape and a key of three hashes, guide . pads . rules, with no router version in it. Passed back as `saved`, a matching bus is replayed; a changed one is rerouted from its guide with an info issue. Freezing for good is tscircuit's own `pcbTracePaths` / `pcbPath`, with the drift documented (upstream asks U-1 to U-3).
Why: Alan: setting saved paths is what locking means; the cache must work like tscircuit's. Code: src/saved.ts, tests/saved.test.tsx.

### D-008 · 2026-12-06 · Read rules from the board · in force
Zero drift between the tscircuit board and our values: widths, clearances, via sizes and length rules come from the board; a config value that disagrees is refused (`CONFIG_CONFLICT`).
Code: src/rules.ts.

### D-009 · 2026-12-17 · Pin assignment is the first fix offered · in force
Where a bus can't leave its pads cleanly (`AMBIGUOUS_PAD_EXIT`), the first option is to put its pins on one side in lane order; then a `<breakout>`; then `entry: "fanout"`.
Why: PCB-designer scope review. Code: src/issues.ts.

### D-010 · 2026-12-17 · Fanout belongs in the `<breakout>` seam · agreed
Escaping dense parts is a breakout stage before our phase (dogbone, tscircuit's fanout, or our own algorithm through `<breakout autorouter={{ algorithmFn }}>`), not a step inside lanes. Our own fanout algorithm is fine where tscircuit's is lacking, as a separate algorithm. PR 69 (fanout inside our phase) is parked.
Code: src/fanout.ts (reads breakout exits today).

### D-011 · 2026-12-17 · `around`: loud, sub-buses opt-in, a forked bus matched as one group · in force
Forks and detours stay on by default and are reported loudly: an `AROUND_DETOUR` / `AROUND_FORK` warning that says what was in the way and where, whose mechanical fix is the guide the bus was routed on. Sub-bus splits are opt-in (`around: "split"`); a refusal they might fix offers `around: "split"` as a mechanical fix. A bus routed in parts is one match group: its `maxLengthSkew` holds across all its parts (parts are re-tuned against the settled ones), else the bus fails with `SKEW_EXCEEDED`.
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

### D-016 · 2026-12-17 · A tap tree's trunk band may slide off its drawn line · in force
Lanes centred on the trunk guide are refused where keys a millimetre or so beside the trunk sit inside the band. Instead the router slides the trunk sideways, as little as clears those pads (or as lines up a key's own lane with its pad, which then joins end-on, straight out of the pad), and brings it back onto the drawn line by one 45° jog before its end. It only acts on such refusals, so a bus that routes on its drawn trunk never moves. It is reported (`slid`, info issue `SLID`) and the returned guide is the slid one (D-003). `slide: false` refuses instead.
Why: Alan's dragged keyboard board (17 Dec): a straight trunk through the columns, one tap per key, is what a person draws; centred lanes refused it and the search went round (317 mm against 303 mm slid). Alan approved the plan 17 Dec 15:44.
Code: src/slide.ts, src/router.ts (slideAndRetry, end-on join in stage 1's taps, `endOnTrunk` in the guides planner).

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

# Flow

## The board design flow

Guided lanes is one stage of a tscircuit board. The flow, in order:

1. **Mark the buses** a designer would bundle: `<bus>` / `<GuidedBus>`, `<differentialpair>` / `<GuidedPair>`, a single `trace`.
2. **Pin assignment first.** Where pins can move, put a bus's pins on one side, in lane order. Our errors suggest this before anything else (D-009); a `path: "auto"` bus whose ends are wired in different orders says how many lanes cross and which wiring crosses none (D-033).
3. **No room to connect directly:** a `<breakout>` stage before our phase (dogbone for BGAs, tscircuit's fanout, or our own algorithm through `autorouter={{ algorithmFn }}`). Also a deliberate choice, not only a fallback.
4. **The guide lives in the source, as JSON**: drawn by hand, or suggested by a planner (`path: "auto"`, `suggestGuides`) and written back. Start with the planner where the bus connects directly; draw by hand where the planner can't, or where you want the bus somewhere else (the ladder below).
5. **The guided-lanes phase** routes each bus along its guide, or refuses it with a structured fix. One bus that can't be routed doesn't blank the phase (D-005).
6. **Fix loop:** the agent applies mechanical fixes and asks the user about design fixes. When clean, the routes are saved.
7. **The default autorouter** routes the rest, round our copper, which it keeps as routed (D-044); on a dense board through `routeAroundLanes()`.

## The agent loop

```
board.tsx ──guided-lanes check──▶ board.lanes.json ──agent edits guides──▶ board.tsx (guides) ──check──▶ …
                                        │
                                        └── routes + key ──▶ guidedLanes({ bundles, saved }) replays clean buses
```

1. Run `guided-lanes check board.tsx` (src/cli.ts). It renders the board and writes `board.lanes.json`.
2. For each bus with an `error` issue, swap in its first `mechanical` fix (a whole replacement guide); put each `design` fix's question to the user. A fix with `together` also names buses to route again in the same run: drop them from `saved` (a planned one goes back to `path: "auto"`), D-031. It names every bus in the way at once, not one per run (D-041).
3. Run `check` again. An error that comes back unchanged after its fix is marked `repeated`, and the fix that didn't help is no longer offered (D-032). Repeat until no errors (tests/lanes-file.test.tsx runs this loop). Stop after 5 runs on a bus that bring no routed bus and no new error code, and put its last design question to the user.
4. Pass the guides back as the phase's `bundles` (`guidesOf(file)`) and the file's `buses` as `saved`: clean buses replay unchanged from then on.

### The ladder (D-018)

The fixes on a refusal climb from the cheapest approach to the most involved, so an agent that takes the first mechanical fix climbs too, up to the first design question:

1. The planner's guide as written (`path: "auto"`). A failed bus's guide in the lanes file keeps `path: "auto"`.
2. The planner on two layers, then with sub-buses: where the planner finds no corridor for the whole bus (4 lines or more), its first mechanical fix is `layers` (half the lanes on each layer along one guide, which the planner then plans, D-034); then a planner refusal asks the designer whether to split it, with `around: "split"` as the option's guide (D-036). A split changes the bus's shape and adds vias, so the loop stops here and asks; it never splits alone. A split keeps at least one sub-bus of 2 or more lines (a 2-line bus isn't offered it); when sub-buses fail too, the refusal asks the designer to draw a guide or leave the bus to the autorouter (D-030).
3. A drawn guide. When one fails, a design option carries the planner's guide (`path: "auto"`): the user's call, never a mechanical fix, since a drawn guide is the user's intent (D-001). A drawn guide's `SEGMENT_TOO_SHORT` doesn't offer `around: "split"`: every sub-bus inherits the short segment.
   A drawn guide's local refusals carry the router's own edit of its points as the first mechanical fix (D-019), so the loop fixes small misses without the user: a via row with no room moves along its straight to where it fits (or the refusal says it fits nowhere on that straight); a first or last straight too short for the stubs is lengthened; a lane a little too close to a pad moves its straight away by the shortfall; a short jog at an end that snap can't route is shifted anyway, and the next run shows what comes after it. On a bus in parts, `at` starts with the part (`part 2, …`) and the fix edits that part only.
   A stub longer than `maxUncoupled` (`UNCOUPLED_TOO_LONG`) is a design question whose first option carries the exact limit that would route (the longest stub, rounded up to 0.5 mm): how far lanes may run apart is the designer's call, so the loop never raises it alone.
4. A `<breakout>` or a pin change: design questions (D-009, D-010). At a BGA ball (a round pad with no stated exit) the breakout is the first option and nothing is mechanical: the loop stops at once (D-020).

## The contract

Everything an agent reads and writes is JSON, in the same shape going in and coming out (D-002).

### The lanes file (`<board>.lanes.json`, src/lanes-file.ts, schema/lanes-file.schema.json)

Top level: `version` (1), `buses` (by name), and `phase` (issues about a phase as a whole, such as connections in no bundle).

Each entry in `buses`:

| Field | What it is |
| --- | --- |
| `status` | `routed`, `failed`, or `skipped` (the phase failed as a whole before reaching it) |
| `phase` | The `<autoroutingphase>` it is in, when the config names it (`name`) |
| `guide` | The guide the bus was routed on (after relaxing, forks, planning), or its entry as written when it failed. Geometry and the user's choices only, never rules read from the board (D-003) |
| `quality` | Routed buses: its guide's and its copper's grade (D-021, D-037); `quality.lines` names the lines whose copper stitches between layers or doubles back. A bus routed in parts: its worst part |
| `candidates` | Design time (D-025): for a `path: "auto"` bus, up to 2 runners-up, other guides that route, each `{ guide, quality }`, best grade first. For a refused bus, or one routed in parts (D-035), the other ways to route it that did route, each `{ what, guide, quality }`; a bus routed in parts is itself its best-graded split (D-039). To take one, put its `guide` in the bus's `guide` |
| `tried` | Design time, refused buses and buses routed in parts (D-035): the other ways to route it that were refused too, each `{ what, guide, refused }` |
| `issues` | Its errors, warnings and notes, each with fixes (below) |
| `key` | Routed buses: the key its routes replay under, three hashes `guide.pads.rules` (D-007) |
| `written` | The guide hash of the bus's entry as written, when that differs from `guide`: it replays too |
| `routes` | Routed buses: its routes in tscircuit's saved-path shape `{ connection: port selector, route }` (D-007) |

A guide names its lines (`parts[].lines`, `order`, `tapPoints`, tap `vias`) by a pin each connects, `J5.pin3` (`check` knows the part names; without the circuit, the pad's port id), never by tscircuit's trace ids, which change when traces or buses are added or removed (D-027). Routes without a tscircuit selector are anchored the same way.

### Issues (src/issues.ts)

`{ id, severity, code, bus, at?, what, fixes[] }`. `id` is `BUS-n`. Severity is `error` (not routed), `warning` (routed with a compromise worth a look) or `info` (routed, nothing to do). A fix is either:

- **mechanical**: `{ kind, why, guide, together? }`, the bus's whole replacement guide; swap it in and route again. `together`: other buses to route again with it, leaving their saved routes out (D-031). Nothing is marked "verified": the next run checks it (D-004).
- **design**: `{ kind, question, options[] }`, for the user; some options carry a guide or a snippet.

Only an error's message reaches circuit JSON, so each ends with `[guided-lanes:v1 BUS-n CODE]` (D-006).

Error codes: `UNKNOWN_BUNDLE`, `CONFIG_INVALID`, `UNGUIDED_CONNECTION`, `UNSUPPORTED_ANGLE`, `LANE_ORDER_MISMATCH`, `SWAP_NO_ROOM`, `SWAP_ACROSS_GUARD`, `MULTI_DROP_NET`, `SEGMENT_TOO_SHORT`, `AMBIGUOUS_PAD_EXIT`, `ENTRY_PITCH_TOO_SMALL`, `ROWS_TOO_CLOSE`, `PITCH_TOO_SMALL`, `LAYER_MISMATCH`, `UNKNOWN_LAYER`, `MISSING_PAIR_GAP`, `UNCOUPLED_TOO_LONG`, `OBSTACLE_COLLISION`, `SKEW_EXCEEDED`, `SKEW_UNCORRECTABLE`, `PAIR_POLARITY_SWAP`, `TREE_NO_ROUTE`, `TAP_OFF_PATH`, `LENGTH_OUT_OF_BOUNDS`, `BUNDLE_DOES_NOT_FIT`, `INVALID_STACKUP`, `FANOUT_EXITS_CROSS`, `GUARD_NOT_CONNECTED`, `CROSSTALK_EXCEEDED`, `TUNE_ZONE_UNSUPPORTED`, `NO_STACKUP_FOR_DELAY`, `DELAY_SKEW_EXCEEDED`, `NO_STACKUP_FOR_IMPEDANCE`, `IMPEDANCE_UNREACHABLE`, `CONFIG_CONFLICT`, `AUTO_NO_ROW`.

Warning and note codes: `AROUND_DETOUR`, `AROUND_FORK`, `AROUND_SPLIT`, `SNAPPED`, `SHALLOW_JOGS`, `SLID`, `RELAX_KEPT_STAGE1`, `PLANE_GAP`, `CROSSTALK`, `NOTE`, `SAVED_STALE`, `SAVED_CLASH`.

### In the config and the report

- In: `bundles` (guides; a `report.guides` list goes straight back in), `saved` (by bus name; a lanes file's `buses` as they are), `strict` (all or nothing), `relax` (set `false` to take a guide exactly), `name`, `candidates` (runners-up per `path: "auto"` bus; `check` asks for 2).
- Out (`onReport`, and `report` from `solveGuidedLanes`): `guides`, `issues`, `failed`, `saved`, and per bus `bundles[i]` with its measurements, including its guide's and copper's `quality` grade (D-021, D-037) and, when asked, its `candidates` (D-025); with `candidates` asked, `options` gives each refused bus's other ways, tried (D-035).

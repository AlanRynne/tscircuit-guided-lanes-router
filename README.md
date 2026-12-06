# guided-lanes

[Documentation site, examples and comparison with tscircuit's default autorouter](https://alanrynne.github.io/tscircuit-guided-lanes-router/)

A routing phase for [tscircuit](https://tscircuit.com) that routes an N-trace bus, or a differential pair, along a path you draw. Lanes are held at an exact centre-to-centre pitch and kept together from end to end. It plugs into `<autoroutingphase algorithmFn>`, so tscircuit's own routing is untouched.

```tsx
import { guidedLanes } from "guided-lanes"

const FADER_Y = -12 // shared with the parts' pcbY, so the path follows them

export default () => (
  <board width="120mm" height="60mm">
    <autoroutingphase
      name="lanes"
      phaseIndex={1}
      algorithmFn={guidedLanes({
        bundles: [
          { bus: "FADERS", path: [{ x: -50, y: FADER_Y }, { x: 20, y: FADER_Y }, { x: 30, y: FADER_Y + 10 }], maxUncoupled: "4mm" },
          { pair: 0, path: [{ x: 40, y: 20 }, { x: 52, y: 20 }] },
        ],
        onReport: (r) => console.log(r), // lengths, skew, local skew, uncoupled lengths, bumps
      })}
    />

    <bus name="FADERS" routingPhaseIndex={1} pcbTraceWidth="0.2mm" connections={["J1.pin1", "J1.pin2", "J1.pin3", "J1.pin4"]} />
    <trace name="DP" from=".J2 > .DP" to=".U1 > .DP" routingPhaseIndex={1} />
    <trace name="DM" from=".J2 > .DM" to=".U1 > .DM" routingPhaseIndex={1} />
    <differentialpair name="USB" positiveConnection="DP" negativeConnection="DM"
      pcbTraceGap="0.15mm" maxLengthSkew="0.635mm" maxUncoupledLength="4mm" />
  </board>
)
```

A pair's traces must carry `routingPhaseIndex`: `<differentialpair>` has no phase prop of its own, and without one the pair doesn't reach the phase.

## How a bundle is routed

1. **Read the problem.** Match the bundle to a bus by its ID (the JSX `name`), or to a pair by index.
2. **Clean the path.** Remove duplicate and collinear points. Every segment must run at a multiple of 45°, and turns sharper than 90° are refused.
3. **Check pad exits, then order the lanes.** Each pad is left along its long axis. Square or round pads use the normal of their pad row. Lanes are sorted across the path; ties (a second row) are broken by distance along it, so nested stubs never cross. The two ends must agree.
4. **Offset.** Lane *i* of *N* sits at dᵢ = (i − (N−1)/2)·p, and neighbouring offset segments join where their lines meet, so the perpendicular pitch is exactly *p*.
5. **Cut corners.** Each 90° bend becomes two 45° turns. The default centerline cut is c₀ = 0.83·d_max + L_min, so the innermost lane keeps a cut of at least L_min = max(1.5w, 0.2 mm).
6. **Check segment lengths.** Every lane segment must be at least L_min.
7. **Stubs.** Each pad gets one straight exit and one 45° jog onto its lane. The exit lengthens until the jog clears the other pads at that end (a second row of pins). Stub length counts against the uncoupled limit.
8. **Clearance.** Each lane is checked against pads, holes, earlier phases' traces, earlier bundles and the board edge. A lane may touch only its own pads.
9. **Emit and report.** One trace per connection, plus a report: pad-to-pad skew, skew along the path alone, worst local skew, uncoupled length per end, and the number of correction bumps.

Pairs whose skew exceeds `maxLengthSkew` get 45° bumps on the shorter trace, pushing away from its partner. The bumps go on the first straight after the bend that caused the skew, within 15 mm of it, and aim for half the limit. Buses are never length-tuned: a bus with `maxLengthSkew` that is exceeded fails with `SKEW_EXCEEDED`.

## Config

| Field | Default | Meaning |
| --- | --- | --- |
| `bus` / `pair` | the phase's only bus or pair | Bus ID (its JSX `name`). Pairs: an index, or a name if tscircuit ever sends one (see M0) |
| `path` | straight between the pad-group centres | Centerline in absolute board mm, at multiples of 45° |
| `layer` | the bus's first allowed layer, else `"top"` | One layer per bundle |
| `maxUncoupled` | 5 mm | Buses: longest stub per end. Left unset, the guides planner retries at 14, 20 and 30 mm before falling back to search (`report.tree.maxUncoupledUsed` says which); set, it is never widened |
| `order` | `"auto"` | Expected lane order (connection names); checked against the pads |
| `cornerLength` | 0.83·d_max + L_min | Centerline cut at each 90° bend |
| `entry` | `"direct"` | `"fanout"` ignores pad shape and starts from the points as given (untested, see Limits). `"taps"`: see below |
| `branches` | none | Taps only: extra paths, each ending on the main path or another branch, that collect lines and merge into their parent as one block (below) |
| `tree` | none | Taps only: `"auto"` (or options) lets the router find the tree; `path` and `branches` become guides (below) |
| `approach` | none | Taps only: waypoints a start pad's lane follows on the bundle layer before it joins; 90° corners are cut to 45° |
| `vias`, `viaLayer`, `viaDiameter`, `viaHoleDiameter` | none, the other layer, 0.6 mm, 0.3 mm | Taps only: a start pad runs to its via on `viaLayer`, then joins on the bundle layer. `"auto"` lets the router place them (below) |
| `pcbTraceSpacing` | `"3w"` | Bus pitch. **Stopgap:** `<bus pcbTraceSpacing>` doesn't reach the router |
| `pcbTraceWidth`, `pcbTraceGap`, `maxLengthSkew`, `maxUncoupledLength`, `clearance` | from tscircuit | Stopgaps used only when tscircuit's value is missing |

Bad config (an unknown `tree.planner`, a negative `maxUncoupled`, `gridStep <= 0`, `rounds < 0`, a path with fewer than two points or a NaN coordinate, a bus with no or repeated connections) raises a `GuidedLanesError` (`UNKNOWN_BUNDLE`, or `UNSUPPORTED_ANGLE` for a short path) before any routing starts.

### Taps: collecting lines along the way

With `entry: "taps"` the start pads don't have to sit together at the path's start. Each one joins the bundle beside where it is: its lane leaves the pad square to the path and makes one 45° jog of about a pitch onto its lane. Lanes are ordered by where they join: on each side of the path, the first to join runs farthest out, so no stub ever crosses a lane that is already running. The far end is an ordinary end (a pad group at the path's end).

`vias` lets a start pad come from the other layer. Each via belongs to the nearest start pad; the lane runs pad → via on `viaLayer`, changes layer there and joins from the via. Clearance is checked per layer, and copper on a lane's own net (for example the link the next key's column hangs off) is allowed to touch it.

`examples/matrix.tsx` uses both: a 4 × 4 key matrix with rows on the top layer and columns on the bottom, each column coming up through a via above the keyboard. With the MCU below the right edge (`MATRIX`), one bundle collects the columns along the top and the rows down the right edge. With the MCU at the top right (`MATRIX-TR`), the columns and rows arrive from different directions, so each gets its own bundle into its own group of pins.

`vias: "auto"` lets the router decide. A line gets one via when its pad isn't on the bundle layer, or when all of its net's existing copper (earlier phases' traces) runs on the other layer: it stays on its own layer up to the bundle and changes layer only there. The via goes where the line, run straight from its pad, crosses its own lane, and the lane starts at the via: no stub and no jog. This needs a pitch of at least half the via plus half the trace plus the clearance (0.55 mm for a 0.6 mm via and 0.2 mm traces), else `PITCH_TOO_SMALL`. Lines with `approach` waypoints never get one.

With the MCU level with the gap between the first and second rows (`MATRIX-GAP`), everything is collected in that gap: the columns rise through a via the router places on their column line (`vias: "auto"`), row 1 drops in from above, and rows 2–4 stay on top and come up just right of the keyboard, following `approach` waypoints. A `vias` entry may also be a chain of vias whose runs alternate layers, for a line that has to cross to the other layer and back.

`examples/direct.tsx` (`DIRECT-GAP`) wires the same 16 keys directly, one line per switch with no diodes, rows or columns, and collects all 16 in that gap. Row 1 drops in from above, row 2 rises in from below, and rows 3 and 4 run up the free channels between the switch columns (`approach` waypoints). All on the top layer; ground is chained on the bottom.

### Branches: a tree of paths

`branches` turns the path into a tree. Each branch is a polyline whose last point lies on the main path or on another branch (its parent). Pads join whichever path runs nearest them, exactly as above. A branch's lanes then merge into the parent as one block, on the side the branch arrives from, at the parent's pitch: the branch is just one more joiner, placed where it meets its parent. The 90° merge corner is cut to 45° like any other bend. Branches may nest.

A branch that doesn't end on the tree, or that forms a loop, raises `TAP_OFF_PATH`. One that doubles back into its parent (a turn of more than 90°) raises `UNSUPPORTED_ANGLE`. `branches` needs `entry: "taps"`.

`DIRECT-TREE` (`examples/direct.tsx`) rewires `DIRECT-GAP` as a tree: one branch up each channel between switch columns collects that column's rows 2–4, and the four branches merge into the trunk in the gap, where row 1 drops in from above. No `approach` waypoints are needed.

`DIRECT-SKETCH` uses a hand-sketched tree exactly as drawn: the trunk, two runs along the gaps between key rows that turn up a channel, and a climb up the last channel. U1 is wired in the order that tree delivers, and `maxUncoupled` is 12 mm.

`MATRIX-SKETCH` puts the same tree on the key matrix. On top its climbs would cross every row line, so the whole matrix moves to the bottom, diodes too.
- In phase 0 each row hops over the columns it crosses: two vias 3 mm apart, with the top in between.
- The top is left to the bundle. Every line comes up through one via where it leaves for the tree (`vias: "auto"`).
- The bottom ground pour fills around the matrix and through the hops, which leave room for it beside each column.
- Rows 2–4 leave from the diode nearest a climb. The runs under the rows end up unused, because every line has a climb closer.
- The last climb is 4 mm longer than drawn, to reach row 4.

### `tree` options

| Option | Default | Meaning |
| --- | --- | --- |
| `planner` | `"guides"` | `"guides"` takes the drawn guides as the tree (below) and falls back to `"search"` if they cannot carry every line, or when `vias: "auto"` is set; `"search"` grows the tree over a grid |
| `pins` | `"fixed"` | `"fixed"`: the end pads' order is the circuit's; `"free"`: the tree picks the order |
| `merge` | 0.5 | 0–1: how much cheaper a shared run is |
| `guideWeight` | 0.5 | Cost of a run along a guide relative to elsewhere |
| `bendCost` | 2 mm | Cost of a bend, in mm of run |
| `viaCost` | 3 mm | With `vias: "auto"`: what a via costs |
| `gridStep` | 0.5 mm | Planning grid spacing (must be above 0) |
| `rounds` | 4 | Rip-up-and-reroute rounds (0 or more) |
| `thorough` | `true` | Build the tree twice (farthest first, nearest first), keep the cheaper, and reroute in reverse build order: about twice the time. `false` for one build |
| `mergeNets` | `false` | Guides planner only: same-net pads join one lane (experimental, below) |

### `tree: "auto"`: the router finds the tree

With `tree: "auto"` the drawn `path` and `branches` are only guides. The bundle still ends at the path's last point, arriving along its last straight (which must be horizontal or vertical); everything else is up to the planner (`src/tree.ts`), which hands its trunk and branches to the exact routing above:

- It searches a grid of horizontal and vertical lines through every pad, every guide vertex and the bundle's end (`gridStep`, 0.5 mm).
- A line leaves its pad square, then either lands on the tree there or starts a new run that meets the tree square, away from its bends. From there it follows the tree to the end.
- A run carrying n lines costs length × n^(1 − `merge`): sharing is cheaper than running apart, so lines merge early and stay grouped. `merge: 0` is plain shortest paths; the default is 0.5. A run along a guide costs `guideWeight` (0.5) as much; each bend costs `bendCost` (2 mm).
- A run's width grows with the lines it carries and must clear every obstacle (holes at the hole clearance). A new run may cross the band beside the tree only heading straight for it, and never crosses another line's exit.
- Lines are routed farthest first, then ripped up and rerouted until nothing changes (`rounds`, 4). A line whose merge or tap ends up on a bend, or too near one, is rerouted. No run passes through the fan between the bundle's end and its pads.
- Before a line is accepted, the planner works out the lane order the tree would give, with the same ordering code as stage 1 (`src/order.ts`). From that order it checks the line's exit and stub at its exact lane offset (`maxUncoupled` included), and that the lines it pushes aside still fit.
- The finished tree is handed to stage 1 as a check. A line stage 1 can't route is moved off its join and the tree settles again, so a plan is only returned once stage 1 accepts it.

**Pins.** By default (`pins: "fixed"`) U1's pins are fixed by the circuit, and the planner fits the tree to them:
1. It builds the cheapest tree. If that already arrives in pin order, it's done.
2. Otherwise it builds again holding the order from the start: lines are placed in pin order, then in reverse.
3. Last, it reroutes the cheapest tree's out-of-order lines.

If no tree fits, you get `LANE_ORDER_MISMATCH`. It names a line that has no place, and gives the order free pins would deliver.

When the pins really are free (an MCU's GPIOs), ask for the cheapest tree's order:

```bash
bun run pin-order DIRECT-AUTO    # prints U1.pin1 L_K8, U1.pin2 L_K12, ...
```

`suggestPinOrder(board, bundle)` in `tools/pin-order.tsx` does the same from code. It plans with `pins: "free"`, which skips the order checks, and maps each connection to its trace name and pin. With free pins the plan isn't checked against stage 1 (the pins aren't wired for it yet). Route the board once it's rewired to check it.

The report's `tree` field gives the trunk and branches found. A pad that can't reach the tree raises `TREE_NO_ROUTE`. `approach` isn't supported with it (the planner chooses where each line leaves its pad); `vias: "auto"` is: see below.

`DIRECT-AUTO` (`examples/direct.tsx`) wires the 16 keys from one guide, the straight line through the gap. U1 is wired in a plain order:
1. from pin 1, rows 2–4 column by column, nearest column first;
2. then row 1.

The planner finds a climb beside each switch column that collects that column's rows, and row 1 drops straight into the trunk.

`DIRECT-AUTO-SUGGESTED` wires U1 in the order `pin-order` suggests instead. The two trees differ only in the first column; that difference is what the fixed pins cost.

Limits:
- Runs are horizontal and vertical only; corners are cut to 45° as usual.
- Some routes still detour (the first column's lines in both examples). Route quality is the next step; see `docs/PLAN-tree-v2.md`.

A single path (without branches) collects lines only along itself heading towards its end; it can't merge two arms that meet at a corner. Use branches, or one bundle per direction.

Clearance defaults to the board's `minTraceToPadEdgeClearance`, then `defaultObstacleMargin`, then 0.15 mm.

### `vias: "auto"` with `tree: "auto"`: columns on the other layer

A line whose net already runs on the other layer (a key-matrix column) may start from any point on that copper: it gets a via there and a zero-length exit. The planner picks the site (axis-aligned with the pad, along its own copper, clear of other nets) and charges `viaCost` (default 3 mm) for the via. Rows never change layer. `MATRIX-AUTO` (`examples/matrix.tsx`) is the 4 × 4 matrix with one guide line and no approach points or vias. Limits: one via per line, a column's copper must run straight from its pad, and a line that needs a via but has no site fails with `TREE_NO_ROUTE`.

### `planner: "guides"`: the drawn tree is the tree

```ts
tree: { planner: "guides" }
```

Nothing is searched. The `path` and `branches` are the tree, and each line takes the nearest guide straight it can reach square (room for its exit and a 45° jog, clear of pads and other lines' stubs, within `maxUncoupled`). When a pad's own neighbours are in the way it takes one bend: out along the guide, then square onto it. Arms nothing taps are dropped.

Then everything follows from the taps: each arm orders its lines by where they tap, and a branch joins its parent as one block (the leading-order rule of stage 1), so the end pins' order is just the trunk's order and `pins: "free"` and fixed pins always agree. Corners are sized by the lanes each part carries. Every tree is routed by stage 1; a tap it refuses moves to another spot, then another straight, and the tree is rebuilt.

When to use it, and the contract: it is much faster (seconds for 32 lines; the search planner takes minutes on that board) and predictable, but it only ever taps guides you drew. A pad with no guide within `maxUncoupled` gives `TREE_NO_ROUTE` naming it: draw a guide nearer the pad or raise `maxUncoupled`. The search planner (`planner: "search"`) invents routes and so needs fewer guides. Guides is the default. If a bus left `maxUncoupled` unset and the default gives `TREE_NO_ROUTE`, guides is retried at 14, 20 and 30 mm (at most three more plans; the first that works is used and reported as `report.tree.maxUncoupledUsed`); an explicit `maxUncoupled` is never widened. If guides still gives `TREE_NO_ROUTE` the bundle is re-planned with search, so set `planner: "guides"` explicitly to get the error instead.

With `planner: "guides"` set explicitly, a `TREE_NO_ROUTE` ends with a computed hint, also on the error as `err.hint` (`{ pad, nearestGuide: { at, distance }, suggestMaxUncoupled?, exit? }`). For a pad out of reach it names the nearest guide and a `maxUncoupled` (on a 0.5 mm grid) that was checked by re-planning the bundle with it; for a pad that is boxed in it names the pad's nearest clear exit, where a guide would have to pass. For example: `... Hint: pad far's nearest guide is 25.50 mm away at (-10, -20); raising maxUncoupled to 30mm would route it.`

The mixer boards in `mixer/` are the worked examples (`PLANNER=guides`; see `mixer/problems.tsx`; `MAXU=unset` leaves `maxUncoupled` to the planner's ladder): one strip (p1), two (p5), four (p6), and four plus the key column (p7, 32 lines to one breakout row).

**Same-net lanes (experimental).** With `mergeNets: true`, a connection that has several pads is one lane. It taps at the pad nearest a guide (the next nearest if stage 1 refuses that one), and is routed like any other lane. Then every other pad of the net is joined to the net's copper (the lane, its tap stub, or an earlier join) by a path found on a 45° lattice against the finished layout (`src/joins.ts`): other nets' pads, holes, traces and the routed lanes are obstacles at the bundle's clearance, same-net copper may be touched, and a pad that can't reach the net's copper is a `TREE_NO_ROUTE` naming the net. Joins go around the ends of the guides, so pads on both sides of a guide connect; they never cross a lane. Nets with fewer pads are joined first, so a big net (a ground) finds its way around the small ones. On the mixer board `GNDTRACE=1` routes p7's 37-pad GND this way (33/33 lines, no errors, no DRC), and `GNDTRACE=1 V3TRACE=1` adds 3V3 (34/34). A pad must lie within `maxUncoupled` of a guide for the lane to tap there, so a net whose pads are all far from the guides needs a guide near one of them (p7's 3V3 needs the trunk extended to the fader ends).

## Errors

The router never returns a partial route. Each error names the bundle, where it failed, and a fix; tscircuit shows it as an autorouting error.

`UNKNOWN_BUNDLE`, `UNGUIDED_CONNECTION`, `UNSUPPORTED_ANGLE`, `LANE_ORDER_MISMATCH`, `MULTI_DROP_NET`, `SEGMENT_TOO_SHORT`, `AMBIGUOUS_PAD_EXIT`, `ENTRY_PITCH_TOO_SMALL`, `PITCH_TOO_SMALL`, `LAYER_MISMATCH`, `MISSING_PAIR_GAP`, `UNCOUPLED_TOO_LONG`, `OBSTACLE_COLLISION`, `SKEW_EXCEEDED`, `SKEW_UNCORRECTABLE`, `PAIR_POLARITY_SWAP`, `TAP_OFF_PATH`.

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
| Router result cache | Disabled for custom `algorithmFn` phases (`custom_algorithm`), so a config-only change always reroutes |
| Hook | Core awaits `algorithmFn(srj)`, calls `start()`, and waits for `complete` or `error`; `GenericLocalAutorouter` is exported from `@tscircuit/core` |
| `bus_lanes` on the same boards | Straight 8-lane bus: spacing 0.64–1.90 mm, lanes split across both layers. Offset ends: lanes spread to 11.9 mm. Hole in the way: 2 DRC errors. Pair: constant 0.30 mm, zero skew |

**Decision:** `bus_lanes` lanes are uneven and split, so this package uses its own exact-offset engine for buses, per the spec's M0 decision. `bus_lanes` routes pairs well, so guiding pairs is only worth it when you want to choose the path.

## Departures from the spec

- **Bump leg rule.** The spec caps bump height at 2 × gap *and* asks for each 45° leg to be at least 3 × width. A 45° leg is h·√2, so both can hold only when gap ≥ 1.06 × width, which rules out every stackup in the spec (0.25/0.15, 0.24/0.13). Legs are therefore held to the general minimum segment, L_min. The flat top keeps the 3 × width rule.
- **Pairs by index.** The routing data carries no pair names. `pair: "USB"` works only when the phase holds one pair, and adds a warning to the report.
- **Extra error codes:** `UNGUIDED_CONNECTION` (a connection in the phase belongs to no bundle, instead of being silently left unrouted), `PITCH_TOO_SMALL`, `LAYER_MISMATCH` and `MISSING_PAIR_GAP` (the spec says "Error: a pair needs a gap" without a code).
- **Skew report.** Fan-in stubs add real pad-to-pad skew even on a straight bundle (G1: 1.67 mm). The report gives `skew` (pad to pad), `pathSkew` (along the guide path, the spec's "zero skew" for G1) and `localSkew`.
- **Two-row headers (G8).** Staggered rows route. An aligned 2 × N pin header with direct entry doesn't: a back-row lane can't pass its front-row twin with one jog. Use `entry: "fanout"`.
- **135° turns** in the path are refused as `UNSUPPORTED_ANGLE`; they would leave an acute corner.
- **Multi-pad lanes (USB-C doubled pads)** are supported. Extra pads within max(3p, 2.5 mm) of a lane's end pad are joined to it with a straight link. Pads farther out raise `MULTI_DROP_NET`.

## Limits

- One layer per bundle. Vias only where a tap's start pad comes from the other layer; a bundle never changes layer itself (M4 in the spec).
- `entry: "fanout"` is implemented as "start from the given points with no pad shape". How a fanout phase's exits appear to a later phase is still unverified.
- No guard lanes, no mixed-width lanes, no reference-plane gap warning.
- Paths are absolute board coordinates; the `<GuidedBus>` wrapper with port-relative waypoints is future work.

## Development

```bash
bun install
bun test             # 133 tests: geometry, property, routing data, and every spec fixture rendered in tscircuit with DRC
bun run typecheck
bun run render       # renders every fixture to snapshots/*.svg and screenshots/fixtures/*.png
bun scripts/plan-overlay.tsx DIRECT-AUTO out.png   # one fixture, with its guides, planned tree and tap points drawn on top
bun run build
```

`examples/fixtures.tsx` defines every fixture from the spec (G1–G10, E1–E10, D1–D6, I1–I3); each also has its own `examples/<id>.circuit.tsx`. E8 needs a multi-pad connection that tscircuit doesn't currently produce, so it is tested on hand-built routing data in `tests/srj.test.ts`. Snapshots are rendered with `circuit-to-svg`, which produces the same PCB view as `tsci snapshot`.

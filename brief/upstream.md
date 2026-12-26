# Upstream asks

Gaps between what this flow needs and what tscircuit core (0.0.2536) does. Dev moved to core 0.0.2559 on 26 Dec 2026 (bus-lanes-solver 0.0.104, capacity-autorouter 0.0.1192; parallel-bus mode since 0.0.2543); every fixture routes the same, and the gaps below were found on 0.0.2536 and not re-probed. We work round each today; each has a fix we'd suggest. Evidence (probes and pictures) is in the [plan doc](https://claude.ai/artifact/ELvF3AzJ41GNoJaerKg3Ki).

| # | Gap | Our workaround | Suggested fix in tscircuit |
| --- | --- | --- | --- |
| U-1 | `<trace pcbPath>` silently stretches to a moved pad | Saved routes in our own JSON; the key's pads hash reroutes (src/saved.ts) | Store the end pads with the path and raise an error when one moves; optionally reroute it |
| U-2 | `<autoroutingphase pcbTracePaths>` must cover every connection in the phase | Per-bus `saved` inside our phase | Replay the saved connections and hand only the rest to the phase's algorithm |
| U-3 | Saved phase routes don't fall back when invalid; the phase cache is off for `algorithmFn`; exporting a phase's paths fails on some boards (MIXED-4L) | We reroute stale buses ourselves (`SAVED_STALE`, `SAVED_CLASH`) | Reroute an invalid saved connection with a warning instead of failing the phase |
| U-4 | A custom phase's error is one string; warnings can't be returned | Issue tag in the message; warnings stay in the report (D-006) | Let an `algorithmFn` result carry `errors[]` / `warnings[]` with fields, per connection |
| U-5 | A custom phase is all or nothing on traces | We complete with the routed buses and insert the others' errors ourselves when `circuit` is in the config | Accept a result with both traces and per-connection errors |
| U-6 | No hand-off between `<autoroutingphase>`s: an unrouted connection is never taken by a later phase | `unguided: "pass"` runs the default solver inside our phase | Let a phase return unrouted connections to the next one |
| U-7 | Fanout exits: one edge, nominal width, uneven spacing | Our own algorithm through `<breakout autorouter={{ algorithmFn }}>` | Exits on several edges, at the bus's width and pitch, in planar order |
| U-8 | The routing data a phase gets has no port selectors | Read them from `circuit` when it is in the config (src/saved.ts) | Fill `port_selector` on `pointsToConnect` |
| U-9 | An `algorithmFn` phase's output isn't fixed for later phases (only `pcbPath` traces and bus-lanes/dogbone output are), and Pipeline9 plans as if fixed copper took no room, so on a dense board it fails as a whole | Our traces go out with `isFixed`; `routeAroundLanes()` runs the rest with fixed copper as obstacles (D-044) | Let `<autoroutingphase>` mark its output fixed (`preserveOutputTraces`); have Pipeline9 take fixed traces out of node capacity, and leave a connection unrouted rather than fail the phase |

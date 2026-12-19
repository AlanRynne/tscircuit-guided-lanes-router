# Heat-field prototype (probe, not shipped)

Routing guides inferred from a Geodesics-in-Heat field (Crane et al.). Nothing in src/ changes.
Spec: https://claude.ai/artifact/Mkfv2EdEXTWfUbArLxCcX8 · Playground: https://claude.ai/artifact/BS6pNACuMos8RazBAcRnKR

- field.ts: grid, obstacles, heat method (3 steps), EDT, octilinear A* with bend costs and via moves.
- board.ts: SRJ to obstacle shapes and bus ends.
- tree.ts: tap-tree guess on the field (greedy Steiner, joins on straights, trim, capacity rounds).
- negotiate.ts: crossing buses: dip / go around / push the placed bus, priced on the layered field.
- route-p7.tsx `[hand|heat|both]` (source env.sh first), route-cross.tsx, capture.tsx, pic-p7.ts, draw.ts.
- export-playground.ts + playground-entry.ts + playground/: the interactive page.

Results (19 Dec 2026): CROSS-2L 32/32 0 DRC via a priced dip; cross8 variants (dip, push, locked) 24/24 0 DRC.
Mixer p7 tree guess: refused (TREE_NO_ROUTE, 0.5 mm jog too short for corner cuts at source_trace_40).
Pictures: screenshots/heat-field/.

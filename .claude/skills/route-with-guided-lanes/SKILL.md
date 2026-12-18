---
name: route-with-guided-lanes
description: Route a tscircuit board's buses with guided lanes and fix them through the lanes file - run check, apply mechanical fixes, ask design questions, save clean routes. Use when routing, fixing or saving guided buses on a board.
---

# Route a board with guided lanes

The flow and the contract are in brief/flow.md. Guided lanes routes only the buses you guide; the autorouter does the rest.

## Before you start

- Each guided bus is a `<bus>`/`<GuidedBus>`, `<differentialpair>`/`<GuidedPair>` or a `trace`, in an `<autoroutingphase algorithmFn={guidedLanes({ bundles, saved })}>` before the default router.
- Give the config `circuit` when you can: saved routes then name ports as tscircuit selectors.
- A guide's path is drawn by the user, or suggested (`path: "auto"`, `suggestGuides`) and written back into the source as JSON. Don't invent where a bus goes; ask.

## The loop

1. `bun run check board.tsx` (or `bunx guided-lanes check board.tsx`). It writes `board.lanes.json`; exit code 1 means a bus isn't routed.
2. Read each bus in `buses`:
   - `status: "routed"` with no issues: done.
   - an `error` issue: take its first `mechanical` fix and replace the bus's entry in the source with `fix.guide` (the whole guide). If the fix also has `together` (other buses whose saved copper is in its way), drop those buses from `saved` for the next run, and put a planned one back to `path: "auto"`. If it has none, go to step 3.
   - a `warning` (e.g. `AROUND_FORK`): it routed with a compromise. Its mechanical fix writes the way round into the source; ask the user whether to keep it.
   - `info` (e.g. `SNAPPED`, `SAVED_STALE`): nothing to do.
3. A `design` fix is the user's call: put its `question` and `options` (with each `consequence`) to them. Pin assignment comes first when it is offered. Splitting a bus into sub-buses is one of these ("Split it into sub-buses?"): never set `around: "split"` without the user's pick, since it changes the bus's shape and adds vias. When they pick an option that has a `guide`, replace the bus's entry with it.
4. Run `check` again. Stop after 3 rounds with no progress and report what's left, with a picture.
5. When clean, keep `board.lanes.json` beside the board and pass it back: `guidedLanes({ bundles: guidesOf(file), saved: file.buses })`. Clean buses then replay unchanged; a bus whose guide, pads or rules change reroutes by itself with a `SAVED_STALE` note.

## Reporting

Show a picture of the board with the guides drawn on top for any result (`overlayGuides` in scripts/guides-snapshot.tsx in this repo). Name issues by their id and code (`H-1 BUNDLE_DOES_NOT_FIT`).

# guided-lanes

A routing phase for tscircuit: buses, pairs and single nets routed as lanes along a guide the designer draws, before the autorouter. **Not a general router.**

## Read first

- **brief/** is the source of truth: [product](brief/product.md), [flow](brief/flow.md) (incl. the agent contract), [user stories](brief/user-stories.md), [scope](brief/scope.md), [decisions](brief/decisions.md), [roadmap](brief/roadmap.md), [upstream asks](brief/upstream.md). Where an older plan, PR or thread disagrees, the brief wins.
- README.md is the reference for every option; docs/NOTES.md is background on what tscircuit sends a phase.

## Commands

| | |
| --- | --- |
| `bun install` | dependencies |
| `bun run test` | quick suite (~2 min; includes the brief sync test) |
| `bun run test:all` | with slow fixtures (`SLOW=1`); over 10 min, so run it in the evening (from 8 PM CET, outside 6-9 AM Pacific) |
| `bun run typecheck` | tsc (node_modules errors are pre-existing; only `src/` and `tests/` lines matter) |
| `bun run schema` | regenerate schema/lanes-file.schema.json after changing src/lanes-file.ts or the types it uses (a test fails when stale) |
| `bun run check <board.tsx>` | the agent command: writes `<board>.lanes.json` |
| `bun scripts/guides-snapshot.tsx <FIXTURE> out.png` | a PCB picture with the guides drawn on top |

## Rules

- **Branches and PRs.** PRs target `dev`, never `main` (a release is a PR from dev to main, only when Alan says). Open PRs as drafts. Merging into dev needs Alan's OK.
- **Pictures.** Every PR that changes routing output has before/after screenshots in its description, and every routing image from this router has its guides drawn clearly on top (`overlayGuides` in scripts/guides-snapshot.tsx). Commit them under `screenshots/<topic>/` and link `…/blob/<branch>/<path>?raw=true`. Never report a routing result as numbers alone.
- **Brief in sync.** A change to behaviour the brief describes updates brief/ in the same PR. New decision: next `D-0nn` in brief/decisions.md; a changed one is marked superseded, not rewritten; a dropped feature goes in its Retired table with an `absent:` check. The Stop hook in .claude/ asks for this when `src/` changed and `brief/` didn't.
- **Read from the board.** Widths, clearances, via sizes and length rules come from tscircuit; never duplicate them in our config (D-008).
- **The contract round-trips.** Returned guides with `relax: false`, and saved routes, must give the same copper on every fixture (tests/roundtrip-*.test.tsx). Keep it so.
- **Errors are product.** A new refusal gets an error code in src/errors.ts with a one-line fix, and specific fixes in `fixesFor` (src/issues.ts) where it can: a mechanical fix is a whole replacement guide.
- Don't evaluate tscircuit's own `autorouter="bus-lanes"` as a competitor: it is what this replaces.

## Code map

- src/index.ts: `guidedLanes()` (the algorithmFn), `solveGuidedLanes()`, error tagging, report hook.
- src/solver.ts: the phase: setup, partial results, saved replay, negotiation, report.
- src/pipeline.ts: one bus: stage 1 (src/router.ts), relax, tune, recheck.
- src/guide.ts: returned guides. src/issues.ts: issues and fixes. src/lanes-file.ts + src/cli.ts: the lanes file and `check`. src/saved.ts: saved routes and keys.
- Planners: src/autopath.ts (`path: "auto"`), src/tree.ts, src/suggest-guides.ts. Going round things: src/around.ts. Fit check: src/fit.ts.
- examples/fixtures.tsx: every fixture; tests/fixtures/harness.tsx `renderWithLanes` renders one through tscircuit.

## Skills

- `.claude/skills/route-with-guided-lanes`: the agent loop for a board (check, fix, save).
- `.claude/skills/guided-lanes-change`: making a change to this repo (tests, brief, pictures, PR).

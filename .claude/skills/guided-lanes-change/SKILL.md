---
name: guided-lanes-change
description: Make a change to the guided-lanes router repo the way this project works - brief check, code, tests, round trips, pictures with guides, draft PR into dev. Use for any feature, fix or refactor in this repo.
---

# Make a change to guided lanes

1. **Brief first.** Read brief/scope.md and brief/decisions.md. If the change contradicts a decision or a Retired entry, stop and ask Alan; don't work round it. Plans go to Alan for review before build work starts.
2. **Branch** from `dev`. Code it. Read rules from the board, never add a config value that duplicates one (D-008).
3. **Refusals.** A new failure gets a code in src/errors.ts, a fix line, and specific fixes in `fixesFor` (src/issues.ts) where it can. Warnings and notes go in `WARNING_CODES` and brief/flow.md.
4. **Tests.**
   - `bun run test` (quick). After a failure, re-run only the failing files while you fix.
   - The round-trip suite must stay green: returned guides and saved routes give the same copper.
   - Changed src/lanes-file.ts or its types: `bun run schema`.
   - Slow fixtures and the full suite (`bun run test:all`, over 10 min) run in the evening, from 8 PM CET.
5. **Brief.** Update brief/ in the same branch when behaviour it describes changes: a new decision gets the next `D-0nn`; a changed one is marked superseded; a removed feature goes in Retired with an `absent:` check. `tests/brief.test.ts` must pass.
6. **Pictures.** If routing output changes: before/after PNGs with guides on top (`bun scripts/guides-snapshot.tsx <FIXTURE> out.png`, or `overlayGuides` for custom boards), committed under `screenshots/<topic>/`.
7. **PR.** Draft PR into `dev` with what changed, tests run (with counts) and the before/after pictures. Merging needs Alan's OK.

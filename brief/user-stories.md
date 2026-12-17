# User stories

Each story names how we check it holds today. "Planned" means it is on the [roadmap](roadmap.md), not built.

## PCB designer

| As a designer, I want to... | So that... | Checked by |
| --- | --- | --- |
| draw a path for a bus and get N lanes at an exact pitch along it | my critical buses run where I decided | the fixtures (`tests/fixtures.test.tsx`), DRC on every render; on real boards, the designer benchmark (bench/designer/run.ts, D-016) |
| have widths, clearances and length rules come from my board | I set them once, in tscircuit | `tests/rules.test.tsx`; D-008 |
| be told exactly why a bus can't route and what would fix it | I change the design, not guess | `tests/issues.test.tsx` |
| keep the buses that routed when one fails | one problem doesn't hide the rest | `tests/issues.test.tsx` (partial results) |
| keep a route I like while I edit elsewhere on the board | it doesn't move under me | `tests/saved.test.tsx`, round-trip suite |
| run a breakout before my lanes where pins can't be reached directly | dense parts still get clean buses | `tests/fanout.test.tsx`; planned: the `<breakout>` seam (D-010) |
| match lengths or delays across a bus, with guard lanes and impedance targets | high-speed buses meet their rules | `tests/tune.test.tsx`, `tests/delay.test.tsx`, `tests/guard.test.tsx`, `tests/impedance.test.tsx` |

## AI agent

| As an agent, I want to... | So that... | Checked by |
| --- | --- | --- |
| run one command and get one JSON file for the board | I don't parse logs | `tests/lanes-file.test.tsx` (`check`, schema) |
| get the guide each bus was actually routed on, in the shape I pass in | I edit it instead of re-deriving it | round-trip suite (`tests/roundtrip-*.test.tsx`) |
| apply a mechanical fix by swapping one guide | I fix without understanding the geometry | fix-loop test in `tests/lanes-file.test.tsx`; the designer benchmark's refusal grade counts how often it works (D-016) |
| put design questions to my user with ready options | the user decides, not me | `tests/issues.test.tsx` |
| replay clean buses and reroute only what changed | runs are fast and stable | `tests/saved.test.tsx` |
| validate the file against a published schema | I trust its shape | `schema/lanes-file.schema.json`, `tests/lanes-file.test.tsx` |

## tscircuit maintainer

| As a maintainer, I want to... | So that... | Checked by |
| --- | --- | --- |
| see guided lanes use tscircuit's own seams and formats | it composes with the rest of the board | saved routes parse with core's `fanoutTracePath` (`tests/saved.test.tsx`) |
| get concrete upstream asks with evidence | gaps get fixed at the source | [upstream.md](upstream.md) |

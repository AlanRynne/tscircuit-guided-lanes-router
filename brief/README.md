# Project brief

What guided lanes is, who it is for, how it is used, what it covers and what it doesn't, and the decisions behind it. **This folder is the source of truth.** Where an older doc, plan, PR or thread says otherwise, this folder wins. `docs/NOTES.md` keeps the technical background (what tscircuit sends a phase, probes); the README keeps the reference for each option.

| File | What it holds |
| --- | --- |
| [product.md](product.md) | The pitch, who it is for, and what makes it worth using |
| [flow.md](flow.md) | The board design flow, the agent loop, and the contract an agent reads and writes |
| [user-stories.md](user-stories.md) | What each kind of user does with it, and how we check it works |
| [scope.md](scope.md) | What we cover, what we don't, and why |
| [decisions.md](decisions.md) | Decisions in force, by id, with the retired ones that must not come back |
| [roadmap.md](roadmap.md) | Order of work and where each step stands |
| [upstream.md](upstream.md) | Gaps in tscircuit we work round, and the fix we'd ask for |

## Keeping it in sync

- A PR that changes behaviour a brief file describes updates that file in the same PR. A new decision gets a new id in decisions.md; a changed one is marked superseded, never silently edited.
- `tests/brief.test.ts` fails when the brief and the code drift apart:
  - every file path the brief names exists;
  - every field of the lanes file (`schema/lanes-file.schema.json`) is described in flow.md;
  - every issue code (errors, warnings and notes) is listed in flow.md;
  - every decision has a unique id and date, and the code paths it names exist;
  - every retired feature in decisions.md is still absent from the code it names.
- A Claude Code Stop hook (`.claude/hooks/brief-check.sh`, set in `.claude/settings.json`) covers what a test can't judge: meaning. When code under `src/` changed on a branch and `brief/` didn't, it stops Claude once and asks it to read the brief against the diff, then update it or say why it's unaffected.

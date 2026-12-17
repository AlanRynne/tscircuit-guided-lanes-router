# Product

## The pitch

You draw where the important buses go; guided lanes lays them in cleanly, or tells you exactly what to change. It is one stage of a tscircuit board, not a general router.

## What it is

A routing phase for [tscircuit](https://tscircuit.com): `guidedLanes()` returns an `algorithmFn` for `<autoroutingphase>`. Given a guide (a path drawn on the board, as JSON), it routes a bus, a differential pair or a single net as N lanes at an exact pitch along that path, by the board's own rules, before the general autorouter runs. What it leaves is a board the autorouter finishes more easily.

## Who it is for

- **PCB designers using tscircuit** who know where their critical buses (memory, high-speed links, matched groups) should run and want them laid in cleanly and repeatably.
- **AI agents designing boards** in tscircuit. They need routing they can steer with data and errors they can act on without guessing.
- **The tscircuit team**, as a targeted alternative where their built-in bus routing falls short. We extend tscircuit patterns (`<bus>`, `<differentialpair>`, `<breakout>`, saved paths); we don't replace them.

## Why it is worth using

1. **Control.** The guide is the designer's intent. The router never wanders: it follows the guide or refuses.
2. **Errors you can act on.** Every refusal says what went wrong, whether it is fixable, and how. A mechanical fix is a whole replacement guide an agent can swap in; a design fix is a question with options for the user. This is a key value for agents.
3. **Round trips.** What comes back (the guide used, saved routes, issues) is JSON in the same shape that goes in, so a run can be edited and fed back, or replayed unchanged.
4. **Read from the board.** Widths, clearances, via sizes and length rules come from tscircuit, never duplicated in our config (zero drift).

## What it is not

Not a general autorouter, not a replacement for tscircuit's own features, and not a black box: see [scope.md](scope.md).

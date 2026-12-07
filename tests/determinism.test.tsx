import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { allFixtures } from "../examples/fixtures"
import { renderWithLanes, type RenderResult } from "./fixtures/harness"
import { slowTest } from "./helpers/slow"

// Every test renders a board twice in tscircuit.
setDefaultTimeout(120_000)

/** The boards the auto planner takes longest over: rendered twice with SLOW=1 only (as in fixtures.test.tsx). */
const SLOW_FIXTURES = ["MATRIX-AUTO", "DIRECT-AUTO", "DIRECT-AUTO-SUGGESTED", "STAGGER-AUTO", "STAGGER-SQUARE", "CROSS-2L"]

/** What a render produced, as bytes: every trace, every error message, and the report. */
const bytes = (r: RenderResult) =>
  JSON.stringify({
    traces: r.traces,
    errors: r.errors.map((e) => e.message),
    report: r.report,
  })

/**
 * Stable output (Phase 4 S): the same board and config give byte-identical traces and reports, render after
 * render. No Map-order or float drift: a locked route (`lock`) relies on it, and so does a reviewable diff.
 */
describe("determinism: every fixture renders byte-identically twice", () => {
  for (const f of allFixtures) {
    const slow = SLOW_FIXTURES.includes(f.id)
    ;(slow ? slowTest : test)(f.id, async () => {
      const a = bytes(await renderWithLanes(f.board, f.bundles, f.options))
      const b = bytes(await renderWithLanes(f.board, f.bundles, f.options))
      expect(b.length).toBe(a.length)
      expect(b === a).toBe(true)
    }, slow ? 600_000 : undefined)
  }
})

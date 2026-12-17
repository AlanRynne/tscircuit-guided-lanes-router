import { describe, test } from "bun:test"

/**
 * Slow tests (fuzz runs, the mixer board, the heaviest planner and render cases) run only with SLOW=1:
 * `bun run test` is the quick suite, `bun run test:all` (SLOW=1 bun test) is everything.
 */
export const SLOW = !!process.env.SLOW && process.env.SLOW !== "0"
export const slowTest = test.skipIf(!SLOW)
export const slowDescribe = describe.skipIf(!SLOW)

/**
 * The boards the auto planner takes longest over (STAGGER-SQUARE takes minutes with relax checked twice under
 * full-suite load). Tests that render every fixture give these a long timeout and run them with SLOW=1 only.
 */
export const SLOW_FIXTURES = ["MATRIX-AUTO", "DIRECT-AUTO", "DIRECT-AUTO-SUGGESTED", "STAGGER-AUTO", "STAGGER-45", "STAGGER-SQUARE", "CROSS-2L"]
/** Timeout for a slow fixture's test (ms). */
export const SLOW_FIXTURE_TIMEOUT = 600_000

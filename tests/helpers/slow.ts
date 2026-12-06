import { describe, test } from "bun:test"

/**
 * Slow tests (fuzz runs, the mixer board, the heaviest planner and render cases) run only with SLOW=1:
 * `bun run test` is the quick suite, `bun run test:all` (SLOW=1 bun test) is everything.
 */
export const SLOW = !!process.env.SLOW && process.env.SLOW !== "0"
export const slowTest = test.skipIf(!SLOW)
export const slowDescribe = describe.skipIf(!SLOW)

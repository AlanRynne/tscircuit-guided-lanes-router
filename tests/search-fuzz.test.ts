import { expect, test } from "bun:test"
import { GuidedLanesError, planBundle, solveGuidedLanes, type BundleConfig } from "../src"
import { SLOW } from "./helpers/slow"
import { framePath, minGap, mirrorY, rotate90, renderBoard, same, type Frame, type P, type Spec } from "./helpers/plan"

/**
 * Seeded fuzz for the search planner: random pads on both sides of a trunk along y = 0, random
 * rectangular obstacles, random end side. Every board must plan and route with clear copper, or fail
 * with one of the planner's own errors; never another exception, never slow.
 */
// SWAP_NO_ROOM: pins wired against the tree's order, and no straight long enough to swap the lanes back.
const OK_CODES = ["TREE_NO_ROUTE", "LANE_ORDER_MISMATCH", "SWAP_NO_ROOM", "PITCH_TOO_SMALL"]
// A small sample in the quick suite; all 150 boards with SLOW=1.
const BOARDS = SLOW ? 150 : 20

const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

// End side: the trunk runs east (end at x = 30), west, north or south by changing the board's frame.
const mirrorX: Frame = { pt: ([x, y]) => [-x, y] }
const rotateBack: Frame = { pt: ([x, y]) => [y, -x], swap: true }
const frames = [same, mirrorX, mirrorY, rotate90, rotateBack]

const trunk = [{ x: -24, y: 0 }, { x: 25, y: 0 }]

const board = (seed: number) => {
  const r = rng(seed)
  const int = (a: number, b: number) => a + Math.floor(r() * (b - a + 1))
  const round = (x: number) => Math.round(x * 10) / 10
  const n = int(2, 5)
  const pads: P[] = []
  while (pads.length < n) {
    const side = r() < 0.5 ? -1 : 1
    const q: P = [round(-22 + r() * 40), side * round(4 + r() * 20)]
    if (pads.every((o) => Math.abs(o[0] - q[0]) >= 2.2 || Math.abs(o[1] - q[1]) >= 2.2)) pads.push(q)
  }
  const obstacles: { at: P; w: number; h: number }[] = []
  for (let tries = 0, want = int(0, 4); obstacles.length < want && tries < 50; tries++) {
    const o = { at: [round(-30 + r() * 52), round(-26 + r() * 52)] as P, w: round(1 + r() * 14), h: round(0.4 + r() * 6) }
    // Not on a pad (with room round it), and not across the trunk's ends or the end row.
    const hit = (q: P, m: number) => Math.abs(q[0] - o.at[0]) < o.w / 2 + m && Math.abs(q[1] - o.at[1]) < o.h / 2 + m
    if (pads.some((q) => hit(q, 1.8)) || hit([30, 0], 6) || hit([25, 0], 3) || hit([-24, 0], 2)) continue
    obstacles.push(o)
  }
  const spec: Spec = { starts: pads.map((at, i) => ({ name: `p${i}`, at })), obstacles }
  return { spec, frame: frames[int(0, frames.length - 1)]! }
}

// Square runs, and 45° runs (diagonal steps, merges at 45°) on the same boards.
for (const runs of ["square", "45"] as const)
test(`search planner fuzz (${runs} runs): ${BOARDS} seeded boards plan and route clear, or fail with a planner error`, () => {
  const outcome: Record<string, number> = {}
  const slow: string[] = []
  for (let seed = 1; seed <= BOARDS; seed++) {
    const { spec, frame } = board(seed)
    const t0 = performance.now()
    const cfg: BundleConfig = { bus: "BUS", path: framePath(trunk, frame), entry: "taps", maxUncoupled: "20mm", tree: { planner: "search", thorough: false, gridStep: 1, runs } as any }
    let result = "ok"
    try {
      // The free plan's order, wired onto the end pins, then plan and route with those pins.
      const free = planBundle(renderBoard(spec, frame), { ...cfg, tree: { planner: "search", pins: "free", thorough: false, gridStep: 1, runs } as any })
      const wired: Spec = { ...spec, endOrder: { BUS: [...free.order].reverse() } }
      const srj = renderBoard(wired, frame)
      const { traces } = solveGuidedLanes(srj, { bundles: [cfg] })
      expect(traces.length).toBe(srj.connections.length)
      expect(minGap(traces)).toBeGreaterThan(0.15 - 1e-6)
    } catch (err) {
      if (!(err instanceof GuidedLanesError) || !OK_CODES.includes(err.code)) throw new Error(`seed ${seed}: unexpected ${err instanceof Error ? err.stack : err}`)
      result = err.code
    }
    outcome[result] = (outcome[result] ?? 0) + 1
    if (process.env.FUZZ_LOG) console.log(seed, result, (performance.now() - t0).toFixed(0))
    const ms = performance.now() - t0
    if (ms >= 5000) slow.push(`seed ${seed}: ${ms.toFixed(0)} ms`)
  }
  console.log(`fuzz outcomes (${runs})`, JSON.stringify(outcome))
  expect(slow).toEqual([])
}, 120_000)

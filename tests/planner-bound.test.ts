import { describe, expect, test } from "bun:test"
import { PlanBounded, planTree, type TreeProblem } from "../src/tree"
import { withTiming } from "../src/perf"

/**
 * Part 5 of the performance plan: a later seed gives up once its tree costs clearly more than the plan
 * another seed found, and the planner's grids and searches are shared between 45° and square plans.
 */
const pad = (key: string, x: number, y: number) => ({ key, pos: { x, y }, half: () => 0.3, own: new Set<number>() })
const problem = (extra: Partial<TreeProblem> = {}): TreeProblem => ({
  starts: [pad("a", -12, -6), pad("b", -8, -6), pad("c", -4, -6)],
  end: { x: 30, y: 0 },
  endDir: { x: 1, y: 0 },
  tail: 3,
  obstacles: [],
  copper: [],
  guides: [[{ x: -20, y: 0 }, { x: 30, y: 0 }]],
  width: 0.2,
  pitch: 0.6,
  clearance: 0.15,
  maxLeg: 5,
  minRun: (n) => 1 + 0.3 * n,
  tapRun: (n) => 1.2 + 0.15 * n,
  tapBack: (n) => 0.5 + 0.15 * n,
  exitBase: 0.6,
  jog: 0.6,
  maxUncoupled: 6,
  bounds: { minX: -40, maxX: 40, minY: -30, maxY: 30 },
  merge: 0.5,
  guideWeight: 0.5,
  bendCost: 2,
  step: 0.5,
  rounds: 4,
  ...extra,
})

describe("search planner: bound from another seed", () => {
  test("a bound with room to spare changes nothing", () => {
    const P = problem()
    const free = planTree(P)
    expect(planTree({ ...P, bound: free.cost * 1.1 })).toEqual(free)
  })

  test("the build is checked as lines go in, before rip-up rounds take cost back: a bound at the plan's own cost can drop it", () => {
    // Here the three lines placed cost 70, the plan after rounds 60: 70 > 1.1 × 60. With a plan in hand
    // from another seed, the price is a dearer plan, never a failed one (see BOUND_SLACK).
    const P = problem()
    const free = planTree(P)
    expect(() => planTree({ ...P, bound: free.cost })).toThrow(PlanBounded)
  })

  test("a tree dearer than the bound gives up with PlanBounded", () => {
    const P = problem()
    const free = planTree(P)
    expect(() => planTree({ ...P, bound: free.cost / 2 })).toThrow(PlanBounded)
  })

  test("with fixed pins too, and the error says why", () => {
    const P = problem({ endOrder: ["c", "b", "a"] })
    let err: unknown
    try {
      planTree({ ...P, bound: 1 })
    } catch (e) {
      err = e
    }
    expect(err).toBeInstanceOf(PlanBounded)
    expect((err as Error).message).toContain("best plan")
  })
})

describe("search planner: 45° and square grids side by side", () => {
  test("a square plan in between doesn't evict the 45° grid: the second 45° plan replays its searches", () => {
    const P = problem({ diagonal: true })
    const run = (q: TreeProblem) => {
      let plan: unknown
      const t = withTiming(true, () => (plan = planTree(q)))
      return { plan, counts: t.timing!.counts }
    }
    const first = run(P)
    run({ ...P, diagonal: false })
    const again = run({ ...P })
    expect(again.plan).toEqual(first.plan)
    expect(again.counts.searchesReplayed ?? 0).toBeGreaterThan(first.counts.searchesReplayed ?? 0)
  })
})

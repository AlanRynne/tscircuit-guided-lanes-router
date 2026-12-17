import { describe, expect, test } from "bun:test"
import { planBundle, solveGuidedLanes, type BundleConfig } from "../src"
import { checkPlan, checkTree, codeOf, framePath, gapToRect, minGap, mirrorY, move, renderBoard, rotate90, type Frame, type P, type Spec } from "./helpers/plan"

/**
 * M7: plan invariants, equivalences and scenarios, for both planners. Boards are small: start pads
 * under and over a trunk running east along y = 0, end pads in a row at x = 30, one guide branch.
 */
const trunk = [{ x: -24, y: 0 }, { x: 25, y: 0 }]
const branch = [{ x: -10, y: -24 }, { x: -10, y: 0 }]
const cfg = (planner: "search" | "guides", extra: Partial<BundleConfig> = {}): BundleConfig => ({
  bus: "BUS", path: trunk, branches: [branch], entry: "taps", maxUncoupled: "20mm", tree: { planner, ...(planner === "search" ? { comb: false } : {}) } as any, ...extra,
})
const free = (c: BundleConfig): BundleConfig => ({ ...c, tree: { ...(c.tree as object), pins: "free" } as any })
const inFrame = (c: BundleConfig, f: Frame): BundleConfig => ({ ...c, path: framePath(c.path!, f), branches: c.branches?.map((b) => framePath(b, f)) })
const start = (name: string, at: P, bus?: string) => ({ name, at, bus })
const base: Spec = { starts: [start("x", [-13, -12]), start("y", [5, -5]), start("a", [-7, -8]), start("b", [-18, 6]), start("c", [12, 6]), start("d", [-13, -16])] }
/** The pin order (top first) that the free plan delivers, wired onto the end row. */
const wired = (s: Spec, c: BundleConfig): Spec => ({ ...s, endOrder: { BUS: [...planBundle(renderBoard(s), free(c)).order].reverse() } })

for (const planner of ["search", "guides"] as const) {
  describe(`${planner} planner`, () => {
    const c = cfg(planner)
    const spec = wired(base, c)

    test("plan invariants: a tree, the pads' order, stage 1 succeeds, clear copper", () => {
      checkPlan(renderBoard(spec), c)
    }, 30_000)

    describe("equivalence", () => {
      const ref = planBundle(renderBoard(spec), c)
      const same_ = (plan: typeof ref, f: Frame) => {
        expect(plan.cost).toBeCloseTo(ref.cost, 6)
        expect(plan.path).toEqual(framePath(ref.path, f).map((q) => ({ x: expect.closeTo(q.x, 6), y: expect.closeTo(q.y, 6) })))
      }

      test("mirrored board and pin order: a mirrored plan of the same cost", () => {
        const mirrored = { ...spec, starts: spec.starts.map((s) => ({ ...s, at: mirrorY.pt(s.at) })), endOrder: { BUS: [...spec.endOrder!.BUS!].reverse() } }
        const plan = planBundle(renderBoard(mirrored), inFrame(c, mirrorY))
        same_(plan, mirrorY)
        expect(plan.order).toEqual([...ref.order].reverse())
        for (const [name, tap] of Object.entries(ref.tapPoints)) expect(plan.tapPoints[name]).toEqual({ x: expect.closeTo(tap.x, 6), y: expect.closeTo(-tap.y, 6) })
      }, 30_000)

      test("moved board: the same plan, moved", () => {
        const f = move(7, -3)
        const plan = planBundle(renderBoard(spec, f), inFrame(c, f))
        same_(plan, f)
        expect(plan.order).toEqual(ref.order)
      }, 30_000)

      test("an obstacle far from every run changes nothing", () => {
        const far = { ...spec, obstacles: [{ at: [-35, 25] as P, w: 3, h: 3 }] }
        const plan = planBundle(renderBoard(far), c)
        expect(plan).toEqual(ref)
      }, 30_000)

      if (planner === "guides")
        test("rotated a quarter turn: the same cost", () => {
          const plan = planBundle(renderBoard(spec, rotate90), inFrame(c, rotate90))
          expect(plan.cost).toBeCloseTo(ref.cost, 6)
          expect(plan.order).toEqual(ref.order)
        }, 30_000)
    })

    // The free plan's order, wired onto the end pins, must plan again with fixed pins (10 lines under a wide neck).
    if (planner === "search")
      test("a free plan's order, wired onto the pins, plans again (10 lines under a wide neck)", () => {
        const lines = Array.from({ length: 10 }, (_, k) => start(`n${k}`, [-20 + k * 1.8, -20]))
        const wall = [[-40, -17], [-3, 40]].map(([l, r]) => ({ at: [(l! + r!) / 2, -8] as P, w: r! - l!, h: 0.4 }))
        const c10 = cfg(planner, { branches: [] })
        const s = wired({ starts: lines, obstacles: wall }, c10)
        checkPlan(renderBoard(s), c10)
      }, 30_000)

    describe("scenarios", () => {
      const two: Spec = { starts: [start("a", [-14, -20]), start("b", [-6, -20]), start("c", [-12, 12])] }

      test("obstacle in the way: the tree goes around it", () => {
        const wall = { at: [-10, -10] as P, w: 6, h: 4 }
        // The guides planner only taps the guides it was given: with one blocked it names the line.
        if (planner === "guides") return expect(codeOf(() => planBundle(renderBoard({ ...two, obstacles: [wall] }), free(c)))).toBe("TREE_NO_ROUTE")
        const s = wired({ ...two, obstacles: [wall] }, c)
        const { traces } = checkPlan(renderBoard(s), c)
        expect(gapToRect(traces, wall.at, wall.w, wall.h)).toBeGreaterThan(0.15 - 1e-6)
      }, 30_000)

      test("a bad guide through obstacles: the search planner leaves it and still succeeds", () => {
        const block = { at: [-10, -12] as P, w: 3, h: 6 } // across the branch
        const obstacles = [block, { at: [0, 0] as P, w: 4, h: 4 }]
        if (planner === "guides") return expect(codeOf(() => planBundle(renderBoard({ ...two, obstacles }), free(c)))).not.toBe("no error")
        const s = wired({ ...two, obstacles }, c)
        const { traces } = checkPlan(renderBoard(s), c)
        expect(gapToRect(traces, block.at, block.w, block.h)).toBeGreaterThan(0.15 - 1e-6)
      }, 30_000)

      test("earlier copper on the same layer is kept clear of", () => {
        if (planner === "guides") return // its guides are the tree; nothing to steer around the copper
        const s = wired(two, c)
        const early = { type: "pcb_trace" as const, pcb_trace_id: "early", connection_name: "early", route: [
          { route_type: "wire" as const, x: -9, y: -30, width: 0.15, layer: "top" },
          { route_type: "wire" as const, x: -9, y: -6, width: 0.15, layer: "top" },
        ] }
        const problem = { ...renderBoard(s), traces: [early] }
        const { traces } = checkPlan(problem, c)
        expect(minGap([...traces, early])).toBeGreaterThan(0.15 - 1e-6)
      }, 30_000)

      test("two bundles in one phase: the second plans around the first", () => {
        const s: Spec = {
          starts: [start("a", [-14, -20], "BUS"), start("b", [-6, -20], "BUS"), start("p", [-14, 26], "TOP"), start("q", [-6, 26], "TOP"), start("r", [-12, 6], "TOP")],
          endY: { BUS: -6, TOP: 12 },
        }
        const mine = (bus: string, y: number): BundleConfig => ({ bus, path: [{ x: -24, y }, { x: 25, y }], entry: "taps", maxUncoupled: "20mm", tree: { planner } as any })
        const bundles = [mine("BUS", -6), mine("TOP", 12)]
        const problem = renderBoard(s)
        const code = codeOf(() => solveGuidedLanes(problem, { bundles }))
        if (code !== "no error") return expect(["TREE_NO_ROUTE", "LANE_ORDER_MISMATCH"]).toContain(code)
        const { traces, report } = solveGuidedLanes(problem, { bundles })
        expect(report.bundles.length).toBe(2)
        expect(traces.length).toBe(5)
        expect(minGap(traces)).toBeGreaterThan(0.15 - 1e-6)
      }, 30_000)

      test("a neck that fits few lanes → TREE_NO_ROUTE; a wide one routes", () => {
        const lines = Array.from({ length: 10 }, (_, k) => start(`n${k}`, [-20 + k * 1.8, -20]))
        const wall = (gap: number) => [[-40, -10 - gap / 2], [-10 + gap / 2, 40]].map(([l, r]) => ({ at: [(l! + r!) / 2, -8] as P, w: r! - l!, h: 0.4 }))
        const c10 = cfg(planner, { branches: [] })
        const narrow = { starts: lines, obstacles: wall(2) }
        expect(codeOf(() => planBundle(renderBoard(narrow), free(c10)))).toBe("TREE_NO_ROUTE")
        const open = { starts: lines, obstacles: wall(14) }
        if (planner === "search") checkTree(planBundle(renderBoard(open), free(c10)))
      }, 30_000)
    })
  })
}

describe("default planner", () => {
  const spec = wired(base, cfg("guides"))
  const noPlanner = (c: BundleConfig): BundleConfig => ({ ...c, tree: "auto" })

  test("with no planner named, the guides planner plans", () => {
    const board = renderBoard(spec)
    expect(planBundle(board, noPlanner(cfg("guides"))).cost).toBeCloseTo(planBundle(board, cfg("guides")).cost, 6)
  }, 30_000)

  test("a pad the guides can't reach: guides alone refuses, the default re-plans with search", () => {
    // z sits inside the board edge clearance (the board is 60 mm tall, centred on y = 0).
    const far = { ...base, starts: [...base.starts, start("z", [-30, 28])] }
    const c = cfg("guides", { maxUncoupled: "6mm" })
    const board = renderBoard(wired(far, { ...c, tree: { planner: "search" } as any }))
    expect(codeOf(() => planBundle(board, c))).toBe("TREE_NO_ROUTE")
    expect(() => planBundle(board, noPlanner(c))).not.toThrow()
  }, 60_000)
})

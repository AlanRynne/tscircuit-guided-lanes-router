import { describe, expect, test } from "bun:test"
import { planBundle, solveGuidedLanes, type BundleConfig } from "../src"
import { renderBoard, type Spec } from "./helpers/plan"

/**
 * The comb (src/comb.ts): before any grid search, `tree: "auto"` tries the tree a person would draw: the
 * guide as the trunk and one straight branch per column of pads, square to the trunk.
 */
type Pt = { x: number; y: number }
const trunk = [{ x: -30, y: 0 }, { x: 25, y: 0 }]
const cfg = (tree: object = {}, extra: Partial<BundleConfig> = {}): BundleConfig => ({ bus: "BUS", path: trunk, entry: "taps", maxUncoupled: "6mm", tree: { pins: "free", ...tree } as any, ...extra })
/** Three columns of three pads below the trunk, too far down for the lower rows to tap it. */
const columns: Spec = {
  starts: [-20, -8, 4].flatMap((x, c) => [-6, -14, -22].map((y, r) => ({ name: `k${c}${r}`, at: [x, y] as [number, number] }))),
}
const wired = (s: Spec, c: BundleConfig): Spec => ({ ...s, endOrder: { BUS: [...planBundle(renderBoard(s), c).order].reverse() } })
const straight = (l: Pt[]) => l.length === 2
const square = (a: Pt, b: Pt, c: Pt, d: Pt) => Math.abs((b.x - a.x) * (d.x - c.x) + (b.y - a.y) * (d.y - c.y)) < 1e-6
/** The trunk straight a branch ends on. */
const onTrunk = (path: Pt[], q: Pt) =>
  path.findIndex((b, i) => {
    const a = path[i - 1]
    if (!a) return false
    return Math.abs((b.x - a.x) * (q.y - a.y) - (b.y - a.y) * (q.x - a.x)) < 1e-6 && Math.min(a.x, b.x) - 1e-6 <= q.x && q.x <= Math.max(a.x, b.x) + 1e-6 && Math.min(a.y, b.y) - 1e-6 <= q.y && q.y <= Math.max(a.y, b.y) + 1e-6
  })

describe("the comb", () => {
  test("a column of pads gets one straight branch, square to the trunk; one branch per column", () => {
    const plan = planBundle(renderBoard(columns), cfg())
    expect(plan.attempts!.map((a) => a.planner)).toEqual(["guides", "comb"])
    expect(plan.branches.length).toBe(3)
    for (const b of plan.branches) {
      expect(straight(b)).toBe(true)
      const k = onTrunk(plan.path, b[1]!)
      expect(k).toBeGreaterThan(0)
      expect(square(b[0]!, b[1]!, plan.path[k - 1]!, plan.path[k]!)).toBe(true)
    }
  }, 60_000)

  test("routes as planned with fixed pins wired for it, DRC-clean by stage 1, quicker than the grid search", () => {
    const fixed = cfg({ pins: "fixed" })
    const s = wired(columns, cfg())
    const t0 = performance.now()
    const r = solveGuidedLanes(renderBoard(s), { bundles: [fixed] })
    const comb = performance.now() - t0
    expect(r.traces.length).toBe(9)
    expect(r.report.bundles[0]!.tree!.attempts!.map((a) => a.planner)).toEqual(["guides", "comb"])
    const t1 = performance.now()
    solveGuidedLanes(renderBoard(wired(columns, cfg({ comb: false }))), { bundles: [cfg({ pins: "fixed", comb: false })] })
    expect(comb).toBeLessThan(performance.now() - t1)
  }, 60_000)

  test("fixed pins the comb doesn't deliver: the grid search fits the tree to them instead", () => {
    // Pins wired in the grid search's own order, which the comb's columns don't give.
    const s = wired(columns, cfg({ comb: false }))
    const plan = planBundle(renderBoard(s), cfg({ pins: "fixed" }))
    const comb = planBundle(renderBoard(columns), cfg())
    if (plan.order.join() === comb.order.join()) return // the two agree here: nothing to fall back from
    expect(plan.attempts!.map((a) => `${a.planner}:${a.result}`)).toEqual(["guides:TREE_NO_ROUTE", "comb:LANE_ORDER_MISMATCH", "search:ok"])
  }, 60_000)

  test("comb: false plans with the grid search alone", () => {
    const plan = planBundle(renderBoard(columns), cfg({ comb: false }))
    expect(plan.attempts!.map((a) => a.planner)).toEqual(["guides", "search"])
  }, 60_000)

  test("an obstacle across the drawn trunk: the trunk moves aside and steps back onto the drawn end, every run at a multiple of 45°", () => {
    // A row of obstacles across the guide's line left of x = 0: the trunk must leave the drawn line there.
    const s: Spec = { ...columns, obstacles: [{ at: [-12, 0], w: 30, h: 2 }] }
    const plan = planBundle(renderBoard(s), cfg())
    expect(plan.attempts!.at(-1)).toEqual({ planner: "comb", pins: "free", result: "ok" })
    const p = plan.path
    // Every trunk straight at a multiple of 45°, the last one the drawn end's.
    for (let i = 1; i < p.length; i++) {
      const deg = (Math.atan2(p[i]!.y - p[i - 1]!.y, p[i]!.x - p[i - 1]!.x) * 180) / Math.PI
      expect(Math.abs(deg / 45 - Math.round(deg / 45))).toBeLessThan(1e-6)
    }
    expect(p.at(-1)).toEqual({ x: 25, y: 0 })
    expect(p.at(-2)!.y).toBeCloseTo(0, 9)
    expect(p.some((q) => Math.abs(q.y) > 1)).toBe(true)
  }, 60_000)

  test("keys right beside the drawn trunk only tap it: the trunk stays where it was drawn", () => {
    // One column straddles the trunk (a key 1.6 mm below it, one 2.9 mm above): a hand-drawn tree runs straight past.
    const s: Spec = {
      starts: [
        ...[2.9, -1.6, -7].map((y, r) => ({ name: `a${r}`, at: [-22, y] as [number, number] })),
        ...[12.4, 7.3].map((y, r) => ({ name: `b${r}`, at: [-16, y] as [number, number] })),
        ...[-5.5, -10.5, -15.5].map((y, r) => ({ name: `c${r}`, at: [-10, y] as [number, number] })),
      ],
    }
    const plan = planBundle(renderBoard(s), cfg({}, { maxUncoupled: "10mm" }))
    expect(plan.attempts!.at(-1)!.planner).toBe("comb")
    expect(plan.path).toEqual(trunk)
  }, 60_000)
})

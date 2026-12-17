import { describe, expect, test } from "bun:test"
import { cleanPath, formatGuides, planBundle, suggestGuides, type BundleConfig, type GuidedLanesError } from "../src"
import { checkPlan, checkTree, codeOf, renderBoard, type P, type Spec } from "./helpers/plan"

/** The small board of tests/plan.test.ts: six pads under and over a trunk along y = 0, end row at x = 30. Only the trunk is drawn. */
const start = (name: string, at: P) => ({ name, at })
const spec: Spec = { starts: [start("x", [-13.2, -12.3]), start("y", [5, -5]), start("a", [-7, -8]), start("b", [-18, 6]), start("c", [12, 6]), start("d", [-13.2, -16.3])] }
const trunk = [{ x: -24, y: 0 }, { x: 25, y: 0 }]
const cfg: BundleConfig = { bus: "BUS", path: trunk, entry: "taps", maxUncoupled: "20mm", tree: "auto" }
const guides = (g: { path: BundleConfig["path"]; branches: BundleConfig["branches"] }): BundleConfig => ({ ...cfg, path: g.path, branches: g.branches, tree: { planner: "guides" } })

describe("suggestGuides", () => {
  const g = suggestGuides(renderBoard(spec), cfg)
  const lines = [g.path, ...g.branches]

  test("the guides planner routes the suggestion: on the board wired in its order, a tree that stage 1 routes", () => {
    expect(g.tidy).toBe("snapped")
    checkPlan(renderBoard({ ...spec, endOrder: { BUS: [...g.plan!.order].reverse() } }), guides(g))
  }, 30_000)

  test("every run at a multiple of 45°, no turn over 90°, points on the 0.5 mm grid", () => {
    for (const l of lines) expect(cleanPath(l, { label: "t" }).length).toBeGreaterThanOrEqual(2)
    for (const q of lines.flat()) for (const v of [q.x, q.y]) expect(Math.abs(v * 2 - Math.round(v * 2))).toBeLessThan(1e-9)
  })

  test("each branch ends on its parent; the bundle's end and last straight are kept", () => {
    checkTree({ path: g.path, branches: g.branches, tapPoints: {} })
    expect(g.path.at(-1)).toEqual(trunk[1]!)
    expect(g.path.at(-2)!.y).toBe(0)
    expect(g.path.at(-2)!.x).toBeLessThan(25)
  })

  test("formatGuides parses back to the same points", () => {
    const text = formatGuides(g)
    expect(text.startsWith("path: [{ x: ")).toBe(true)
    expect(new Function(`return { ${text} }`)()).toEqual({ path: g.path, branches: g.branches })
  })

  test("a snap of 0 keeps the search tree's own coordinates (still routed by the guides planner)", () => {
    // The grid search's own tree (the comb, tried first, draws its branches on round coordinates already).
    const raw = suggestGuides(renderBoard(spec), { ...cfg, tree: { comb: false } }, 0, { snap: 0 })
    expect(raw.tidy).toBe("merged")
    expect(raw.branches[0]![0]!.y).toBeCloseTo(-17.3, 6)
    expect(() => planBundle(renderBoard(spec), guides(raw))).not.toThrow()
  }, 30_000)

  test('vias: "auto" is refused: the guides planner places no vias', () => {
    expect(codeOf(() => suggestGuides(renderBoard(spec), { ...cfg, vias: "auto" }))).toBe("CONFIG_INVALID")
  })
})

describe("stage 1's refusals are data, not only text (what suggestGuides' nudge reads)", () => {
  const trunk = [{ x: -24, y: 0 }, { x: 25, y: 0 }]
  // slide: false, so these stay refusals (the default slides the trunk off such pads: tests/slide.test.ts).
  const plan = (s: Spec) => {
    try {
      planBundle(renderBoard(s), { bus: "BUS", path: trunk, entry: "taps", maxUncoupled: "20mm", tree: { planner: "guides" }, slide: false })
    } catch (e) {
      return e as GuidedLanesError
    }
    throw new Error("expected TREE_NO_ROUTE")
  }

  test("a pad too close to its straight: TREE_NO_ROUTE carries stage 1's short-tap refusal", () => {
    const e = plan({ starts: [start("a", [-15, -6]), start("b", [-10, -6]), start("c", [0, 1.2])] })
    expect(e.code).toBe("TREE_NO_ROUTE")
    expect(e.stage1?.refusal).toEqual({ kind: "short-tap", pad: expect.any(String) })
  })

  test("a lane passing too close to another bus's pad: the pad and the lane segment", () => {
    const e = plan({ starts: [start("a", [-15, -6]), start("b", [-10, 6]), { name: "c", at: [0, 0.6], bus: "OTHER" }] })
    const r = e.stage1?.refusal
    expect(r?.kind).toBe("near-pad")
    if (r?.kind !== "near-pad") return
    expect(r.lane[0].y).toBeCloseTo(r.lane[1].y, 9) // a run along the trunk
    expect(e.stage1!.message).toContain(`pad ${r.pad}`)
  })
})

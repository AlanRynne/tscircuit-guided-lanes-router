import { describe, expect, test } from "bun:test"
import { planBundle, type BundleConfig } from "../src"
import { renderBoard, type Spec } from "./helpers/plan"

/** Refactor step D: each planner run behind a `tree: "auto"` plan is logged, in order (report.tree.attempts). */
const trunk = [{ x: -24, y: 0 }, { x: 25, y: 0 }]
/** Three pads well below and left of the trunk: the guides planner can't reach them within maxUncoupled. */
const stair: Spec = { starts: [{ name: "a", at: [-30, -26] }, { name: "b", at: [-24, -26] }, { name: "c", at: [-18, -26] }] }
const cfg = (tree: object): BundleConfig => ({ bus: "BUS", path: trunk, entry: "taps", maxUncoupled: "20mm", tree: tree as any })
const wired = (s: Spec): Spec => ({ ...s, endOrder: { BUS: [...planBundle(renderBoard(s), cfg({ planner: "search", pins: "free" })).order].reverse() } })

describe("planner attempts", () => {
  test("an explicit planner runs once (the comb off)", () => {
    expect(planBundle(renderBoard(wired(stair)), cfg({ planner: "search", comb: false })).attempts).toEqual([{ planner: "search", result: "ok" }])
  })

  test("the search planner tries the comb first: a column of pads gets one branch, no grid search", () => {
    expect(planBundle(renderBoard(wired(stair)), cfg({ planner: "search" })).attempts).toEqual([{ planner: "comb", result: "ok" }])
  })

  test("the default tries the guides planner first, then the comb, then the search planner, with each refusal's code", () => {
    expect(planBundle(renderBoard(wired(stair)), cfg({})).attempts).toEqual([
      { planner: "guides", maxUncoupled: 20, result: "TREE_NO_ROUTE" },
      { planner: "comb", result: "ok" },
    ])
    expect(planBundle(renderBoard(wired(stair)), cfg({ comb: false })).attempts).toEqual([
      { planner: "guides", maxUncoupled: 20, result: "TREE_NO_ROUTE" },
      { planner: "search", result: "ok" },
    ])
  })

  test("free pins are marked", () => {
    expect(planBundle(renderBoard(stair), cfg({ pins: "free" })).attempts!.every((a) => a.pins === "free")).toBe(true)
  })
})

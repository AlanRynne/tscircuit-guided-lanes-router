import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { allFixtures } from "../examples/fixtures"
import { errorIssue, fixesFor } from "../src/issues"
import { GuidedLanesError } from "../src/errors"
import { solveGuidedLanes } from "../src/index"
import { applyEdit, lengthenEnd, shiftAway } from "../src/local-fix"
import { renderWithLanes } from "./fixtures/harness"

setDefaultTimeout(120_000)

const fx = (id: string) => allFixtures.find((f) => f.id === id)!
const near = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y) < 1e-6

describe("local fixes: the geometry (brief D-018)", () => {
  const path = [{ x: 10, y: 0 }, { x: 6, y: 0 }, { x: 3, y: 3 }, { x: -5, y: 3 }, { x: -10, y: 3 }]

  test("lengthenEnd moves the first bend along the first straight; every segment keeps its angle", () => {
    const out = lengthenEnd(path, 0, 0.5)!
    expect(out[0]).toEqual(path[0]!)
    expect(near(out[1]!, { x: 5.5, y: 0 })).toBe(true)
    expect(near(out[2]!, { x: 2.5, y: 3 })).toBe(true)
    expect(out.slice(3)).toEqual(path.slice(3))
  })

  test("lengthenEnd at the far end moves the last bend back along the last straight", () => {
    const p = [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 8, y: 3 }, { x: 12, y: 3 }]
    const out = lengthenEnd(p, 1, 0.3)!
    expect(near(out[2]!, { x: 7.7, y: 3 })).toBe(true)
    expect(near(out[1]!, { x: 4.7, y: 0 })).toBe(true)
  })

  test("a three-point path has no straight to slide: no edit", () => {
    expect(lengthenEnd([{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 8, y: 3 }], 0, 0.3)).toBeUndefined()
  })

  test("shiftAway moves the inner straight beside the lane away from the pad", () => {
    // Lane segment beside straight 2 ((3,3)-(-5,3)), pad above it: the straight moves down.
    const p = [{ x: 10, y: 0 }, { x: 6, y: 0 }, { x: 3, y: 3 }, { x: -5, y: 3 }, { x: -8, y: 0 }, { x: -12, y: 0 }]
    const r = shiftAway(p, { x: 2, y: 3.4 }, { x: -4, y: 3.4 }, { x: 0, y: 3.6 }, 0.05)!
    expect(r.k).toBe(2)
    expect(near(r.path[2]!, { x: 3.05, y: 2.95 })).toBe(true)
    expect(near(r.path[3]!, { x: -5.05, y: 2.95 })).toBe(true)
  })

  test("a straight that runs on to a pad end can't move", () => {
    expect(shiftAway(path, { x: 2, y: 3.4 }, { x: -4, y: 3.4 }, { x: 0, y: 3.6 }, 0.05)).toBeUndefined()
  })

  test("a layer change on the straight moves with it", () => {
    const p = [{ x: 10, y: 0 }, { x: 6, y: 0 }, { x: 3, y: 3 }, { x: 0, y: 3, layer: "bottom" }, { x: -5, y: 3 }, { x: -8, y: 0 }, { x: -12, y: 0 }]
    const r = shiftAway(p, { x: 2, y: 3.4 }, { x: -4, y: 3.4 }, { x: 0, y: 3.6 }, 0.05)!
    expect(r.path[3]).toEqual({ x: 0, y: 2.95, layer: "bottom" })
  })

  test("the end straights stay on their pads: no shift for a lane beside them", () => {
    expect(shiftAway(path, { x: 9, y: 0.4 }, { x: 7, y: 0.4 }, { x: 8, y: 1 }, 0.05)).toBeUndefined()
  })

  test("applyEdit matches points by place, and refuses an edit whose point isn't on the path", () => {
    expect(applyEdit(path, { why: "", moves: [{ from: { x: 6, y: 0 }, to: { x: 5, y: 0 } }] })![1]).toEqual({ x: 5, y: 0 })
    expect(applyEdit(path, { why: "", moves: [{ from: { x: 6.5, y: 0 }, to: { x: 5, y: 0 } }] })).toBeUndefined()
  })
})

describe("local fixes in issues", () => {
  const parts = [
    { lines: ["a", "b"], path: [{ x: 10, y: 0 }, { x: 6, y: 0 }, { x: 3, y: 3 }, { x: -10, y: 3 }] },
    { lines: ["c", "d"], path: [{ x: 10, y: -2 }, { x: 6, y: -2 }, { x: 3, y: -5 }, { x: -2, y: -5 }, { x: -10, y: -5 }] },
  ]
  const guide = { bus: "BUS", parts }

  test("an error in part 2 names the part in `at`, and its fix edits part 2's path only", () => {
    const err = Object.assign(new GuidedLanesError("SEGMENT_TOO_SHORT", "BUS/2", "the stubs join the lane past the path's first bend", "lane c, start end"), { lengthen: { end: 0 as const, by: 0.05 } })
    const issue = errorIssue(err, "BUS", guide)
    expect(issue.at).toBe("part 2, lane c, start end")
    const fix = issue.fixes.find((f) => f.kind === "mechanical")!
    expect(fix.kind === "mechanical" && fix.why).toMatch(/^part 2: lengthen the guide's first straight by 0.05 mm/)
    const g = fix.kind === "mechanical" ? (fix.guide as typeof guide) : guide
    expect(g.parts[0]).toEqual(parts[0]!)
    expect(near(g.parts[1]!.path[1]!, { x: 5.95, y: -2 })).toBe(true)
  })

  test("a lane too close to a pad: the straight beside it moves away by the shortfall", () => {
    const err = new GuidedLanesError("OBSTACLE_COLLISION", "BUS", "passes 0.095 mm from pad P1; needs 0.1 mm", "lane of x")
    err.refusal = { kind: "near-pad", pad: "P1", lane: [{ x: 2, y: 3.4 }, { x: -4, y: 3.4 }], padAt: { x: 0, y: 3.7 }, short: 0.005 }
    const fix = fixesFor(err, { bus: "BUS", path: [{ x: 10, y: 0 }, { x: 6, y: 0 }, { x: 3, y: 3 }, { x: -5, y: 3 }, { x: -8, y: 0 }, { x: -12, y: 0 }] })[0]!
    expect(fix.kind).toBe("mechanical")
    if (fix.kind === "mechanical") expect((fix.guide.path as { y: number }[])[3]!.y).toBeCloseTo(2.98, 9)
  })

  test("a tree guide takes no local edit (its points are the planner's)", () => {
    const err = Object.assign(new GuidedLanesError("SEGMENT_TOO_SHORT", "BUS", "x"), { lengthen: { end: 0 as const, by: 0.05 } })
    expect(fixesFor(err, { bus: "BUS", path: parts[0]!.path, tree: "auto" }).some((f) => f.kind === "mechanical" && /lengthen/.test(f.why))).toBe(false)
  })
})

describe("via rows: where the row would fit", () => {
  test("a tap joining inside the row: the fix moves the layer change clear, and the bus routes", async () => {
    const f = fx("LA1")
    const path = [{ x: -34, y: 0 }, { x: -4, y: 0, layer: "bottom" }, { x: 26, y: 0 }]
    const b = { ...f.bundles[0]!, path }
    const r = await renderWithLanes(f.board, [b])
    expect(r.errors.map((e) => e.message).join("\n")).toMatch(/joins within the via row.*It fits [\d.]+ mm (further|back) along the guide/)
    let err: unknown
    try {
      solveGuidedLanes(r.srj!, { bundles: [b] })
    } catch (e) {
      err = e
    }
    const issue = errorIssue(err as Error, "BUS", b)
    const fix = issue.fixes.find((x) => x.kind === "mechanical")!
    expect(fix.kind === "mechanical" && fix.why).toMatch(/^move the layer change/)
    const again = await renderWithLanes(f.board, [fix.kind === "mechanical" ? (fix.guide as never) : f.bundles[0]!])
    expect(again.report!.failed ?? []).toEqual([])
    expect(again.traces.length).toBeGreaterThan(0)
    expect(again.errors.filter((e) => e.type === "pcb_autorouting_error")).toEqual([])
  })
})

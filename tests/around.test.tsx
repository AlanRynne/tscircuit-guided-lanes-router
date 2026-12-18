import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { crossBundles, crossHoleAutoFixture, crossTwoHolesAutoFixture, crossTwoHolesFixture, crossHoleEdgeFixture, crossWallFixture, crossHoleFixture, crossHoleMatchFixture, crossHolePairFixture, crossHolesFixture } from "../examples/cross"
import { allFixtures } from "../examples/fixtures"
import { aroundPlans, aroundReport, laneOrder, offsetPath, padGroups } from "../src/around"
import { resolveBundle } from "../src/bundle"
import { renderWithLanes } from "./fixtures/harness"

setDefaultTimeout(60_000)

describe("around: a bus that doesn't fit its guide goes round what's in the way", () => {
  test("a hole where two buses meet: each forks round it, 8 lanes a side, DRC 0", async () => {
    const r = await renderWithLanes(crossHoleFixture.board, crossHoleFixture.bundles)
    expect(r.errors).toEqual([])
    expect(r.drc).toEqual([])
    expect(new Set(r.traces.map((t) => t.source_trace_id)).size).toBe(32)
    const around = r.report!.bundles.map((b) => b.around!)
    expect(around.map((a) => `${a.kind} ${a.of} ${a.part}/${a.parts} ${a.lines.length}`)).toEqual(["fork H 1/2 8", "fork H 2/2 8", "fork V 1/2 8", "fork V 2/2 8"])
    // The parts' guides are in the report, to draw or to pass back as guides.
    expect(around.every((a) => a.path!.length >= 2)).toBe(true)
  })

  test("a hole at the edge of one bus: only that bus goes round it, the other is routed as drawn", async () => {
    const r = await renderWithLanes(crossHoleEdgeFixture.board, crossHoleEdgeFixture.bundles)
    expect(r.errors).toEqual([])
    expect(r.drc).toEqual([])
    const bs = r.report!.bundles
    expect(bs.filter((b) => b.around).every((b) => b.around!.of === "H")).toBe(true)
    expect(bs.find((b) => b.bundle === "V")!.around).toBeUndefined()
  })

  test("holes on both buses at different points: each forks round its own, DRC 0", async () => {
    const r = await renderWithLanes(crossHolesFixture.board, crossHolesFixture.bundles)
    expect(r.errors).toEqual([])
    expect(r.drc).toEqual([])
    expect(new Set(r.traces.map((t) => t.source_trace_id)).size).toBe(32)
    expect(new Set(r.report!.bundles.map((b) => b.around?.of))).toEqual(new Set(["H", "V"]))
  })

  test("two holes across a bus: a three-way fork, the middle lanes through the gap", async () => {
    const r = await renderWithLanes(crossHolePairFixture.board, crossHolePairFixture.bundles)
    expect(r.errors).toEqual([])
    expect(r.drc).toEqual([])
    const h = r.report!.bundles.filter((b) => b.around?.of === "H")
    expect(h.map((b) => b.around!.kind)).toEqual(["fork", "fork", "fork"])
    expect(h.reduce((s, b) => s + b.around!.lines.length, 0)).toBe(16)
  })

  test("path: \"auto\" with no corridor: the planner runs the guide through the screw hole and forks the lanes round it (D-042)", async () => {
    const r = await renderWithLanes(crossHoleAutoFixture.board, crossHoleAutoFixture.bundles)
    expect(r.errors.filter((e) => !/not connected/.test(e.message))).toEqual([])
    expect(r.drc).toEqual([])
    expect(new Set(r.traces.map((t) => t.source_trace_id)).size).toBe(16)
    const around = r.report!.bundles.map((b) => b.around!)
    expect(around.map((a) => `${a.kind} ${a.of} ${a.part}/${a.parts} ${a.lines.length}`)).toEqual(["fork H 1/2 8", "fork H 2/2 8"])
    expect(around[0]!.why).toMatch(/no corridor 9\.20 mm wide.*planned through a hole 3\.2 mm across, at \(0\.00, 0\.00\)/)
    // Loud, as round a drawn guide (D-011): the warning's fix is the forked guide, each part on its own path.
    const issue = r.report!.issues.find((i) => i.code === "AROUND_FORK")!
    expect(issue.bus).toBe("H")
    const guide = issue.fixes.find((f) => f.kind === "mechanical")!.guide as { parts?: { lines: string[]; path: unknown[] }[]; path?: unknown }
    expect(guide.path).toBeUndefined()
    expect(guide.parts!.map((p) => p.lines.length)).toEqual([8, 8])
  })

  for (const f of [crossTwoHolesFixture, crossTwoHolesAutoFixture])
    test(`${f.id}: two holes that split the lanes 8 | 8 then 3 | 13: a 3 + 5 + 8 fork, the outer parts making room for the middle one (D-043)`, async () => {
      const r = await renderWithLanes(f.board, f.bundles)
      expect(r.errors.filter((e) => !/not connected/.test(e.message))).toEqual([])
      expect(r.drc).toEqual([])
      expect(new Set(r.traces.map((t) => t.source_trace_id)).size).toBe(16)
      expect(r.report!.bundles.map((b) => `${b.around!.kind} ${b.around!.lines.length}`)).toEqual(["fork 3", "fork 5", "fork 8"])
    })

  test("path: \"auto\" against a wall of holes with no gap: refused, the wall is never taken for something to fork round", async () => {
    const r = await renderWithLanes(crossWallFixture.board, crossWallFixture.bundles)
    expect(r.errors.map((e) => e.message as string).some((m) => /^BUNDLE_DOES_NOT_FIT.*no corridor/.test(m))).toBe(true)
    expect(r.traces.length).toBe(0)
  })

  test("path: \"auto\" with around: false: no fork, the no-corridor refusal as before", async () => {
    const r = await renderWithLanes(crossHoleAutoFixture.board, crossHoleAutoFixture.bundles.map((b) => ({ ...b, around: false })))
    expect(r.errors.map((e) => e.message as string).some((m) => /^BUNDLE_DOES_NOT_FIT.*no corridor/.test(m))).toBe(true)
    expect(r.traces.length).toBe(0)
  })

  test("around: false refuses as drawn", async () => {
    const r = await renderWithLanes(crossHoleFixture.board, crossBundles.map((b) => ({ ...b, around: false })))
    expect(r.errors.map((e) => e.message).some((m) => /^BUNDLE_DOES_NOT_FIT/.test(m))).toBe(true)
    expect(r.traces.length).toBe(0)
  })

  test("sub-buses are opt-in: by default a bus that can't be routed as drawn is refused, with around: \"split\" as a fix", async () => {
    const e11 = allFixtures.find((f) => f.id === "E11")!
    const r = await renderWithLanes(e11.board, e11.bundles.map((b) => ({ ...b, around: true })))
    expect(r.traces.length).toBe(0)
    expect(r.errors.map((e) => e.message as string).some((m) => /^SEGMENT_TOO_SHORT/.test(m))).toBe(true)
  })

  test("with around: \"split\", a bus that can't be routed as drawn splits into sub-buses as a last resort (E11)", async () => {
    const e11 = allFixtures.find((f) => f.id === "E11")!
    const r = await renderWithLanes(e11.board, e11.bundles.map((b) => ({ ...b, around: "split" as const })))
    expect(r.errors).toEqual([])
    expect(r.drc).toEqual([])
    const around = r.report!.bundles.map((b) => b.around!)
    expect(around[0]!.kind).toBe("split")
    expect(around[0]!.why).toContain("SEGMENT_TOO_SHORT")
    expect(around.flatMap((a) => a.lines).length).toBe(4)
  })
})

describe("a bus in parts is one match group", () => {
  test("CROSS-HOLE-MATCH: the forked bus's parts are tuned against each other and meet its 5 mm skew as one group", async () => {
    const r = await renderWithLanes(crossHoleMatchFixture.board, crossHoleMatchFixture.bundles)
    expect(r.errors).toEqual([])
    expect(r.drc).toEqual([])
    expect(r.report!.bundles.map((b) => b.around?.kind)).toEqual(["fork", "fork"])
    const groups = r.report!.matchGroups!
    expect(groups).toHaveLength(1)
    expect(groups[0]).toMatchObject({ bundle: "H", parts: ["H/1", "H/2"], tolerance: 5, pass: true })
    expect(groups[0]!.members).toHaveLength(16)
    const ls = r.report!.bundles.flatMap((b) => b.lanes.map((l) => l.length))
    expect(Math.max(...ls) - Math.min(...ls)).toBeLessThanOrEqual(5 + 1e-6)
  })

  test("parts that can't be matched fail the bus with SKEW_EXCEEDED, naming the part and why", async () => {
    // CROSS-HOLE-EDGE with a 5 mm rule and no tuning zone: the 13-lane part's middle lanes have no room to meander.
    const r = await renderWithLanes(crossHoleEdgeFixture.board, crossBundles.map((b) => ({ ...b, maxLengthSkew: "5mm" })))
    expect(r.report!.failed).toEqual(["H"])
    const err = r.report!.issues!.find((i) => i.severity === "error")!
    expect(err).toMatchObject({ bus: "H", code: "SKEW_EXCEEDED" })
    expect(err.what).toMatch(/across its 2 parts/)
    expect(err.what).toMatch(/H\/1: .*stub tuning couldn't fix/)
    // V is still routed, its own group.
    expect(r.report!.matchGroups!.map((g) => g.bundle)).toEqual(["V"])
  })
})

describe("around's geometry", () => {
  test("offsetPath moves every stretch by the same distance, keeping layers", () => {
    const p = offsetPath([{ x: 0, y: 0 }, { x: 10, y: 0, layer: "bottom" }, { x: 10, y: 10 }], 1)
    expect(p.map((q) => [+q.x.toFixed(9), +q.y.toFixed(9)])).toEqual([[0, 1], [9, 1], [9, 10]])
    expect(p[1]!.layer).toBe("bottom")
  })

  test("laneOrder lists the lanes leftmost first, looking along the guide", () => {
    const pad = (name: string, y: number) => ({ name, pointsToConnect: [{ x: -10, y, layer: "top" }, { x: 10, y, layer: "top" }] })
    const srj: any = { layerCount: 2, minTraceWidth: 0.15, obstacles: [], bounds: { minX: -20, maxX: 20, minY: -20, maxY: 20 }, connections: [pad("a", -1), pad("b", 1), pad("c", 0)], buses: [{ busId: "B", connectionNames: ["a", "b", "c"], traceWidth: 0.2 }] }
    expect(laneOrder(srj, { bus: "B" }, 0, [{ x: -8, y: 0 }, { x: 8, y: 0 }])).toEqual(["b", "c", "a"])
  })

  test("a bus part carries its part in its label, so a failed part finds its plan", () => {
    const pad = (name: string, y: number) => ({ name, pointsToConnect: [{ x: -10, y, layer: "top" }, { x: 10, y, layer: "top" }] })
    const srj: any = { layerCount: 2, minTraceWidth: 0.15, obstacles: [], bounds: { minX: -20, maxX: 20, minY: -20, maxY: 20 }, connections: [pad("a", -1), pad("b", 1)], buses: [{ busId: "B", connectionNames: ["a", "b"], traceWidth: 0.2 }] }
    expect(resolveBundle(srj, { bus: "B", lines: ["a"], part: "2" }, 0).label).toBe("B/2")
    expect(resolveBundle(srj, { bus: "B" }, 0).label).toBe("B")
  })

  test("pad groups: two rows a long way apart are two groups; a row with a skipped pin stays one", () => {
    const P = (x: number, y: number) => ({ pos: { x, y }, shape: { width: 0.3, height: 1.2 } }) as any
    expect(padGroups([P(0, 0), P(0.5, 0), P(1.5, 0), P(2, 0), P(10, 0), P(10.5, 0)])).toEqual([0, 0, 0, 0, 1, 1])
  })
})

describe("a split keeps lines together (D-030)", () => {
  const pad = (name: string, y: number) => ({ name, pointsToConnect: [{ x: -10, y, layer: "top" }, { x: 10, y, layer: "top" }] })
  const board = (n: number): any => ({
    layerCount: 2,
    minTraceWidth: 0.15,
    obstacles: [],
    bounds: { minX: -20, maxX: 20, minY: -20, maxY: 20 },
    connections: Array.from({ length: n }, (_, i) => pad(`c${i}`, i - (n - 1) / 2)),
    buses: [{ busId: "B", connectionNames: Array.from({ length: n }, (_, i) => `c${i}`), traceWidth: 0.2 }],
  })
  const guide = { bus: "B", path: [{ x: -8, y: 0 }, { x: 8, y: 0 }], around: "split" as const }
  const sizes = (n: number) => aroundPlans(board(n), guide, 0, "route", "x").filter((p) => p.kind === "split").map((p) => p.parts.map((q) => q.lines!.length).join("+"))

  test("no split leaves only lone lines: 3 lines split 1+2, never 1+1+1; 2 lines don't split at all", () => {
    expect(sizes(3)).toEqual(["1+2"])
    expect(sizes(2)).toEqual([])
    expect(sizes(6)).toEqual(["3+3", "2+2+2"])
  })

  test("the report says how much of a split bus stays together", () => {
    const [plan] = aroundPlans(board(3), guide, 0, "route", "x").filter((p) => p.kind === "split")
    const notes = aroundReport(plan!, guide, 0)
    expect(notes.map((a) => a.together)).toEqual([0.67, 0.67])
  })
})

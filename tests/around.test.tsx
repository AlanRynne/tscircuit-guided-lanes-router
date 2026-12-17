import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { crossBundles, crossHoleEdgeFixture, crossHoleFixture } from "../examples/cross"
import { allFixtures } from "../examples/fixtures"
import { laneOrder, offsetPath } from "../src/around"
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

  test("a hole at the edge of one bus: that bus jogs round it whole, the other is routed as drawn", async () => {
    const r = await renderWithLanes(crossHoleEdgeFixture.board, crossHoleEdgeFixture.bundles)
    expect(r.errors).toEqual([])
    expect(r.drc).toEqual([])
    const [h, v] = r.report!.bundles
    expect(h!.around!.kind).toBe("detour")
    expect(h!.around!.parts).toBe(1)
    expect(v!.around).toBeUndefined()
  })

  test("around: false refuses as drawn", async () => {
    const r = await renderWithLanes(crossHoleFixture.board, crossBundles.map((b) => ({ ...b, around: false })))
    expect(r.errors.map((e) => e.message).some((m) => /^BUNDLE_DOES_NOT_FIT/.test(m))).toBe(true)
    expect(r.traces.length).toBe(0)
  })

  test("a bus that can't be routed as drawn splits into sub-buses as a last resort (E11 without around: false)", async () => {
    const e11 = allFixtures.find((f) => f.id === "E11")!
    const r = await renderWithLanes(e11.board, e11.bundles.map((b) => ({ ...b, around: true })))
    expect(r.errors).toEqual([])
    expect(r.drc).toEqual([])
    const around = r.report!.bundles.map((b) => b.around!)
    expect(around[0]!.kind).toBe("split")
    expect(around[0]!.why).toContain("SEGMENT_TOO_SHORT")
    expect(around.flatMap((a) => a.lines).length).toBe(4)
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
})

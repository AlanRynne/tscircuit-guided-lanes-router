import { describe, expect, test } from "bun:test"
import { planTree, type TreeLayers, type TreeProblem } from "../src/tree"
import { layerChanges } from "../src/viarow"
import type { GuidedPt } from "../src/types"

/**
 * Brief K: the search planner's layer dimension, on synthetic problems (no stage 1). Three lines leave
 * pads under a trunk running east to an end at x = 30 on top; a wall across the board on top only
 * forces the tree onto bottom to pass it, through one via row each way.
 */
const pad = (key: string, x: number, y: number, layers?: number[]) => ({ key, pos: { x, y }, half: () => 0.3, own: new Set<number>(), layers })
const wall = { center: { x: 10, y: 0 }, width: 1, height: 60 }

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

const layers = (extra: Partial<TreeLayers> = {}): TreeLayers => ({
  names: ["top", "bottom"],
  base: 0,
  obstacleMask: [],
  copperLayer: [],
  guideLayers: [[0]],
  viaCost: 3,
  row: (n) => ({ length: 2 + 0.2 * n, halfWidth: ((n - 1) * 0.6) / 2 + 0.4 }),
  ...extra,
})

const changesOf = (path: GuidedPt[]) => layerChanges(path, "top").changes

describe("search planner: layers", () => {
  test("a layers option with the bundle's layer alone plans exactly what no option does", () => {
    const plain = planTree(problem())
    const one = planTree(problem({ layers: layers({ names: ["top"], guideLayers: [[0]] }) }))
    const strip = (pts: GuidedPt[]) => pts.map(({ x, y }) => ({ x, y }))
    expect(strip(one.path)).toEqual(plain.path)
    expect(one.branches.map(strip)).toEqual(plain.branches)
    expect(Object.fromEntries(Object.entries(one.tapPoints).map(([k, q]) => [k, strip([q])[0]]))).toEqual(plain.tapPoints)
    expect(one.cost).toBeCloseTo(plain.cost, 9)
  })

  test("two layers and nothing in the way: no via (a via only costs)", () => {
    const plan = planTree(problem({ layers: layers() }))
    expect(plan.path.every((q) => q.layer === "top")).toBe(true)
    expect(plan.branches.flat().every((q) => q.layer === "top")).toBe(true)
  })

  test("a wall on top: the trunk drops to bottom under it and comes back, one row each way", () => {
    const plan = planTree(problem({ obstacles: [wall], layers: layers({ obstacleMask: [1] }) }))
    const ch = changesOf(plan.path)
    expect(ch.map((c) => `${c.from}>${c.to}`)).toEqual(["top>bottom", "bottom>top"])
    // Under the wall on bottom, and every row clear of it by half its length.
    expect(ch[0]!.at.x).toBeLessThan(10 - 0.5 - 1)
    expect(ch[1]!.at.x).toBeGreaterThan(10 + 0.5 + 1)
    // Every vertex carries its layer; the end is on the base layer.
    expect(plan.path.every((q) => q.layer === "top" || q.layer === "bottom")).toBe(true)
    expect(plan.path[plan.path.length - 1]!.layer).toBe("top")
    // The tree's cost carries the vias: three lines, two rows.
    const flat = planTree(problem({ layers: layers() }))
    expect(plan.cost).toBeGreaterThanOrEqual(flat.cost + 2 * 3 * 3 - 1e-6)
  })

  test("a via costs more than going round: the tree goes round on top", () => {
    const shortWall = { center: { x: 10, y: 4 }, width: 1, height: 8 }
    const plan = planTree(problem({ obstacles: [shortWall], layers: layers({ obstacleMask: [1], viaCost: 200 }) }))
    expect(changesOf(plan.path)).toEqual([])
    expect([plan.path, ...plan.branches].flat().every((q) => q.layer === "top")).toBe(true)
  })

  test("no via row inside a pad: a pad on both layers in the row's way pushes the row along", () => {
    // A through-hole pad right of the wall, on the trunk's line: the row back to top must clear it.
    const tht = { center: { x: 13, y: 0 }, width: 1.6, height: 1.6 }
    const plan = planTree(problem({ obstacles: [wall, tht], layers: layers({ obstacleMask: [1, 3] }) }))
    for (const c of changesOf([plan.path, ...plan.branches].flat())) {
      const dx = Math.abs(c.at.x - tht.center.x)
      const dy = Math.abs(c.at.y - tht.center.y)
      expect(dx > 0.8 + 1 || dy > 0.8 + 0.4).toBe(true)
    }
  })

  test("a pad on bottom only leaves on bottom", () => {
    const starts = [pad("a", -12, -6), pad("b", -8, -6, [1]), pad("c", -4, -6)]
    const plan = planTree(problem({ starts, layers: layers() }))
    const all = [plan.path, ...plan.branches]
    // b's line runs on bottom first, so some guide line starts on bottom and changes to top.
    expect(all.some((line) => line[0]!.layer === "bottom")).toBe(true)
    expect(all.flatMap((l) => changesOf(l)).some((c) => c.from === "bottom" && c.to === "top")).toBe(true)
  })

  test("45° runs plan per layer too", () => {
    const plan = planTree(problem({ obstacles: [wall], diagonal: true, layers: layers({ obstacleMask: [1] }) }))
    expect(changesOf(plan.path).length).toBe(2)
    // ~1.3 s alone, but over 5 s (bun's default) when the parallel suite loads the runner.
  }, 30_000)
})

describe("guide layers", () => {
  const { guideSegmentLayers, withGuideLayers } = require("../src/router") as typeof import("../src/router")
  const raw: GuidedPt[] = [{ x: 0, y: 0 }, { x: 10, y: 0, layer: "bottom" }, { x: 20, y: 0, layer: "top" }, { x: 20, y: 10 }]
  const cleaned = [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 10 }]

  test("a layer change on a straight comes back as a vertex, and every vertex says its layer", () => {
    expect(withGuideLayers(raw, cleaned, "top")).toEqual([
      { x: 0, y: 0, layer: "top" },
      { x: 10, y: 0, layer: "bottom" },
      { x: 20, y: 0, layer: "top" },
      { x: 20, y: 10, layer: "top" },
    ])
  })

  test("segment layers follow the drawn vertices (a layer holds until the next vertex names another)", () => {
    expect(guideSegmentLayers(raw, withGuideLayers(raw, cleaned, "top"), "top")).toEqual(["top", "bottom", "top"])
    expect(guideSegmentLayers([{ x: 0, y: 0, layer: "bottom" }, { x: 5, y: 0 }], [{ x: 0, y: 0 }, { x: 5, y: 0 }], "top")).toEqual(["bottom"])
  })
})

describe("planBundle with tree.layers", () => {
  const { planBundle } = require("../src") as typeof import("../src")
  const { renderBoard } = require("./helpers/plan") as typeof import("./helpers/plan")
  const trunk = [{ x: -24, y: 0 }, { x: 25, y: 0 }]
  const spec = { starts: [{ name: "a", at: [-14, -20] as [number, number] }, { name: "b", at: [-6, -20] as [number, number] }, { name: "c", at: [-12, 12] as [number, number] }] }
  const cfg = (tree: object) => ({ bus: "BUS", path: trunk, entry: "taps" as const, maxUncoupled: "20mm", tree: { planner: "search", pins: "free", ...tree } as any })
  const srj = renderBoard(spec)
  const strip = (pts: GuidedPt[]) => pts.map(({ x, y }) => ({ x, y }))

  test("a layer the board hasn't, or a list without the bundle's layer, is refused by name", () => {
    expect(() => planBundle(srj, cfg({ layers: ["top", "inner1"] }))).toThrow(/inner1, not a copper layer/)
    expect(() => planBundle(srj, cfg({ layers: ["bottom"] }))).toThrow(/leaves out the bundle's layer top/)
  })

  test("nothing in the way: the same tree as single-layer planning, every vertex on top", () => {
    // The comb doesn't plan layers: compare the grid search with and without them.
    const plain = planBundle(srj, cfg({ comb: false }))
    const both = planBundle(srj, cfg({ layers: "all" }))
    expect(both.path.map((q) => q.layer)).toEqual(both.path.map(() => "top"))
    expect(strip(both.path)).toEqual(plain.path)
    expect(both.branches.map(strip)).toEqual(plain.branches)
    expect(both.order).toEqual(plain.order)
  }, 60_000)
})

describe("end to end: the search planner's via rows route through stage 1", () => {
  const { planBundle, solveGuidedLanes } = require("../src") as typeof import("../src")
  const { renderBoard, minGap } = require("./helpers/plan") as typeof import("./helpers/plan")
  const trunk = [{ x: -24, y: 0 }, { x: 25, y: 0 }]
  // A wall across the board on top only (renderBoard's obstacles are top-only), between the taps and the end.
  const spec = { starts: [{ name: "a", at: [-14, -6] as [number, number] }, { name: "b", at: [-8, -6] as [number, number] }, { name: "c", at: [-2, 6] as [number, number] }], obstacles: [{ at: [12, 0] as [number, number], w: 1, h: 59 }] }
  const cfg = (tree: object) => ({ bus: "BUS", path: trunk, entry: "taps" as const, maxUncoupled: "10mm", tree: { planner: "search", ...tree } as any })

  test("a wall on top: the trunk drops under it and comes back, every lane routed and clear", () => {
    const order = [...planBundle(renderBoard(spec), cfg({ layers: "all", pins: "free" })).order].reverse()
    const srj = renderBoard({ ...spec, endOrder: { BUS: order } })
    const plan = planBundle(srj, cfg({ layers: "all" }))
    expect(changesOf(plan.path).map((c) => `${c.from}>${c.to}`)).toEqual(["top>bottom", "bottom>top"])
    expect(plan.branches.flat().every((q) => q.layer === "top")).toBe(true)
    const { traces, report } = solveGuidedLanes(srj, { bundles: [cfg({ layers: "all" })] })
    expect(traces.length).toBe(3)
    expect(minGap(traces)).toBeGreaterThan(0.15 - 1e-6)
    // Each lane crosses the wall on bottom through two vias.
    for (const t of traces) expect(t.route.filter((r: any) => r.route_type === "via").length).toBe(2)
    expect(report.bundles[0]!.viaRows?.length).toBe(2)
    // Single-layer planning can't get past the wall.
    expect(() => planBundle(srj, cfg({}))).toThrow()
  }, 120_000)
})

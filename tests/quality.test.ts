import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { readFileSync } from "fs"
import { likeness, measureQuality, solveGuidedLanes, sweepRound } from "../src"
import { hairpinsIn, hopsIn, lineCopper } from "../src/quality"
import type { BundleReport, SimpleRouteJsonInput, SrjTrace } from "../src/types"

setDefaultTimeout(60_000)

const wire = (x: number, y: number, layer = "top") => ({ route_type: "wire" as const, x, y, width: 0.15, layer })
const trace = (name: string, pts: ReturnType<typeof wire>[]): SrjTrace => ({ type: "pcb_trace", pcb_trace_id: name, connection_name: name, route: pts })
const board = (obstacles: SimpleRouteJsonInput["obstacles"] = []): SimpleRouteJsonInput =>
  ({ layerCount: 2, minTraceWidth: 0.15, obstacles, connections: [], bounds: { minX: -100, maxX: 100, minY: -100, maxY: 100 } }) as unknown as SimpleRouteJsonInput
const report = (lines: string[], total: number): BundleReport =>
  ({ bundle: "B", kind: "bus", layer: "top", width: 0.15, pitch: 0.3, cornerLength: 0.5, totalLength: total, lanes: lines.map((connection) => ({ connection })) }) as unknown as BundleReport

describe("guide quality: geometry helpers", () => {
  test("sweepRound counts the angle swept round a centre until the path leaves its reach", () => {
    const quarter = Array.from({ length: 19 }, (_, i) => ({ x: 5 * Math.cos((i * Math.PI) / 36), y: 5 * Math.sin((i * Math.PI) / 36) }))
    expect(sweepRound(quarter, { x: 0, y: 0 }, 10)).toBeCloseTo(90, 0)
    // Heading straight away sweeps nothing; a path that leaves the reach stops counting there.
    expect(sweepRound([{ x: 1, y: 0 }, { x: 30, y: 0 }], { x: 0, y: 0 }, 10)).toBeCloseTo(0, 6)
    const wrap = [{ x: 5, y: 0 }, { x: 5, y: 5 }, { x: -5, y: 5 }, { x: -5, y: -5 }, { x: 50, y: -5 }]
    expect(sweepRound(wrap, { x: 0, y: 0 }, 10)).toBeGreaterThan(180)
  })

  test("likeness is 0 for the same guide either way round and the offset for a parallel one", () => {
    const g = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 15, y: 5 }]
    expect(likeness(g, g)).toBeCloseTo(0, 6)
    expect(likeness(g, [...g].reverse())).toBeCloseTo(0, 6)
    expect(likeness([{ x: 0, y: 0 }, { x: 10, y: 0 }], [{ x: 0, y: 1 }, { x: 10, y: 1 }])).toBeCloseTo(1, 6)
  })
})

describe("guide quality: grades", () => {
  test("a straight guide is grade A", () => {
    const traces = [trace("a", [wire(0, 0), wire(50, 0)]), trace("b", [wire(0, 0.3), wire(50, 0.3)])]
    const q = measureQuality(board(), { report: report(["a", "b"], 100), traces, guide: [{ x: 0, y: 0.15 }, { x: 50, y: 0.15 }] })
    expect(q).toMatchObject({ grade: "A", score: 100, detour: 1, copper: 1, bends: 0, vias: 0, dip: 0 })
  })

  test("a tree is graded per line: the median line's detour, the worst one beside it", () => {
    const lines = {
      a: [wire(0, -10), wire(0, 0), wire(50, 0)],
      b: [wire(20, -10), wire(20, 0), wire(50, 0)],
      // A line that runs away before coming back: the tree's worst, not its typical line.
      c: [wire(40, -10), wire(40, -30), wire(45, -30), wire(45, 0), wire(50, 0)],
    }
    const traces = Object.entries(lines).map(([n, pts]) => trace(n, pts))
    const guide = [{ x: 0, y: 0 }, { x: 50, y: 0 }]
    const branches = [[{ x: 40, y: -10 }, { x: 40, y: -30 }, { x: 45, y: -30 }, { x: 45, y: 0 }]]
    const q = measureQuality(board(), { report: report(Object.keys(lines), 160), traces, guide, branches, tree: true })
    expect(q.detour).toBeCloseTo(40 / (30 + 10 * (Math.SQRT2 - 1)), 2)
    expect(q.detourWorst).toBeCloseTo(60 / (10 * Math.SQRT2), 2)
    // The branch's turns count as bends; the straight trunk alone would have none.
    expect(q.bends).toBeGreaterThan(0)
  })

  test("a U-turn guide is grade C on detour", () => {
    const guide = [{ x: 0, y: 0 }, { x: 0, y: 30 }, { x: 10, y: 30 }, { x: 10, y: 0 }]
    const q = measureQuality(board(), { report: report(["a"], 70), traces: [trace("a", guide.map((p) => wire(p.x, p.y)))], guide })
    expect(q.grade).toBe("C")
    expect(q.detour).toBeGreaterThan(1.4)
    expect(q.flags?.some((f) => f.startsWith("detour"))).toBe(true)
  })

  test("a dip to the other layer lowers the score the longer it runs", () => {
    const dip = (len: number) =>
      measureQuality(board(), {
        report: report(["a"], 40 + len),
        traces: [trace("a", [wire(0, 0), wire(10, 0), wire(10, 0, "bottom"), wire(10 + len, 0, "bottom"), wire(10 + len, 0), wire(20 + len, 0)])],
        guide: [{ x: 0, y: 0 }, { x: 20 + len, y: 0 }],
      })
    const short = dip(3)
    const long = dip(30)
    expect(short.dip).toBeCloseTo(3, 6)
    expect(long.dip).toBeCloseTo(30, 6)
    expect(short.grade).toBe("A")
    expect(long.grade).toBe("B")
    expect(long.score).toBeLessThan(short.score)
  })

  test("copper across another part's pad escape zones counts against courtesy, its own pads' zones don't", () => {
    // Two rows of 6 pads, long in y, 1.8 mm apart: one part. The top row's escape zones sit above it (outward).
    const pads = Array.from({ length: 6 }, (_, i) => ({ type: "rect" as const, layers: ["top"], center: { x: i * 0.5, y: 0 }, width: 0.25, height: 1, connectedTo: [i === 0 ? "a" : `n${i}`] }))
    const body = Array.from({ length: 6 }, (_, i) => ({ type: "rect" as const, layers: ["top"], center: { x: i * 0.5, y: -1.8 }, width: 0.25, height: 1, connectedTo: [`m${i}`] }))
    const srj = board([...pads, ...body] as SimpleRouteJsonInput["obstacles"])
    const q = measureQuality(srj, { report: report(["a"], 20), traces: [trace("a", [wire(-5, 1), wire(10, 1)])], guide: [{ x: -5, y: 1 }, { x: 10, y: 1 }] })
    // The line crosses the 5 other pads' zones (0.25 mm wide each, 1.25 mm, sampled every 0.05 mm); pad 0 is its own.
    expect(q.courtesy).toBeGreaterThan(1.1)
    expect(q.courtesy).toBeLessThan(1.6)
  })

  test("copper over its own chip's body on the pads' layer counts, except near its own pads, unless overChip is off", () => {
    // A 12 x 12 mm ring of pads (4 sides x 10), the line's own pad on the left side; the line crosses the body on top.
    const side = (k: number) => Array.from({ length: 10 }, (_, i) => {
      const t = -4.5 + i
      const [x, y, w, h] = k === 0 ? [-6, t, 1, 0.3] : k === 1 ? [6, t, 1, 0.3] : k === 2 ? [t, -6, 0.3, 1] : [t, 6, 0.3, 1]
      return { type: "rect" as const, layers: ["top"], center: { x, y }, width: w, height: h, connectedTo: [k === 0 && i === 4 ? "a" : `n${k}${i}`] }
    })
    const srj = board([0, 1, 2, 3].flatMap(side) as SimpleRouteJsonInput["obstacles"])
    const input = { report: report(["a"], 30), traces: [trace("a", [wire(-6, -0.5), wire(20, -0.5)])], guide: [{ x: -6, y: -0.5 }, { x: 20, y: -0.5 }] }
    const on = measureQuality(srj, input)
    const off = measureQuality(srj, input, { overChip: false })
    // Body: x from -5.5 to 5.5; free within 2 mm + half a pad (2.5 mm) of its own pad at (-6, -0.5): 9 mm counted.
    expect(on.courtesy - off.courtesy).toBeGreaterThan(8.5)
    expect(on.courtesy - off.courtesy).toBeLessThan(9.5)
  })

  test("a planned bus reports its quality (srj12 sample 007)", () => {
    const srj = JSON.parse(readFileSync(new URL("./fixtures/srj12-sample007.json", import.meta.url), "utf8"))
    const { report } = solveGuidedLanes(srj, { bundles: [{ bus: srj.buses[0].busId, path: "auto", maxUncoupled: "15mm" }] })
    const q = report.bundles[0]!.quality!
    expect(q).toBeDefined()
    expect(["A", "B"]).toContain(q.grade)
    expect(q.detour).toBeLessThan(1.4)
    expect(q.escape).toBeLessThan(180)
  })
})

describe("copper quality (D-036): per line, from the routed copper", () => {
  const via = (x: number, y: number) => ({ route_type: "via" as const, x, y, from_layer: "top", to_layer: "bottom" })
  /** A line along y = 0 that changes layer at each of `at` (x, mm), with a via route point at each. */
  const stitched = (name: string, at: number[], end = 60) => {
    const route: SrjTrace["route"] = [wire(0, 0)]
    let layer = "top"
    for (const x of at) {
      route.push(wire(x, 0, layer))
      route.push(via(x, 0) as never)
      layer = layer === "top" ? "bottom" : "top"
      route.push(wire(x, 0, layer))
    }
    route.push(wire(end, 0, layer))
    return trace(name, route as ReturnType<typeof wire>[])
  }

  test("hops counts the most layer changes within 15 mm of one line's copper", () => {
    const w = (at: number[]) => stitched("a", at).route.filter((r) => r.route_type === "wire") as ReturnType<typeof wire>[]
    expect(hopsIn(w([])).hops).toBe(0)
    // A dip under a chip: down at 10, up at 40.
    expect(hopsIn(w([10, 40])).hops).toBe(1)
    // A via row down and back within 15 mm.
    expect(hopsIn(w([10, 20])).hops).toBe(2)
    // Stitching: 4 changes in 7 mm, as J1_U1's swap lines did; where it starts is reported.
    expect(hopsIn(w([20, 21.5, 24.5, 27]))).toEqual({ hops: 4, at: { x: 20, y: 0 } })
  })

  test("a U-turn with long legs is a hairpin; a meander loop and a short hook onto a pad are not", () => {
    const u = [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 22, y: 2 }, { x: 20, y: 4 }, { x: 0, y: 4 }]
    expect(hairpinsIn(u)).toEqual([{ x: 20, y: 4 }])
    // A tuning meander: up, a 0.3 mm top, down, along. Its 180° is done within 1.5 mm.
    const meander = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 3 }, { x: 10.3, y: 3 }, { x: 10.3, y: 0 }, { x: 20, y: 0 }]
    expect(hairpinsIn(meander)).toEqual([])
    // A tap that runs past its pad and hooks 1 mm back onto it.
    const hook = [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 2 }, { x: 19, y: 2 }]
    expect(hairpinsIn(hook)).toEqual([])
    // A wrap round a part: 180° spread over more than 10 mm of copper.
    const wrap = [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 15 }, { x: 0, y: 15 }]
    expect(hairpinsIn(wrap)).toEqual([])
  })

  test("lineCopper counts each line's vias from its route", () => {
    const c = lineCopper([stitched("a", [10, 20]), stitched("b", [])])
    expect(c.get("a")).toMatchObject({ vias: 2, hops: 2, hairpins: 0 })
    expect(c.get("b")).toMatchObject({ vias: 0, hops: 0, hairpins: 0 })
  })

  test("stitched or doubled-back copper is grade C, its lines named; a clean dip is not", () => {
    const guide = [{ x: 0, y: 0 }, { x: 60, y: 0 }]
    const r = (lines: string[]) => ({ ...report(lines, 120), lanes: lines.map((connection) => ({ connection, vias: [] })) }) as unknown as BundleReport
    const clean = measureQuality(board(), { report: r(["a", "b"]), traces: [stitched("a", [10, 40]), stitched("b", [10, 40])], guide })
    expect(clean.hops).toBe(1)
    expect(clean.hairpins).toBe(0)
    expect(clean.lines).toBeUndefined()
    expect(clean.flags ?? []).toEqual([])
    const weave = measureQuality(board(), { report: r(["a", "b"]), traces: [stitched("a", [20, 21.5, 24.5, 27]), stitched("b", [10, 40])], guide, label: (c) => `J1.${c}` })
    expect(weave.grade).toBe("C")
    expect(weave.hops).toBe(4)
    expect(weave.viasPerLine).toBe(3)
    expect(weave.flags).toContain("hops 4 past 3")
    expect(weave.lines).toEqual([{ line: "J1.a", vias: 4, hops: 4, hairpins: 0, at: { x: 20, y: 0 } }])
    expect(weave.score).toBeLessThan(clean.score)
    const u = [wire(0, 0), wire(20, 0), wire(22, 2), wire(20, 4), wire(0, 4)]
    const back = measureQuality(board(), { report: r(["a"]), traces: [trace("a", u)], guide: u })
    expect(back.hairpins).toBe(1)
    expect(back.grade).toBe("C")
    expect(back.flags).toContain("hairpins 1 past 0")
  })
})


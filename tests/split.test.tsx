import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { RootCircuit } from "@tscircuit/core"
import { checkFit, DRC_VIA_LENGTH, guidedLanes, placeViaRow, solveGuidedLanes, type BundleConfig, type SimpleRouteJsonInput, type StackupInput, type ViaRowFn } from "../src"
import { laneLayers, splitChains } from "../src/order"
import { allFixtures } from "../examples/fixtures"
import { writePcbSnapshot } from "./fixtures/snapshot"
import { dist, type Pt } from "../src/geometry"
import { splitBoard, splitBundles, splitFixture, SPLIT_N } from "../examples/split"
import { renderWithLanes, type RenderResult } from "./fixtures/harness"

setDefaultTimeout(60_000)

const LAYERS: [string, string] = ["top", "bottom"]

/** Each trace's wire runs as [a, b, layer], and its vias. */
const runsOf = (r: RenderResult) =>
  r.traces.map((t) => {
    const runs: { a: Pt; b: Pt; layer: string }[] = []
    const vias: Pt[] = []
    const route = t.route as any[]
    for (let i = 0; i < route.length - 1; i++) {
      const a = route[i]
      const b = route[i + 1]
      if (a.route_type === "via") vias.push(a)
      if (a.route_type === "wire" && b.route_type === "wire" && a.layer === b.layer) runs.push({ a, b, layer: a.layer })
    }
    return { name: t.connection_name ?? t.pcb_trace_id, runs, vias }
  })

/** Where each trace crosses x = x0 on a layer: y values, sorted, and their gaps. */
const crossings = (r: RenderResult, x0: number, layer: string) => {
  const ys: number[] = []
  for (const t of runsOf(r))
    for (const s of t.runs)
      if (s.layer === layer && (s.a.x - x0) * (s.b.x - x0) <= 0 && s.a.x !== s.b.x) ys.push(s.a.y + ((x0 - s.a.x) * (s.b.y - s.a.y)) / (s.b.x - s.a.x))
  ys.sort((a, b) => a - b)
  return { ys, gaps: ys.slice(1).map((y, i) => y - ys[i]!) }
}

const expectClean = (r: RenderResult) => {
  expect(r.errors.map((e) => e.message)).toEqual([])
  expect(r.drc.map((e: any) => e.message)).toEqual([])
}

const cache = new Map<string, Promise<RenderResult>>()
const render = (key: string, bundles: BundleConfig[], holes = true) => {
  if (!cache.has(key)) cache.set(key, renderWithLanes(splitBoard({ holes }), bundles))
  return cache.get(key)!
}

describe("lane layers (src/order.ts)", () => {
  test("halves: the first ceil(n/2) lanes on layers[0], each layer counted from the right", () => {
    const m = laneLayers(["a", "b", "c", "d", "e"], LAYERS)
    expect([...m.values()].map((x) => [x.layer, x.index, x.count])).toEqual([
      ["top", 0, 3],
      ["top", 1, 3],
      ["top", 2, 3],
      ["bottom", 0, 2],
      ["bottom", 1, 2],
    ])
  })
})

describe("SPLIT1: a 16-line bus on two layers through a gap 8 lanes fit", () => {
  test("routes with DRC 0; half the lanes on each layer, a via row at each end", async () => {
    const r = await render("split", splitFixture.bundles)
    expectClean(r)
    const b = r.report!.bundles[0]!
    expect(b.split!.layers).toEqual(LAYERS)
    expect(b.split!.lanes.top!.length).toBe(SPLIT_N / 2)
    expect(b.split!.lanes.bottom!.length).toBe(SPLIT_N / 2)
    // The bottom half changes layer once at each end: one row per end, one via per lane per row.
    expect(b.viaRows!.map((x) => [x.from, x.to, x.rows])).toEqual([
      ["top", "bottom", 1],
      ["bottom", "top", 1],
    ])
    expect(r.circuitJson.filter((e) => e.type === "pcb_via").length).toBe(SPLIT_N)
    for (const l of b.lanes) {
      expect(l.layer).toBe(b.split!.lanes.top!.includes(l.connection) ? "top" : "bottom")
      expect(l.vias?.length ?? 0).toBe(l.layer === "bottom" ? 2 : 0)
    }
    // The vias are the board's smallest (zero drift).
    const via = r.circuitJson.find((e) => e.type === "pcb_via")
    expect(via.outer_diameter).toBeCloseTo(b.rules.viaDiameter, 9)
  })

  test("exact pitch on each layer through the gap, both halves centred on the guide, lane order kept", async () => {
    const r = await render("split", splitFixture.bundles)
    const b = r.report!.bundles[0]!
    for (const layer of LAYERS) {
      const { ys, gaps } = crossings(r, 0, layer)
      expect(ys.length).toBe(SPLIT_N / 2)
      for (const g of gaps) expect(g).toBeCloseTo(b.pitch, 9)
      expect(ys.reduce((s, y) => s + y, 0) / ys.length).toBeCloseTo(0, 9)
    }
    // At full width near the pads (past the stubs, before the rows), the lanes sit at the bundle's pitch in one order.
    const near = crossings(r, -26.2, "top")
    const all = [...near.ys, ...crossings(r, -26.2, "bottom").ys].sort((a, c) => a - c)
    expect(all.length).toBe(SPLIT_N)
    for (let i = 1; i < all.length; i++) expect(all[i]! - all[i - 1]!).toBeCloseTo(b.pitch, 9)
    // Each layer keeps its lanes in the order they leave the pads.
    const yAt = (x0: number, layer: string) =>
      runsOf(r)
        .filter((t) => b.split!.lanes[layer]!.includes(t.name))
        .map((t) => ({ name: t.name, y: t.runs.find((s) => s.layer === layer && (s.a.x - x0) * (s.b.x - x0) <= 0 && s.a.x !== s.b.x) }))
        .map((x) => ({ name: x.name, y: x.y!.a.y + ((x0 - x.y!.a.x) * (x.y!.b.y - x.y!.a.y)) / (x.y!.b.x - x.y!.a.x) }))
    for (const layer of LAYERS) {
      const order = (x0: number) => yAt(x0, layer).sort((p, q) => p.y - q.y).map((x) => x.name)
      expect(order(0)).toEqual(order(20))
    }
  })

  test("the same bus on one layer fails the fit check, naming the split as a fix", async () => {
    const r = await render("one", splitBundles({ around: false }))
    const msg = r.errors.map((e) => e.message).find((m) => /^BUNDLE_DOES_NOT_FIT/.test(m))
    expect(msg).toContain("split the bundle across two layers")
    expect(r.traces.length).toBe(0)
  })

  test("the fit check measures each half on its own layer, and passes", async () => {
    const r = await render("split", splitFixture.bundles)
    const fit = checkFit(r.srj!, splitFixture.bundles[0]!)
    expect(fit.misfits).toEqual([])
    expect(fit.slack!).toBeGreaterThan(0)
    expect(fit.at).toMatch(/^path \((top|bottom)\)/)
    // With the holes closer, 8 lanes a layer no longer fit: refused before routing, on the layer that's short.
    const tight = { ...r.srj!, obstacles: r.srj!.obstacles.map((o) => (o.isNonPlatedHole ? { ...o, center: { x: o.center.x, y: o.center.y * 0.9 } } : o)) }
    expect(checkFit(tight, splitFixture.bundles[0]!).misfits.length).toBeGreaterThan(0)
  })

  test("a pitch under via + viaToVia takes staggered rows, still DRC 0", async () => {
    const r = await render("stagger", splitBundles({ layers: LAYERS, pcbTraceSpacing: "0.35mm", maxUncoupled: "7mm" }))
    expectClean(r)
    const b = r.report!.bundles[0]!
    expect(b.viaRows!.every((x) => x.rows === 2)).toBe(true)
    for (const layer of LAYERS) for (const g of crossings(r, 0, layer).gaps) expect(g).toBeCloseTo(0.35, 9)
  })
})

describe("split bundles: config, injection, stackup", () => {
  const capture = async (bundles: BundleConfig[], layers?: number) => {
    let srj: SimpleRouteJsonInput | undefined
    const lanes = guidedLanes({ bundles })
    const c = new RootCircuit()
    // The schematic has no effect on the PCB and is most of the render on some boards (CROSS-2L: 26 of 27 s).
    c.schematicDisabled = true
    const board = splitBoard()(<autoroutingphase name="lanes" phaseIndex={1} algorithmFn={async (s: any) => ((srj = s), lanes(s))} />)
    c.add(layers ? { ...board, props: { ...board.props, layers } } : board)
    await c.renderUntilSettled()
    return srj!
  }
  const codeOf = (fn: () => unknown) => {
    try {
      fn()
    } catch (e) {
      return `${(e as { code?: string }).code}: ${(e as Error).message}`
    }
    return "no error"
  }

  test("refused: unknown layer, a one-layer board, a pair, taps, layer ≠ layers[0]", async () => {
    const srj = await capture(splitFixture.bundles)
    const solve = (b: Partial<BundleConfig>, s = srj) => codeOf(() => solveGuidedLanes(s, { bundles: [{ ...splitFixture.bundles[0]!, ...b }] }))
    expect(solve({ layers: ["top", "inner1"] })).toMatch(/^LAYER_MISMATCH: .*inner1 isn't on this 2-layer board/)
    expect(solve({ layers: ["top", "top"] })).toMatch(/^CONFIG_CONFLICT/)
    expect(solve({ layer: "bottom" })).toMatch(/^CONFIG_CONFLICT: .*layers\[0\]/)
    expect(solve({ entry: "taps" })).toMatch(/^CONFIG_CONFLICT: .*taps/)
    expect(solve({}, { ...srj, layerCount: 1 })).toMatch(/^LAYER_MISMATCH: .*one copper layer/)
  })

  test("the via-row placer is injected through pipeline.viaRow", async () => {
    const srj = await capture(splitFixture.bundles)
    let calls = 0
    const viaRow: ViaRowFn = (input) => (calls++, placeViaRow(input))
    const { report } = solveGuidedLanes(srj, { bundles: splitFixture.bundles, pipeline: { viaRow } })
    expect(calls).toBeGreaterThanOrEqual(2)
    expect(report.bundles[0]!.viaRows!.length).toBe(2)
  })

  test("with a stackup, each lane's via barrels are reported and skewWithVias adds them", async () => {
    const TWO: StackupInput = {
      layers: [
        { layer_type: "copper", layer: "top", thickness: "1oz" },
        { layer_type: "dielectric", thickness: "1.5mm", relative_permittivity: 4.5 },
        { layer_type: "copper", layer: "bottom", thickness: "1oz" },
      ],
    }
    const srj = await capture(splitFixture.bundles)
    const { report } = solveGuidedLanes(srj, { bundles: splitFixture.bundles, stackup: TWO })
    const b = report.bundles[0]!
    const barrel = report.stackup!.thickness
    for (const l of b.lanes) expect(l.viaLength ?? 0).toBeCloseTo(l.layer === "bottom" ? 2 * barrel : 0, 9)
    const withVias = b.lanes.map((l) => l.length + (l.viaLength ?? 0))
    expect(b.skewWithVias!).toBeCloseTo(Math.max(...withVias) - Math.min(...withVias), 9)
    // `skew` is tscircuit's DRC measure: planar length plus a fixed DRC_VIA_LENGTH per via.
    const drc = b.lanes.map((l) => l.length + (l.vias?.length ?? 0) * DRC_VIA_LENGTH)
    expect(b.skew).toBeCloseTo(Math.max(...drc) - Math.min(...drc), 9)
  })

  test("vias sit past the stubs: every via is clear of the pads, and on its lane's full-width line", async () => {
    const r = await render("split", splitFixture.bundles)
    const pads = r.circuitJson.filter((e) => e.type === "pcb_smtpad")
    for (const t of runsOf(r))
      for (const v of t.vias) {
        for (const p of pads) expect(Math.abs(v.x - p.x)).toBeGreaterThan(p.width / 2)
        expect(dist(v, { x: Math.sign(v.x) * 26, y: v.y })).toBeLessThan(1)
      }
  })
})

describe("lane swaps on a split bus (which lanes drop)", () => {
  test("splitChains: two rising sets, balanced, moving least; undefined with three lanes reversed", () => {
    // Every lane keeps its order on its layer at both ends.
    const ok = (far: number[], blk: (0 | 1)[]) =>
      [0, 1].every((k) => {
        const v = far.filter((_, i) => blk[i] === k)
        return v.every((x, j) => j === 0 || x > v[j - 1]!)
      })
    const riffle = [0, 2, 4, 6, 8, 10, 12, 14, 1, 3, 5, 7, 9, 11, 13, 15]
    const r = splitChains(riffle)!
    expect(ok(riffle, r)).toBe(true)
    expect(r).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1])
    const pairs = [1, 0, 2, 3, 4, 5, 6, 8, 7, 9, 10, 11, 12, 13, 15, 14]
    const p = splitChains(pairs)!
    expect(ok(pairs, p)).toBe(true)
    expect(p.filter((b) => b === 0).length).toBe(8)
    expect(splitChains([2, 1, 0, 3])).toBeUndefined()
    // Odd count: the larger set on layers[0].
    expect(splitChains([1, 0, 2])!.filter((b) => b === 0).length).toBe(2)
  })

  test("laneLayers with chosen blocks: each layer counts its own lanes in order", () => {
    const m = laneLayers(["a", "b", "c", "d"], LAYERS, "halves", [0, 1, 0, 1])
    expect([...m.values()].map((x) => [x.layer, x.index, x.count])).toEqual([
      ["top", 0, 2],
      ["bottom", 0, 2],
      ["top", 1, 2],
      ["bottom", 1, 2],
    ])
  })

  for (const id of ["SWAP-SPLIT", "SWAP-SPLIT-RIFFLE"])
    test(`${id}: routes with DRC 0; no vias beyond the split's (each lane 0 or 2), no swap blocks`, async () => {
      const f = allFixtures.find((x) => x.id === id)!
      const r = await renderWithLanes(f.board, f.bundles)
      writePcbSnapshot(r.circuitJson, `snapshots/${id}.svg`)
      expectClean(r)
      const b = r.report!.bundles[0]!
      expect(b.swaps ?? []).toEqual([])
      expect(b.lanes.every((l) => [0, 2].includes(l.vias?.length ?? 0))).toBe(true)
      expect(b.split!.lanes.top!.length).toBe(8)
      expect(b.split!.lanes.bottom!.length).toBe(8)
      // Through the gap: 8 lanes on each layer at the bus pitch.
      for (const layer of LAYERS) expect(crossings(r, 0, layer).ys.length).toBe(8)
    })

  test("a far end with three lanes reversed can't be split into two ordered layers: LANE_ORDER_MISMATCH", async () => {
    const r = await renderWithLanes(splitBoard({ map: (k) => (k <= 3 ? 4 - k : k) }), splitBundles({ layers: LAYERS }))
    expect(r.errors[0]?.message).toMatch(/^LANE_ORDER_MISMATCH in bundle "DATA".*no choice of lanes for top and bottom/)
  })
})

describe('path: "auto" plans a bus split across two layers (D-034)', () => {
  test("the planner finds the gap that holds half the lanes on each layer, and the split bus routes through it", async () => {
    const r = await render("split-auto", [{ bus: "DATA", path: "auto", layers: ["top", "bottom"] }])
    expectClean(r)
    const b = r.report!.bundles[0]!
    expect(b.split!.layers).toEqual(LAYERS)
    // The guide crosses the holes' line inside the gap (holes 4.4 mm apart, centred on y = 0).
    const path = b.autoPath!.path as { x: number; y: number }[]
    const k = path.findIndex((q, i) => i > 0 && path[i - 1]!.x < 0 && q.x >= 0)
    const y = path[k - 1]!.y + ((path[k]!.y - path[k - 1]!.y) * (0 - path[k - 1]!.x)) / (path[k]!.x - path[k - 1]!.x)
    expect(Math.abs(y)).toBeLessThan(0.5)
  })

  test("the planned guide, passed back with its layers, routes the same", async () => {
    const auto = await render("split-auto", [{ bus: "DATA", path: "auto", layers: ["top", "bottom"] }])
    const drawn = await render("split-auto-drawn", [{ bus: "DATA", path: auto.report!.bundles[0]!.autoPath!.path, layers: ["top", "bottom"] }])
    expect(drawn.traces.map((t: any) => t.route)).toEqual(auto.traces.map((t: any) => t.route))
  })
})

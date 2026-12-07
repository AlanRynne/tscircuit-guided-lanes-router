import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { FANOUT_N, QFN_N, fanoutBoard, fanoutBundle, qfnBoard, qfnBundle } from "../examples/fanout"
import { crossingExits, exitViaPlace, fanoutLayerChanges, withFanoutExits } from "../src/fanout"
import { GuidedLanesError, solveGuidedLanes, type BundleConfig, type SimpleRouteJsonInput } from "../src"
import { renderWithLanes, type RenderResult } from "./fixtures/harness"

// Renders boards in tscircuit, with its fanout solver.
setDefaultTimeout(60_000)

/**
 * tscircuit's <fanout> region routes first; the lanes phase starts from its exits (entry: "fanout").
 * These check what the phase is handed, and that the lanes start where the fanout ended.
 */
const cache = new Map<string, Promise<RenderResult>>()
const render = (key: string, layer?: "top" | "bottom", bundleLayer = layer, map?: (k: number) => number, headerLayer?: "top" | "bottom") => {
  if (!cache.has(key)) cache.set(key, renderWithLanes(fanoutBoard({ layer, map, headerLayer }), [fanoutBundle(bundleLayer)]))
  return cache.get(key)!
}
const lane = (r: RenderResult, conn: string) => r.traces.find((t) => t.pcb_trace_id.startsWith(`${conn}_guided`))
const fanoutTraces = (r: RenderResult) => r.traces.filter((t) => String(t.pcb_trace_id).startsWith("fanout:"))

for (const layer of ["top", "bottom"] as const)
  describe(`fanout exits on ${layer} (${layer === "top" ? "F1" : "F2"})`, () => {
    const r = () => render(layer, layer === "bottom" ? "bottom" : undefined)

    test("routes with no errors and passes DRC; the fanout's own traces are kept", async () => {
      const x = await r()
      expect(x.errors.map((e) => e.message)).toEqual([])
      expect(x.drc.map((e: any) => e.message)).toEqual([])
      expect(fanoutTraces(x).length).toBe(FANOUT_N)
    })

    test(`the phase starts each connection at a fanout exit on ${layer}`, async () => {
      const x = await r()
      expect(x.srj!.connections.length).toBe(FANOUT_N)
      for (const c of x.srj!.connections) {
        const start = c.pointsToConnect[0]!
        expect(start.pointId).toMatch(/^pcb_breakout_point_/)
        expect(start.layer).toBe(layer)
      }
    })

    test("each lane starts exactly where its fanout trace ends, on the exit's layer", async () => {
      const x = await r()
      for (const c of x.srj!.connections) {
        const exit = c.pointsToConnect[0]!
        const t = lane(x, c.name)!
        const first = t.route[0]
        expect([first.x, first.y]).toEqual([expect.closeTo(exit.x, 6), expect.closeTo(exit.y, 6)])
        expect(t.route.every((p: any) => p.route_type === "wire" && p.layer === layer)).toBe(true)
        const fo = fanoutTraces(x).find((f) => f.source_trace_id === t.source_trace_id)!
        const last = fo.route[fo.route.length - 1]
        expect([last.x, last.y, last.layer]).toEqual([expect.closeTo(exit.x, 6), expect.closeTo(exit.y, 6), layer])
      }
    })

    test("lane order: the bus keeps the exits' order, which is U1's pin order", async () => {
      const x = await r()
      const byExit = [...x.srj!.connections].sort((a, b) => a.pointsToConnect[0]!.y - b.pointsToConnect[0]!.y).map((c) => c.name)
      const lanes = x.report!.bundles[0]!.lanes.map((l) => l.connection)
      expect(lanes).toEqual(byExit)
      // source_trace_k runs from U1.pin(k+1): the exits came out in pin order.
      expect(byExit).toEqual(Array.from({ length: FANOUT_N }, (_, k) => `source_trace_${k}`))
    })
  })

/** Each guided lane's route as runs: [layer, first point] per run, a via between runs. */
const runsOf = (t: any) => {
  const out: { layer: string; at: { x: number; y: number } }[] = []
  const vias: any[] = []
  for (const r of t.route) {
    if (r.route_type === "via") vias.push(r)
    else if (!out.length || out[out.length - 1]!.layer !== r.layer) out.push({ layer: r.layer, at: { x: r.x, y: r.y } })
  }
  return { runs: out, vias }
}
const guided = (r: RenderResult) => r.traces.filter((t) => String(t.pcb_trace_id).includes("_guided_"))

describe("fanout exits on another layer than the bundle (Phase 3 J)", () => {
  test("F3: exits on the bottom, a top bundle: each lane changes layer once, where its stub joins the lane", async () => {
    const x = await render("F3", "bottom", "top", undefined, "top")
    expect(x.errors.map((e) => e.message)).toEqual([])
    expect(x.drc.map((e: any) => e.message)).toEqual([])
    const b = x.report!.bundles[0]!
    expect(b.lanes.map((l) => l.vias?.length)).toEqual(Array(FANOUT_N).fill(1))
    expect(b.viaRows).toBeUndefined()
    // The fanout already went top → bottom inside the region; the report says the lanes come back.
    expect(b.warnings.some((w) => /change layer inside the fanout region/.test(w))).toBe(true)
    for (const c of x.srj!.connections) {
      const exit = c.pointsToConnect[0]!
      const { runs, vias } = runsOf(lane(x, c.name)!)
      expect(runs.map((r) => r.layer)).toEqual(["bottom", "top"])
      expect([runs[0]!.at.x, runs[0]!.at.y]).toEqual([expect.closeTo(exit.x, 6), expect.closeTo(exit.y, 6)])
      expect(vias.length).toBe(1)
      expect([vias[0].from_layer, vias[0].to_layer, vias[0].via_diameter]).toEqual(["bottom", "top", x.report!.bundles[0]!.rules.viaDiameter])
      // Exits closer than a via and its clearance: the via sits off the exit, where the stub meets its lane.
      expect(Math.hypot(vias[0].x - exit.x, vias[0].y - exit.y)).toBeGreaterThan(0.2)
      expect([runs[1]!.at.x, runs[1]!.at.y]).toEqual([expect.closeTo(vias[0].x, 9), expect.closeTo(vias[0].y, 9)])
    }
  })

  test("F4: exits 0.25 mm apart on top, a bottom bundle: vias staggered where needed, every pair clear", async () => {
    const x = await render("F4", undefined, "bottom", undefined, "bottom")
    expect(x.errors.map((e) => e.message)).toEqual([])
    expect(x.drc.map((e: any) => e.message)).toEqual([])
    const vias = guided(x).flatMap((t) => runsOf(t).vias)
    expect(vias.length).toBe(FANOUT_N)
    const rules = x.report!.bundles[0]!.rules
    for (let i = 0; i < vias.length; i++)
      for (let k = i + 1; k < vias.length; k++)
        expect(Math.hypot(vias[i].x - vias[k].x, vias[i].y - vias[k].y)).toBeGreaterThanOrEqual(rules.viaDiameter! + 0.1 - 1e-6)
    for (const t of guided(x)) expect(runsOf(t).runs.map((r) => r.layer)).toEqual(["top", "bottom"])
  })

  test("F5: exits 0.25 mm apart and a 0.3 mm pitch: the bus leaves on the exits' layer and changes through one via row", async () => {
    const f = (await import("../examples/fanout")).fanoutFixtures.find((x) => x.id === "F5")!
    const x = await renderWithLanes(f.board, f.bundles)
    expect(x.errors.map((e) => e.message)).toEqual([])
    expect(x.drc.map((e: any) => e.message)).toEqual([])
    const b = x.report!.bundles[0]!
    expect(b.layer).toBe("top")
    expect(b.viaRows!.length).toBe(1)
    expect([b.viaRows![0]!.from, b.viaRows![0]!.to]).toEqual(["top", "bottom"])
    for (const t of guided(x)) expect(runsOf(t).runs.map((r) => r.layer)).toEqual(["top", "bottom"])
  })

  test("FANOUT-QFN: a 0.4 mm QFN's exits on top, room for a via each: the via sits on the exit, the lane is all bottom", async () => {
    const x = await renderWithLanes(qfnBoard, [qfnBundle])
    expect(x.errors.map((e) => e.message)).toEqual([])
    expect(x.drc.map((e: any) => e.message)).toEqual([])
    expect(x.srj!.connections.length).toBe(QFN_N)
    for (const c of x.srj!.connections) {
      const exit = c.pointsToConnect[0]!
      expect(exit.layer).toBe("top")
      const { runs, vias } = runsOf(lane(x, c.name)!)
      expect(runs.map((r) => r.layer)).toEqual(["top", "bottom"])
      expect([vias[0].x, vias[0].y]).toEqual([expect.closeTo(exit.x, 6), expect.closeTo(exit.y, 6)])
    }
    // Lane order is the exits' order along the fanout's edge (here, up the QFN's right side).
    const byExit = [...x.srj!.connections].sort((a, b) => a.pointsToConnect[0]!.y - b.pointsToConnect[0]!.y).map((c) => c.name)
    expect(x.report!.bundles[0]!.lanes.map((l) => l.connection)).toEqual(byExit)
  })
})

describe("fanout exits: errors", () => {
  test("exits on the other layer still need far-end pads on the bundle's layer (LAYER_MISMATCH names the pad)", async () => {
    const x = await render("bottom-exits-top-bundle", "bottom", "top")
    const m = x.errors.map((e) => String(e.message)).find((s) => s.startsWith("LAYER_MISMATCH"))
    expect(m).toMatch(/pad pcb_port_\d+ is on bottom, the bundle is on top/)
  })

  test('far-end wiring that reverses the exits\' order, with swaps: "off", is LANE_ORDER_MISMATCH', async () => {
    const x = await renderWithLanes(fanoutBoard({ map: (k) => FANOUT_N + 1 - k }), [{ ...fanoutBundle(undefined), swaps: "off" }])
    expect(x.errors.map((e) => String(e.message)).some((s) => s.startsWith("LANE_ORDER_MISMATCH"))).toBe(true)
  })

  test("with lane swaps (the default) the reversed wiring routes, and passes DRC", async () => {
    const x = await render("reversed", undefined, undefined, (k) => FANOUT_N + 1 - k)
    expect(x.errors).toEqual([])
    expect(x.drc.filter((e: any) => !/not connected/.test(e.message))).toEqual([])
    expect(x.report!.bundles[0]!.swaps!.length).toBeGreaterThan(0)
  })
})

describe("withFanoutExits", () => {
  const base: SimpleRouteJsonInput = {
    layerCount: 2,
    minTraceWidth: 0.15,
    minTraceToPadEdgeClearance: 0.1,
    bounds: { minX: -10, maxX: 10, minY: -10, maxY: 10 },
    obstacles: [
      { obstacleId: "fanout-source-keepout:c0", isFanoutSourceKeepout: true, type: "rect", layers: ["top", "bottom"], center: { x: 0, y: 0 }, width: 4, height: 3, connectedTo: [] },
      { obstacleId: "pad", type: "rect", layers: ["top"], center: { x: 0, y: 0 }, width: 1, height: 1, connectedTo: ["c1"] },
    ],
    connections: [{ name: "c1", pointsToConnect: [{ x: 2, y: 0, layer: "top", pointId: "pcb_breakout_point_0" }, { x: 9, y: 0, layer: "top", pcb_port_id: "p9", pointId: "p9" }] }],
    traces: [
      { type: "pcb_trace", pcb_trace_id: "fanout:x", connection_name: "breakout:pcb_breakout_point_0", connectsTo: ["pcb_port_1", "pcb_breakout_point_0"], route: [] },
      { type: "pcb_trace", pcb_trace_id: "other", connection_name: "breakout:elsewhere", connectsTo: ["nowhere"], route: [] },
    ],
  }
  const out = withFanoutExits(base)

  test("shrinks the keepout so a lane may start on its edge; other obstacles are untouched", () => {
    const k = out.obstacles.find((o) => o.isFanoutSourceKeepout)!
    // half the widest (the 0.6 mm default via) + 0.15 mm clearance + 0.001
    expect(k.width).toBeCloseTo(4 - 2 * 0.451, 9)
    expect(k.height).toBeCloseTo(3 - 2 * 0.451, 9)
    expect(out.obstacles[1]).toBe(base.obstacles[1]!)
  })

  test("names a fanout trace after the connection whose exit it ends on", () => {
    expect(out.traces!.map((t) => t.connection_name)).toEqual(["c1", "breakout:elsewhere"])
  })

  test("drops a keepout too small to keep a centreline out, and leaves routing data without fanouts as it is", () => {
    const tiny = withFanoutExits({ ...base, obstacles: [{ ...base.obstacles[0]!, width: 0.8 }] })
    expect(tiny.obstacles).toEqual([])
    const plain = { ...base, obstacles: [base.obstacles[1]!], traces: [] }
    expect(withFanoutExits(plain)).toBe(plain)
  })
})

describe("fanout exits: order and layer change (hand-built routing data)", () => {
  const keepout = { obstacleId: "fanout-source-keepout:FO", isFanoutSourceKeepout: true, type: "rect" as const, layers: ["top", "bottom"], center: { x: 0, y: 0 }, width: 4, height: 4, connectedTo: [] }
  /** Exits at the given points on `layer`; each lane ends on a pad row at x = 20, in the exits' order. */
  const board = (exits: [number, number][], o: { layer?: string; layerCount?: number; farY?: (k: number) => number; padH?: number } = {}): SimpleRouteJsonInput => {
    const obstacles: SimpleRouteJsonInput["obstacles"] = [keepout]
    const connections = exits.map(([x, y], k) => {
      // Far pads at the bundle's default pitch (3 × 0.15 mm), so the lanes run straight into them.
      const fy = o.farY ? o.farY(k) : (k - (exits.length - 1) / 2) * 0.45
      obstacles.push({ type: "rect", layers: ["top"], center: { x: 20, y: fy }, width: 1.5, height: o.padH ?? 0.3, connectedTo: [`c${k}`], circuitJsonMetadata: { pcb_port_id: `p${k}` } })
      return { name: `c${k}`, pointsToConnect: [{ x, y, layer: o.layer ?? "top", pointId: `pcb_breakout_point_${k}` }, { x: 20, y: fy, layer: "top", pcb_port_id: `p${k}`, pointId: `p${k}` }] }
    })
    return { layerCount: o.layerCount ?? 2, minTraceWidth: 0.15, minTraceToPadEdgeClearance: 0.1, obstacles, connections, bounds: { minX: -10, maxX: 30, minY: -15, maxY: 15 }, buses: [{ busId: "B", name: "B", connectionNames: connections.map((c) => c.name), traceWidth: 0.15 }] as any }
  }
  let lastReport: any
  const code = (srj: SimpleRouteJsonInput, cfg: Partial<BundleConfig> = {}) => {
    try {
      lastReport = solveGuidedLanes(srj, { bundles: [{ bus: "B", entry: "fanout", path: [{ x: 5, y: 0 }, { x: 15, y: 0 }], relax: false, ...cfg }] }).report
      return "routed"
    } catch (e) {
      if (process.env.DEBUG) console.log((e as Error).message)
      return (e as GuidedLanesError).code
    }
  }
  const row = (n: number, gap: number): [number, number][] => Array.from({ length: n }, (_, k) => [2, (k - (n - 1) / 2) * gap])

  test("crossingExits: exits up one edge facing the bundle never cross", () => {
    expect(crossingExits([keepout], row(4, 0.5).map(([x, y], k) => ({ key: `e${k}`, pos: { x, y } })), { x: 1, y: 0 })).toBeUndefined()
  })

  test("crossingExits: an exit behind the bundle's start, round the region's corner, crosses the ones in front", () => {
    // The bundle heads up (+y) from the region's right; one exit is on the right edge, one on the bottom edge.
    // Along the edge the bottom one comes first (it wraps round outside); across the bundle it lands inside.
    const exits = [{ key: "right", pos: { x: 2, y: 0 } }, { key: "bottom", pos: { x: 1, y: -2 } }]
    expect(crossingExits([keepout], exits, { x: 0, y: 1 })).toEqual(["bottom", "right"])
  })

  test("crossingExits leaves exits away from every fanout region alone", () => {
    expect(crossingExits([keepout], [{ key: "a", pos: { x: 9, y: 0 } }, { key: "b", pos: { x: 9, y: 1 } }], { x: 1, y: 0 })).toBeUndefined()
  })

  test("exitViaPlace: a via each on the exits when they are a via and its clearance apart, else on the lanes", () => {
    const v = { pad: 0.3, viaToVia: 0.1, viaToTrace: 0.1, traceWidth: 0.15 }
    expect(exitViaPlace(row(4, 0.4).map(([x, y]) => ({ x, y })), v)).toBe("exit")
    expect(exitViaPlace(row(4, 0.39).map(([x, y]) => ({ x, y })), v)).toBe("lane")
    expect(exitViaPlace([{ x: 0, y: 0 }], v)).toBe("exit")
  })

  test("fanoutLayerChanges names the connections whose fanout trace has a via", () => {
    const srj = board(row(2, 1))
    srj.traces = [
      { type: "pcb_trace", pcb_trace_id: "f0", connection_name: "c0", connectsTo: ["pcb_breakout_point_0"], route: [{ route_type: "via", x: 0, y: 0, from_layer: "top", to_layer: "bottom" } as any] },
      { type: "pcb_trace", pcb_trace_id: "f1", connection_name: "c1", connectsTo: ["pcb_breakout_point_1"], route: [] },
    ]
    expect(fanoutLayerChanges(srj, ["c0", "c1"])).toEqual(["c0"])
  })

  test("exits on the bundle's layer route as before; on the other layer they route through vias", () => {
    expect(code(board(row(4, 0.8)))).toBe("routed")
    expect(code(board(row(4, 0.8), { layer: "bottom" }))).toBe("routed")
  })

  test("a one-layer board can't change layer: LAYER_MISMATCH names the exit", () => {
    expect(code(board(row(4, 0.8), { layer: "bottom", layerCount: 1 }))).toBe("LAYER_MISMATCH")
  })

  test("exits too close for a via each, and a pitch too tight for a via on each lane: the bundle changes layer through a via row", () => {
    // 0.3 mm via + 0.15 mm trace + 0.1 mm clearance need 0.325 mm; a 0.3 mm pitch leaves less, so the lanes
    // stay on the exits' layer for a stretch, then fan out through a row of vias (Phase 3 H) and back in.
    const srj = board(row(4, 0.25), { layer: "bottom", farY: (k) => (k - 1.5) * 0.3, padH: 0.15 })
    expect(code(srj, { pcbTraceSpacing: "0.3mm" })).toBe("routed")
    const b = lastReport.bundles[0]
    expect(b.layer).toBe("bottom")
    expect(b.viaRows.length).toBe(1)
    expect([b.viaRows[0].from, b.viaRows[0].to]).toEqual(["bottom", "top"])
    expect(b.warnings.some((w: string) => /changes layer through a via row/.test(w))).toBe(true)
  })

  test("no room for that via row on the guide's first straight: PITCH_TOO_SMALL, saying why", () => {
    const srj = board(row(4, 0.25), { layer: "bottom", farY: (k) => (k - 1.5) * 0.3, padH: 0.15 })
    expect(code(srj, { pcbTraceSpacing: "0.3mm", path: [{ x: 5, y: 0 }, { x: 6.5, y: 0 }, { x: 8, y: 1.5 }, { x: 15, y: 1.5 }] })).toBe("PITCH_TOO_SMALL")
  })

  test("exits on both sides of the bundle's start in an order that would cross: FANOUT_EXITS_CROSS", () => {
    // Bundle heads up from the right of the region; c0 exits on the bottom edge, c1 and c2 on the right edge.
    const srj = board([[1, -2.45], [2.45, 0], [2.45, 1]], { farY: (k) => k })
    for (const [k, c] of srj.connections.entries()) {
      c.pointsToConnect[1] = { ...c.pointsToConnect[1]!, x: 4 - k, y: 12 }
      srj.obstacles[k + 1] = { ...srj.obstacles[k + 1]!, center: { x: 4 - k, y: 12 }, width: 0.3, height: 1.5 }
    }
    expect(code(srj, { path: [{ x: 4, y: 3 }, { x: 4, y: 10 }] })).toBe("FANOUT_EXITS_CROSS")
  })
})

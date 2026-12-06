import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { FANOUT_N, fanoutBoard, fanoutBundle } from "../examples/fanout"
import { withFanoutExits } from "../src/fanout"
import type { SimpleRouteJsonInput } from "../src"
import { renderWithLanes, type RenderResult } from "./fixtures/harness"

// Renders boards in tscircuit, with its fanout solver.
setDefaultTimeout(60_000)

/**
 * tscircuit's <fanout> region routes first; the lanes phase starts from its exits (entry: "fanout").
 * These check what the phase is handed, and that the lanes start where the fanout ended.
 */
const cache = new Map<string, Promise<RenderResult>>()
const render = (key: string, layer?: "top" | "bottom", bundleLayer = layer, map?: (k: number) => number) => {
  if (!cache.has(key)) cache.set(key, renderWithLanes(fanoutBoard({ layer, map }), [fanoutBundle(bundleLayer)]))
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

describe("fanout exits: errors", () => {
  test("a bundle on the other layer from the exits is LAYER_MISMATCH, naming an exit", async () => {
    const x = await render("bottom-exits-top-bundle", "bottom", "top")
    const m = x.errors.map((e) => String(e.message)).find((s) => s.startsWith("LAYER_MISMATCH"))
    expect(m).toMatch(/fanout exit pcb_breakout_point_\d+ is on bottom, the bundle is on top/)
  })

  test("far-end wiring that reverses the exits' order is LANE_ORDER_MISMATCH", async () => {
    const x = await render("reversed", undefined, undefined, (k) => FANOUT_N + 1 - k)
    expect(x.errors.map((e) => String(e.message)).some((s) => s.startsWith("LANE_ORDER_MISMATCH"))).toBe(true)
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

import { describe, expect, test } from "bun:test"
import type { SimpleRouteJson as CoreSimpleRouteJson } from "@tscircuit/core"
import { dir, turnDeg } from "../src/geometry"
import { GuidedLanesError, guidedLanes, solveGuidedLanes, type BundleConfig, type SimpleRouteJsonInput } from "../src"

/** A small hand-built routing problem: each lane lists its pads; every pad is a 1.5 × 0.6 mm SMT pad. */
function srj(o: {
  lanes: { name: string; pads: [number, number][] }[]
  buses?: SimpleRouteJsonInput["buses"]
  pairs?: SimpleRouteJsonInput["differentialPairs"]
  traces?: SimpleRouteJsonInput["traces"]
  padLayer?: string
}): SimpleRouteJsonInput {
  let port = 0
  const obstacles: SimpleRouteJsonInput["obstacles"] = []
  const connections = o.lanes.map((l) => ({
    name: l.name,
    nominalTraceWidth: 0.15,
    pointsToConnect: l.pads.map(([x, y]) => {
      const id = `pcb_port_${port++}`
      obstacles.push({ type: "rect", layers: [o.padLayer ?? "top"], center: { x, y }, width: 1.5, height: 0.6, connectedTo: [l.name], circuitJsonMetadata: { pcb_port_id: id } })
      return { x, y, layer: o.padLayer ?? "top", pcb_port_id: id }
    }),
  }))
  return {
    layerCount: 2,
    minTraceWidth: 0.15,
    obstacles,
    connections,
    bounds: { minX: -40, maxX: 40, minY: -20, maxY: 20 },
    buses: o.buses,
    differentialPairs: o.pairs,
    traces: o.traces,
  }
}

const fourLanes = (dx = 30) =>
  [0, 1, 2, 3].map((k) => ({ name: `c${k}`, pads: [[-dx, (k - 1.5) * 1.27], [dx, (k - 1.5) * 1.27]] as [number, number][] }))
const bus = (names: string[], extra: object = {}) => [{ busId: "BUS", name: "BUS", connectionNames: names, traceWidth: 0.2, ...extra }]
const path = [{ x: -25, y: 0 }, { x: 25, y: 0 }]
const codeOf = (fn: () => unknown) => {
  try {
    fn()
  } catch (e) {
    return (e as GuidedLanesError).code
  }
  return "no error"
}
const solve = (p: SimpleRouteJsonInput, bundles: BundleConfig[]) => solveGuidedLanes(p, { bundles })

describe("routing-data cases a board can't produce", () => {
  test("E8 a lane with a third pad mid-run → MULTI_DROP_NET", () => {
    const lanes = fourLanes()
    lanes[1]!.pads.push([0, -4])
    expect(codeOf(() => solve(srj({ lanes, buses: bus(lanes.map((l) => l.name)) }), [{ bus: "BUS", path }]))).toBe("MULTI_DROP_NET")
  })

  test("a lane may have more than two pads when the extras sit beside its end pad (USB-C)", () => {
    const lanes = fourLanes()
    lanes[0]!.pads.push([-30, -3.3]) // a second pad for the same signal, just outside the row
    const { traces } = solve(srj({ lanes, buses: bus(lanes.map((l) => l.name)) }), [{ bus: "BUS", path }])
    const c0 = traces.filter((t) => t.connection_name === "c0")
    expect(c0.length).toBe(2)
    expect(c0[1]!.route.at(-1)).toMatchObject({ x: -30, y: -3.3 })
  })

  test("every connection in the phase must belong to a bundle", () => {
    const lanes = fourLanes()
    expect(codeOf(() => solve(srj({ lanes, buses: bus(["c0", "c1", "c2"]) }), [{ bus: "BUS", path }]))).toBe("UNGUIDED_CONNECTION")
  })

  test("a bundle with no name takes the phase's only bus", () => {
    const lanes = fourLanes()
    const { report } = solve(srj({ lanes, buses: bus(lanes.map((l) => l.name)) }), [{ path }])
    expect(report.bundles[0]!.bundle).toBe("BUS")
  })

  test("a pair is picked by index; a name only matches the phase's only pair, with a warning", () => {
    const lanes = [
      { name: "dp", pads: [[-20, -0.325], [20, -0.325]] as [number, number][] },
      { name: "dm", pads: [[-20, 0.325], [20, 0.325]] as [number, number][] },
    ]
    const pairs = [{ connectionNames: ["dp", "dm"] as [string, string], lengthTolerance: 0.635, traceGap: 0.15 }]
    const p = srj({ lanes, pairs })
    expect(solve(p, [{ pair: 0, path: [{ x: -15, y: 0 }, { x: 15, y: 0 }] }]).report.bundles[0]!.kind).toBe("pair")
    const named = solve(p, [{ pair: "USB", path: [{ x: -15, y: 0 }, { x: 15, y: 0 }] }]).report.bundles[0]!
    expect(named.warnings[0]).toContain("no pair names")
    expect(codeOf(() => solve(p, [{ pair: 1, path }]))).toBe("UNKNOWN_BUNDLE")
  })

  test("a pair needs a gap", () => {
    const lanes = [
      { name: "dp", pads: [[-20, -0.325], [20, -0.325]] as [number, number][] },
      { name: "dm", pads: [[-20, 0.325], [20, 0.325]] as [number, number][] },
    ]
    const p = srj({ lanes, pairs: [{ connectionNames: ["dp", "dm"], lengthTolerance: 0.635 }] })
    expect(codeOf(() => solve(p, [{ pair: 0, path }]))).toBe("MISSING_PAIR_GAP")
    expect(solve(p, [{ pair: 0, path: [{ x: -15, y: 0 }, { x: 15, y: 0 }], pcbTraceGap: "0.15mm" }]).report.bundles[0]!.pitch).toBeCloseTo(0.3, 9)
  })

  test("pads on another layer → LAYER_MISMATCH", () => {
    const lanes = fourLanes()
    expect(codeOf(() => solve(srj({ lanes, buses: bus(lanes.map((l) => l.name)), padLayer: "bottom" }), [{ bus: "BUS", path }]))).toBe("LAYER_MISMATCH")
  })

  test("traces from an earlier phase are obstacles", () => {
    const lanes = fourLanes()
    const traces = [
      {
        type: "pcb_trace" as const,
        pcb_trace_id: "early",
        connection_name: "other",
        route: [
          { route_type: "wire" as const, x: 0, y: -10, width: 0.15, layer: "top" },
          { route_type: "wire" as const, x: 0, y: 10, width: 0.15, layer: "top" },
        ],
      },
    ]
    expect(codeOf(() => solve(srj({ lanes, buses: bus(lanes.map((l) => l.name)), traces }), [{ bus: "BUS", path }]))).toBe("OBSTACLE_COLLISION")
  })

  test("a lane pitch that leaves less than the clearance → PITCH_TOO_SMALL", () => {
    const lanes = fourLanes()
    expect(codeOf(() => solve(srj({ lanes, buses: bus(lanes.map((l) => l.name)) }), [{ bus: "BUS", path, pcbTraceSpacing: "0.3mm" }]))).toBe("PITCH_TOO_SMALL")
  })

  test("errors name the bundle, the place and the fix", () => {
    const lanes = fourLanes()
    try {
      solve(srj({ lanes, buses: bus(lanes.map((l) => l.name)) }), [{ bus: "BUS", path: [{ x: -25, y: 0 }, { x: 25, y: 10 }] }])
      throw new Error("expected a failure")
    } catch (e) {
      const err = e as GuidedLanesError
      expect(err.code).toBe("UNSUPPORTED_ANGLE")
      expect(err.bundle).toBe("BUS")
      expect(err.at).toBe("path segment 0")
      expect(err.message).toContain("Fix: Adjust the path points")
    }
  })
})

describe("P7 hook: the local-autorouter contract", () => {
  const lanes = fourLanes()
  const problem = srj({ lanes, buses: bus(lanes.map((l) => l.name)) })

  test("start() emits complete with the traces; solveSync() returns the same", async () => {
    const router = await guidedLanes({ bundles: [{ bus: "BUS", path }] })(problem)
    const done = new Promise<any>((resolve, reject) => {
      router.on("complete", resolve)
      router.on("error", (e) => reject(e.error))
    })
    router.start()
    const ev = await done
    expect(ev.type).toBe("complete")
    expect(ev.traces.length).toBe(4)
    expect(router.solveSync()).toEqual(ev.traces)
    expect(ev.traces[0].route[0]).toMatchObject({ route_type: "wire", layer: "top", width: 0.2 })
  })

  test("a failure is emitted as an error event, never a partial route", async () => {
    const router = await guidedLanes({ bundles: [{ bus: "NOPE", path }] })(problem)
    const ev = await new Promise<any>((resolve) => {
      router.on("complete", () => resolve({ type: "complete" }))
      router.on("error", resolve)
      router.start()
    })
    expect(ev.type).toBe("error")
    expect((ev.error as GuidedLanesError).code).toBe("UNKNOWN_BUNDLE")
    expect(() => router.solveSync()).toThrow(GuidedLanesError)
  })

  test("stop() before the run cancels it", async () => {
    const router = await guidedLanes({ bundles: [{ bus: "BUS", path }] })(problem)
    let fired = false
    router.on("complete", () => (fired = true))
    router.start()
    router.stop()
    await new Promise((r) => setTimeout(r, 20))
    expect(fired).toBe(false)
  })

  test("core's SimpleRouteJson is accepted where this package reads routing data", () => {
    const accept = (_: SimpleRouteJsonInput) => true
    const fromCore = problem as unknown as CoreSimpleRouteJson
    expect(accept(fromCore)).toBe(true)
  })
})

describe("taps: lanes that join along the path, with vias", () => {
  // Four pads in a row below a horizontal path, each joining where it sits; the far end is a pad row.
  const lanes = [0, 1, 2, 3].map((k) => ({ name: `t${k}`, pads: [[-20 + k * 8, -6], [30, (1.5 - k) * 1.27]] as [number, number][] }))
  const tapPath = [{ x: -24, y: 0 }, { x: 25, y: 0 }]

  test("each lane joins beside its pad; the first to join runs farthest from the pads", () => {
    const { traces } = solve(srj({ lanes, buses: bus(lanes.map((l) => l.name)) }), [{ bus: "BUS", path: tapPath, entry: "taps", maxUncoupled: "10mm" }])
    const laneY = (name: string) => (traces.find((t) => t.connection_name === name)!.route as any[]).find((p, i, r) => i > 0 && p.y === r[i + 1]?.y)!.y
    expect(laneY("t0")).toBeGreaterThan(laneY("t1"))
    expect(laneY("t2")).toBeGreaterThan(laneY("t3"))
  })

  test("a via moves the start onto the other layer and back", () => {
    const vias = lanes.map((l) => ({ x: l.pads[0]![0], y: -3 }))
    const p = srj({ lanes, buses: bus(lanes.map((l) => l.name)) })
    for (const o of p.obstacles) if (o.center.y === -6) o.layers = ["top", "bottom"] // through-hole start pads
    const { traces } = solve(p, [{ bus: "BUS", path: tapPath, entry: "taps", vias, maxUncoupled: "10mm" }])
    const r = traces[0]!.route as any[]
    expect(r[0]).toMatchObject({ route_type: "wire", layer: "bottom", y: -6 })
    expect(r[1]).toMatchObject({ route_type: "wire", layer: "bottom", y: -3 })
    expect(r[2]).toMatchObject({ route_type: "via", from_layer: "bottom", to_layer: "top", y: -3 })
    expect(r.slice(3).every((q) => q.layer === "top")).toBe(true)
  })

  test("a chain of vias: an SMD pad drops to the bottom, runs there, and comes back up", () => {
    const vias = [[{ x: -20, y: -9 }, { x: -20, y: -3 }]]
    const moved = lanes.map((l, k) => (k === 0 ? { ...l, pads: [[-20, -9.5], l.pads[1]!] as [number, number][] } : l))
    const { traces } = solve(srj({ lanes: moved, buses: bus(moved.map((l) => l.name)) }), [{ bus: "BUS", path: tapPath, entry: "taps", vias, maxUncoupled: "15mm" }])
    const r = traces.find((t) => t.connection_name === "t0")!.route as any[]
    expect(r.filter((q) => q.route_type === "via").map((q) => `${q.from_layer}>${q.to_layer}`)).toEqual(["top>bottom", "bottom>top"])
    expect(r[0]).toMatchObject({ layer: "top", y: -9.5 })
    expect(r.find((q) => q.route_type === "wire" && q.layer === "bottom")).toBeDefined()
  })

  test("approach waypoints: the lane bends on the bundle layer before it joins, corners cut to 45°", () => {
    const moved = lanes.map((l, k) => (k === 0 ? { ...l, pads: [[-26, -9.5], l.pads[1]!] as [number, number][] } : l))
    const approach = [[{ x: -20, y: -9.5 }, { x: -20, y: -3 }]]
    const { traces } = solve(srj({ lanes: moved, buses: bus(moved.map((l) => l.name)) }), [{ bus: "BUS", path: tapPath, entry: "taps", approach, maxUncoupled: "20mm" }])
    const r = traces.find((t) => t.connection_name === "t0")!.route as any[]
    expect(r.every((q) => q.route_type === "wire" && q.layer === "top")).toBe(true)
    const pts = r.map((q) => ({ x: q.x, y: q.y }))
    for (let i = 1; i < pts.length - 1; i++) expect(Math.abs(turnDeg(dir(pts[i - 1]!, pts[i]!), dir(pts[i]!, pts[i + 1]!)))).toBeLessThanOrEqual(45 + 1e-6)
  })

  test('vias: "auto" adds a via where the net runs on the other layer, and only there', () => {
    const p = srj({ lanes, buses: bus(lanes.map((l) => l.name)) })
    for (const o of p.obstacles) if (o.center.y === -6) o.layers = ["top", "bottom"]
    // Earlier copper hanging off t0's pad on the bottom and off t1's pad on top (the same nets: they share the pad).
    const link = (name: string, x: number, layer: string) => ({
      type: "pcb_trace" as const,
      pcb_trace_id: `${name}_link`,
      connection_name: `${name}_link`,
      route: [
        { route_type: "wire" as const, x, y: -6, width: 0.15, layer },
        { route_type: "wire" as const, x, y: -15, width: 0.15, layer },
      ],
    })
    p.traces = [link("t0", -20, "bottom"), link("t1", -12, "top")]
    for (const o of p.obstacles) if (o.center.x === -20 && o.center.y === -6) o.connectedTo.push("t0_link")
    for (const o of p.obstacles) if (o.center.x === -12 && o.center.y === -6) o.connectedTo.push("t1_link")
    const { traces } = solve(p, [{ bus: "BUS", path: tapPath, entry: "taps", vias: "auto", maxUncoupled: "10mm" }])
    const viasOf = (n: string) => (traces.find((t) => t.connection_name === n)!.route as any[]).filter((q) => q.route_type === "via")
    expect(viasOf("t0").length).toBe(1)
    expect(viasOf("t0")[0]).toMatchObject({ x: -20, from_layer: "bottom", to_layer: "top" })
    // The via sits on the lane itself: the next wire runs straight along the path from it, no stub.
    const r0 = traces.find((t) => t.connection_name === "t0")!.route as any[]
    const vi = r0.findIndex((q) => q.route_type === "via")
    expect(r0[vi + 2]).toMatchObject({ route_type: "wire", layer: "top", y: r0[vi]!.y })
    expect(r0[vi + 2].x).toBeGreaterThan(r0[vi]!.x)
    expect(viasOf("t1").length).toBe(0)
    expect(viasOf("t2").length).toBe(0) // no existing copper: stays on the bundle layer
  })

  test("a via on an SMD pad's lane → LAYER_MISMATCH; a pad beside no straight → TAP_OFF_PATH", () => {
    const p = srj({ lanes, buses: bus(lanes.map((l) => l.name)) })
    expect(codeOf(() => solve(p, [{ bus: "BUS", path: tapPath, entry: "taps", vias: [{ x: -20, y: -3 }], maxUncoupled: "10mm" }]))).toBe("LAYER_MISMATCH")
    expect(codeOf(() => solve(p, [{ bus: "BUS", path: [{ x: -10, y: 0 }, { x: 25, y: 0 }], entry: "taps", maxUncoupled: "10mm" }]))).toBe("TAP_OFF_PATH")
  })
})

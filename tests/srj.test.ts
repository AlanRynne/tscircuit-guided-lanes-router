import { describe, expect, test } from "bun:test"
import type { SimpleRouteJson as CoreSimpleRouteJson } from "@tscircuit/core"
import { checkTree, minGap } from "./helpers/plan"
import { slowTest } from "./helpers/slow"
import { dir, segSegDist, turnDeg } from "../src/geometry"
import { GuidedLanesError, guidedLanes, planBundle, solveGuidedLanes, type BundleConfig, type SimpleRouteJsonInput } from "../src"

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
    // Hand-built routing data: the board rules a tscircuit board would send.
    minTraceToPadEdgeClearance: 0.15,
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
    expect(codeOf(() => solveGuidedLanes(srj({ lanes, buses: bus(["c0", "c1", "c2"]) }), { bundles: [{ bus: "BUS", path }], strict: true }))).toBe("UNGUIDED_CONNECTION")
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
    const board = srj({ lanes, buses: bus(lanes.map((l) => l.name)), traces })
    // The fit check sees it before routing; stage 1 refuses it too.
    expect(codeOf(() => solve(board, [{ bus: "BUS", path, around: false }]))).toBe("BUNDLE_DOES_NOT_FIT")
    expect(codeOf(() => solveGuidedLanes(board, { bundles: [{ bus: "BUS", path, around: false }], checkFit: false }))).toBe("OBSTACLE_COLLISION")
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

describe("taps: edge cases", () => {
  type P = [number, number]
  /** Lanes from start pads (each on `startLayers`) to an end row at x = 30, centred on `endY`, top first. */
  const tapProblem = (o: { starts: { name: string; at: P; layers?: string[] }[]; endY?: number; endOrder?: string[]; extra?: any[] }) => {
    const order = o.endOrder ?? o.starts.map((s) => s.name)
    const obstacles: any[] = [...(o.extra ?? [])]
    const connections = o.starts.map((s) => {
      const k = order.indexOf(s.name)
      const end = { x: 30, y: (o.endY ?? 0) + ((order.length - 1) / 2 - k) * 1.27 }
      const layers = s.layers ?? ["top"]
      const pts = [
        { x: s.at[0], y: s.at[1], layer: layers[0]!, pcb_port_id: `${s.name}_a` },
        { x: end.x, y: end.y, layer: "top", pcb_port_id: `${s.name}_b` },
      ]
      obstacles.push({ type: "rect", layers, center: { x: s.at[0], y: s.at[1] }, width: 1.5, height: 0.6, connectedTo: [s.name], circuitJsonMetadata: { pcb_port_id: pts[0]!.pcb_port_id } })
      obstacles.push({ type: "rect", layers: ["top"], center: end, width: 1.5, height: 0.6, connectedTo: [s.name], circuitJsonMetadata: { pcb_port_id: pts[1]!.pcb_port_id } })
      return { name: s.name, pointsToConnect: pts }
    })
    return { layerCount: 2, minTraceWidth: 0.15, minTraceToPadEdgeClearance: 0.15, obstacles, connections, bounds: { minX: -40, maxX: 40, minY: -30, maxY: 30 }, buses: bus(o.starts.map((s) => s.name)) } as SimpleRouteJsonInput
  }
  const east = [{ x: -24, y: 0 }, { x: 25, y: 0 }]
  const taps = (extra: Partial<BundleConfig> = {}): BundleConfig[] => [{ bus: "BUS", path: east, entry: "taps", maxUncoupled: "20mm", ...extra }]
  const route = (traces: any[], name: string) => traces.find((t) => t.connection_name === name)!.route as any[]
  /** Where a lane crosses x = x0 on the top layer. */
  const yAt = (r: any[], x0: number) => {
    const w = r.filter((q) => q.route_type === "wire")
    for (let i = 0; i < w.length - 1; i++)
      if (w[i].layer === "top" && w[i + 1].layer === "top" && (w[i].x - x0) * (w[i + 1].x - x0) <= 0 && w[i].x !== w[i + 1].x)
        return w[i].y + ((x0 - w[i].x) * (w[i + 1].y - w[i].y)) / (w[i + 1].x - w[i].x)
    return NaN
  }

  test("start pads only on the other layer reach the bundle through vias (auto and explicit)", () => {
    const starts = [{ name: "a", at: [-20, -6] as P, layers: ["bottom"] }, { name: "b", at: [-12, -6] as P, layers: ["bottom"] }]
    const p = tapProblem({ starts, endOrder: ["a", "b"] })
    for (const vias of ["auto", [{ x: -20, y: -3 }, { x: -12, y: -3 }]] as BundleConfig["vias"][]) {
      const { traces } = solve(p, taps({ vias }))
      for (const n of ["a", "b"]) {
        const r = route(traces, n)
        expect(r[0]).toMatchObject({ route_type: "wire", layer: "bottom" })
        expect(r.filter((q) => q.route_type === "via").length).toBe(1)
      }
    }
    // Without a via, a bottom-only start pad still can't join a top bundle.
    expect(codeOf(() => solve(p, taps({ vias: [] })))).toBe("LAYER_MISMATCH")
    expect(codeOf(() => solve(p, taps()))).toBe("LAYER_MISMATCH")
  })

  test("an auto via on its lane clears the lane beside it; a via too big for the pitch → PITCH_TOO_SMALL", () => {
    const starts = [0, 1, 2].map((k) => ({ name: `c${k}`, at: [-20 + k * 8, -6] as P, layers: ["top", "bottom"] }))
    const p = tapProblem({ starts })
    p.traces = starts.map((s) => ({ type: "pcb_trace" as const, pcb_trace_id: `${s.name}_col`, connection_name: `${s.name}_col`, route: [
      { route_type: "wire" as const, x: s.at[0], y: s.at[1], width: 0.25, layer: "bottom" },
      { route_type: "wire" as const, x: s.at[0], y: 15, width: 0.25, layer: "bottom" },
    ] }))
    for (const o of p.obstacles) for (const s of starts) if (o.center.x === s.at[0] && o.center.y === s.at[1]) o.connectedTo.push(`${s.name}_col`)
    const { traces, report } = solve(p, taps({ vias: "auto" }))
    const b = report.bundles[0]!
    for (const s of starts) {
      const v = route(traces, s.name).find((q) => q.route_type === "via")!
      for (const o of starts.filter((x) => x !== s)) {
        const w = route(traces, o.name).filter((q) => q.route_type === "wire" && q.layer === "top")
        for (let i = 0; i < w.length - 1; i++) expect(segSegDist(v, v, w[i], w[i + 1]) - 0.3 - b.width / 2).toBeGreaterThanOrEqual(0.15 - 1e-9)
      }
    }
    expect(codeOf(() => solve(p, taps({ vias: "auto", viaDiameter: "1mm" })))).toBe("PITCH_TOO_SMALL")
  })

  test("an auto via needs room between its pad and its lane → SEGMENT_TOO_SHORT", () => {
    const p = tapProblem({ starts: [{ name: "c", at: [-20, -0.8], layers: ["top", "bottom"] }] })
    p.traces = [{ type: "pcb_trace", pcb_trace_id: "col", connection_name: "col", route: [
      { route_type: "wire", x: -20, y: -0.8, width: 0.25, layer: "bottom" },
      { route_type: "wire", x: -20, y: -15, width: 0.25, layer: "bottom" },
    ] }]
    p.obstacles[0]!.connectedTo.push("col")
    expect(codeOf(() => solve(p, taps({ vias: "auto", viaDiameter: "0.6mm", viaHoleDiameter: "0.3mm" })))).toBe("SEGMENT_TOO_SHORT")
  })

  test("a line can join after a bend; it never runs on the segments before its join", () => {
    const path = [{ x: -24, y: 0 }, { x: 10, y: 0 }, { x: 10, y: -12 }, { x: 25, y: -12 }]
    const p = tapProblem({ starts: [{ name: "a", at: [-20, -6] }, { name: "b", at: [4, -8] }], endY: -12, endOrder: ["a", "b"] })
    const { traces } = solve(p, [{ bus: "BUS", path, entry: "taps", maxUncoupled: "20mm" }])
    const a = route(traces, "a")
    const b = route(traces, "b")
    expect(a.some((q) => q.y > 0)).toBe(true) // a runs along the first segment, on its left (north)
    expect(Math.max(...b.map((q) => q.y))).toBeLessThan(-5) // b joins the southbound segment
    expect(b.some((q, i) => i > 0 && Math.abs(q.x - b[i - 1].x) < 1e-9 && Math.abs(q.x - 9.7) < 1e-9)).toBe(true) // its lane, 0.3 mm west of the path
  })

  test("lines joining from both sides: on each side, the first to join runs nearest the path", () => {
    const starts = [
      { name: "R0", at: [-20, -6] as P },
      { name: "R1", at: [-12, -6] as P },
      { name: "L0", at: [-16, 6] as P },
      { name: "L1", at: [-8, 6] as P },
    ]
    const { traces } = solve(tapProblem({ starts, endOrder: ["L1", "L0", "R0", "R1"] }), taps())
    const ys = Object.fromEntries(starts.map((s) => [s.name, yAt(route(traces, s.name), 0)]))
    expect(ys.R1!).toBeLessThan(ys.R0!)
    expect(ys.R0!).toBeLessThan(ys.L0!)
    expect(ys.L0!).toBeLessThan(ys.L1!)
    for (const [lo, hi] of [["R1", "R0"], ["R0", "L0"], ["L0", "L1"]] as const) expect(ys[hi]! - ys[lo]!).toBeCloseTo(0.6, 9)
  })

  test("approach: a turn sharper than 90° → UNSUPPORTED_ANGLE; vias and approach on one pad → MULTI_DROP_NET", () => {
    const p = tapProblem({ starts: [{ name: "a", at: [-20, -9], layers: ["top", "bottom"] }] })
    expect(codeOf(() => solve(p, taps({ approach: [[{ x: -14, y: -9 }, { x: -17, y: -6 }]] })))).toBe("UNSUPPORTED_ANGLE")
    expect(codeOf(() => solve(p, taps({ approach: [[{ x: -20, y: -4 }]], vias: [{ x: -20, y: -4 }] })))).toBe("MULTI_DROP_NET")
  })

  test("clearance is per layer: bottom copper doesn't block a top lane, but does block a bottom run", () => {
    const blocker = (x: number, y: number) => ({ type: "rect", layers: ["bottom"], center: { x, y }, width: 1, height: 1, connectedTo: [] })
    const starts = [{ name: "a", at: [-20, -6] as P, layers: ["top", "bottom"] }]
    expect(solve(tapProblem({ starts, extra: [blocker(0, 0)] }), taps()).traces.length).toBe(1)
    expect(codeOf(() => solve(tapProblem({ starts, extra: [blocker(-20, -4.5)] }), taps({ vias: [{ x: -20, y: -3 }] })))).toBe("OBSTACLE_COLLISION")
  })
  /** Where the top-layer copper of each lane crosses the horizontal line y = y0. */
  const xsAtY = (traces: any[], y0: number) => {
    const xs: number[] = []
    for (const t of traces) {
      const w = (t.route as any[]).filter((q) => q.route_type === "wire" && q.layer === "top")
      for (let i = 0; i < w.length - 1; i++)
        if ((w[i].y - y0) * (w[i + 1].y - y0) <= 0 && w[i].y !== w[i + 1].y) xs.push(w[i].x + ((y0 - w[i].y) * (w[i + 1].x - w[i].x)) / (w[i + 1].y - w[i].y))
    }
    return xs.sort((a, b) => a - b)
  }

  test("a tree: lines tap a branch, the branch merges into the trunk as one block at exact pitch", () => {
    const starts = [{ name: "b1", at: [-6, -12] as P }, { name: "b2", at: [-6, -8] as P }, { name: "top", at: [-18, 6] as P }]
    const p = tapProblem({ starts, endOrder: ["top", "b1", "b2"] })
    const branches = [[{ x: -10, y: -16 }, { x: -10, y: 0 }]]
    const { traces } = solve(p, taps({ branches }))
    // Up the branch: b1 alone below b2's tap, then both at 0.6 mm pitch.
    expect(xsAtY(traces, -10).length).toBe(1)
    const both = xsAtY(traces, -4)
    expect(both.length).toBe(2)
    expect(both[1]! - both[0]!).toBeCloseTo(0.6, 9)
    // Along the trunk: all three at 0.6 mm pitch, the branch's block on the side it came from (south).
    const ys = Object.fromEntries(starts.map((x) => [x.name, yAt(route(traces, x.name), 10)]))
    expect(ys.b2!).toBeLessThan(ys.b1!)
    expect(ys.b1!).toBeLessThan(ys.top!)
    expect(ys.b1! - ys.b2!).toBeCloseTo(0.6, 9)
    expect(ys.top! - ys.b1!).toBeCloseTo(0.6, 9)
    // Every bend is 45° or less.
    for (const t of traces) {
      const pts = (t.route as any[]).map((q) => ({ x: q.x, y: q.y }))
      for (let i = 1; i < pts.length - 1; i++) expect(Math.abs(turnDeg(dir(pts[i - 1]!, pts[i]!), dir(pts[i]!, pts[i + 1]!)))).toBeLessThanOrEqual(45 + 1e-6)
    }
  })

  test("a branch can end on another branch", () => {
    const starts = [{ name: "inner", at: [-6, -8] as P }, { name: "outer", at: [-17, -19] as P }]
    const p = tapProblem({ starts, endOrder: ["outer", "inner"] })
    const branches = [
      [{ x: -10, y: -22 }, { x: -10, y: 0 }],
      [{ x: -24, y: -15 }, { x: -10, y: -15 }],
    ]
    const { traces } = solve(p, taps({ branches }))
    expect(yAt(route(traces, "outer"), 10) - yAt(route(traces, "inner"), 10)).toBeCloseTo(0.6, 9)
    // Up the first branch: only "outer" between the second branch's merge (y = -15) and inner's tap (y = -8)...
    expect(xsAtY(traces, -12).length).toBe(1)
    // ...then both, 0.6 mm apart.
    const xs = xsAtY(traces, -4)
    expect(xs.length).toBe(2)
    expect(xs[1]! - xs[0]!).toBeCloseTo(0.6, 9)
  })

  test("branch errors: off the tree, merging backwards, in a loop, or without taps", () => {
    const p = tapProblem({ starts: [{ name: "a", at: [-6, -8] }] })
    expect(codeOf(() => solve(p, taps({ branches: [[{ x: -10, y: -16 }, { x: -10, y: -2 }]] })))).toBe("TAP_OFF_PATH")
    expect(codeOf(() => solve(p, taps({ branches: [[{ x: 0, y: -16 }, { x: 0, y: -6 }, { x: -10, y: 4 }, { x: -10, y: 0 }]] })))).toBe("UNSUPPORTED_ANGLE")
    const loop = [
      [{ x: 0, y: -10 }, { x: 0, y: -4 }],
      [{ x: -3, y: -4 }, { x: 0, y: -4 }, { x: 0, y: -7 }],
    ]
    expect(codeOf(() => solve(p, taps({ branches: loop })))).toBe("TAP_OFF_PATH")
    expect(codeOf(() => solve(p, [{ bus: "BUS", path: east, branches: [[{ x: -10, y: -16 }, { x: -10, y: 0 }]] }]))).toBe("CONFIG_INVALID")
  })
  /** The tree's lines that cross y = y0 (path and branches). */
  const treeLinesAt = (tree: { path: { x: number; y: number }[]; branches: { x: number; y: number }[][] }, y0: number) =>
    [tree.path, ...tree.branches].filter((l) => l.some((a, i) => i > 0 && (a.y - y0) * (l[i - 1]!.y - y0) < 0)).length

  test("auto tree: lines merge before the trunk, more so with a higher merge, and follow a guide", () => {
    const p = tapProblem({ starts: [{ name: "a", at: [-14, -20] }, { name: "b", at: [-6, -20] }], endOrder: ["a", "b"] })
    const plan = (extra: Partial<BundleConfig>) => {
      // relax: false: the planned tree as planned (relaxing may pull the trunk off y = 10).
      // comb: false: these are the grid search's merges (the comb would give each column a branch).
      const r = solve(p, taps({ tree: "auto", maxUncoupled: "5mm", relax: false, ...extra, tree: { comb: false, ...(typeof extra.tree === "object" ? extra.tree : {}) } }))
      // Stage 1 routes the planned tree: lanes at exact pitch along the trunk.
      const ys = ["a", "b"].map((n) => yAt(route(r.traces, n), 10))
      expect(Math.abs(ys[0]! - ys[1]!)).toBeCloseTo(0.6, 9)
      return r.report.bundles[0]!.tree!
    }
    // Plain shortest paths: each line climbs to the trunk on its own.
    expect(treeLinesAt(plan({ tree: { merge: 0 } }), -5)).toBe(2)
    // Sharing is cheaper: they merge low and climb together.
    const merged = plan({})
    expect(treeLinesAt(merged, -5)).toBe(1)
    expect(merged.cost).toBeGreaterThan(plan({ tree: { merge: 0.9 } }).cost)
    // A guide pulls the shared climb onto it.
    const guided = plan({ branches: [[{ x: -10, y: -24 }, { x: -10, y: 0 }]] })
    expect(treeLinesAt(guided, -5)).toBe(1)
    const climb = [guided.path, ...guided.branches].find((l) => l.some((a, i) => i > 0 && (a.y + 5) * (l[i - 1]!.y + 5) < 0))!
    expect(climb.some((q) => Math.abs(q.x + 10) < 1e-9)).toBe(true)
  })

  test("auto tree: thorough (the default) is never costlier than the quick single build, and both route", () => {
    const p = tapProblem({ starts: [{ name: "a", at: [-14, -20] }, { name: "b", at: [-6, -20] }, { name: "c", at: [-12, 12] }], endOrder: ["c", "a", "b"] })
    const cost = (tree: BundleConfig["tree"]) => {
      const r = solve(p, taps({ tree, maxUncoupled: "5mm" }))
      expect(r.traces.length).toBe(3)
      return r.report.bundles[0]!.tree!.cost
    }
    expect(cost("auto")).toBeLessThanOrEqual(cost({ thorough: false }) + 1e-9)
  }, 20000)

  test("auto tree: a branch's straights are sized for the lanes it carries, not for the whole bundle", () => {
    // Six lines tap the trunk from above. a and b reach it from below through two offset gaps in two
    // walls, so their shared branch has to dogleg with straights too short for all eight lanes.
    const wall = (gapX: number, y: number) => [-1, 1].map((side) => ({ type: "rect", layers: ["top"], center: { x: gapX + side * 14, y }, width: 25, height: 0.4, connectedTo: [] }))
    const starts = [...[-20, -16, -12, -4, 0, 4].map((x, i) => ({ name: `t${i}`, at: [x, 6] as P })), { name: "a", at: [-14, -20] as P }, { name: "b", at: [-6, -20] as P }]
    const cfg = taps({ tree: "auto", maxUncoupled: "6mm" })[0]!
    const extra = [...wall(-10, -8), ...wall(-6, -4)]
    const plan = planBundle(tapProblem({ starts, extra }), { ...cfg, tree: { pins: "free" } })
    // Corners are sized for the lanes their run carries, not for all 8: a and b's branch may dogleg through
    // the two offset gaps (the tree costs ~179; it cost ~238 when every corner had to take all 8 lanes and
    // one line went round the board). Whatever it does, it is a tree whose order wires and routes.
    expect(plan.cost).toBeLessThan(190)
    checkTree(plan)
    const r = solve(tapProblem({ starts, extra, endOrder: [...plan.order].reverse() }), [cfg])
    expect(r.traces.length).toBe(8)
  }, 30000)

  describe("auto tree: fixed pins", () => {
    // Four pads below the trunk and one above it; the end pads in a given order (top first).
    const five = [
      { name: "a", at: [-18, -20] as P },
      { name: "b", at: [-14, -20] as P },
      { name: "c", at: [-10, -20] as P },
      { name: "d", at: [-6, -20] as P },
      { name: "e", at: [-12, 12] as P },
    ]
    const cfg = taps({ tree: "auto", maxUncoupled: "10mm" })
    const wired = (order: string) => tapProblem({ starts: five, endOrder: order.split("") })
    /** Lanes top to bottom where they cross x = 10. */
    const topDown = (traces: any[]) => [..."abcde"].sort((m, n) => yAt(route(traces, n), 10) - yAt(route(traces, m), 10)).join("")

    slowTest("a scrambled order the tree can deliver is met, with no stub over maxUncoupled", () => {
      for (const order of ["aebdc", "ebdac", "bcdea"]) {
        const r = solve(wired(order), cfg)
        expect(topDown(r.traces)).toBe(order)
        // Stage 1 accepted every tap: the planner's exits and stubs were exact.
        expect(r.traces.length).toBe(5)
      }
    }, 20000)

    const perms = (a: string): string[] => (a.length <= 1 ? [a] : [...a].flatMap((x, i) => perms(a.slice(0, i) + a.slice(i + 1)).map((r) => x + r)))
    // Every 15th permutation: 8 orders, a mix of achievable and not.
    const orders = perms("abcde").filter((_, i) => i % 15 === 0)
    // With swaps off the tree alone must deliver the pins' order (the planner's own fixed-pins search).
    const noSwaps = cfg.map((c) => ({ ...c, swaps: "off" as const }))

    slowTest("the planner's order is stage 1's, and every plan routes or fails with a named mismatch", () => {
      let met = 0
      for (const order of orders) {
        const p = wired(order)
        const code = codeOf(() => solve(p, noSwaps))
        expect(["no error", "LANE_ORDER_MISMATCH"]).toContain(code)
        if (code !== "no error") continue
        met++
        const plan = planBundle(p, noSwaps[0]!)
        // Index 0 is the trunk's right (here the bottom).
        expect([...plan.order].reverse().join("")).toBe(order)
        expect(plan.order).toEqual(plan.slots!)
        checkTree(plan)
      }
      expect(met).toBeGreaterThan(2)
    }, 60_000)

    slowTest("with swaps off, an order no tree can deliver → LANE_ORDER_MISMATCH, with what free pins would give", () => {
      let err: any
      try {
        solve(wired("dbaec"), noSwaps)
      } catch (e) {
        err = e
      }
      expect(err?.code).toBe("LANE_ORDER_MISMATCH")
      expect(err.message).toMatch(/with free pins the tree delivers [a-e](, [a-e]){4}/)
    }, 20000)

    slowTest("with swaps on (the default), every order routes clear; the ones no tree delivers swap lanes", () => {
      let swapped = 0
      for (const order of [...orders, "dbaec"]) {
        const r = solve(wired(order), cfg)
        expect(r.traces.length).toBe(5)
        expect(minGap(r.traces)).toBeGreaterThan(0.15 - 1e-6)
        const swaps = r.report.bundles[0]!.swaps ?? []
        // Swaps only where the tree alone can't deliver the order.
        expect(swaps.length > 0).toBe(codeOf(() => solve(wired(order), noSwaps)) === "LANE_ORDER_MISMATCH")
        if (swaps.length) swapped++
      }
      // dbaec and one of the sampled orders need swaps.
      expect(swapped).toBeGreaterThanOrEqual(2)
    }, 60_000)

    slowTest("planner attempts: an order no tree delivers is planned again as free pins for swaps", () => {
      const attempts = planBundle(wired("dbaec"), cfg[0]!).attempts!
      expect(attempts).toEqual([
        { planner: "guides", maxUncoupled: 10, result: "TREE_NO_ROUTE" },
        // The comb (src/comb.ts) comes before the grid search; with these pins it delivers the wrong order.
        { planner: "comb", result: "LANE_ORDER_MISMATCH" },
        { planner: "search", result: "LANE_ORDER_MISMATCH" },
        { planner: "guides", pins: "free", swaps: "checked", maxUncoupled: 10, result: "TREE_NO_ROUTE" },
        { planner: "comb", pins: "free", swaps: "checked", result: "ok" },
      ])
    }, 20000)

    test("free pins: the planner picks the order, and wiring the pins that way routes", () => {
      const plan = planBundle(wired("abcde"), { ...cfg[0]!, tree: { pins: "free" } })
      expect([...plan.order].sort().join("")).toBe("abcde")
      expect(plan.slots!.join("")).toBe("edcba")
      const r = solve(wired([...plan.order].reverse().join("")), cfg)
      expect(topDown(r.traces)).toBe([...plan.order].reverse().join(""))
      // Free pins plan from five starting orders: about 2 s here, over bun's 5 s default on CI.
    }, 20000)

    test("the plan doesn't depend on how the connections happen to be listed", () => {
      const p = wired("aebdc")
      const shuffled = { ...p, connections: [...p.connections].reverse() }
      const a = planBundle(p, cfg[0]!)
      const b = planBundle(shuffled, cfg[0]!)
      expect(b.path).toEqual(a.path)
      expect(b.cost).toBeCloseTo(a.cost, 9)
    }, 20000)
  })

  test("auto tree errors", () => {
    const p = tapProblem({ starts: [{ name: "a", at: [-14, -20] }] })
    expect(codeOf(() => solve(p, [{ bus: "BUS", path: east, tree: "auto" }]))).toBe("CONFIG_INVALID")
    // vias: "auto" is planned now (M5); approach waypoints and explicit vias are still refused with "auto".
    expect(codeOf(() => solve(p, taps({ tree: "auto", approach: [[{ x: -14, y: -10 }]] })))).toBe("CONFIG_INVALID")
    expect(codeOf(() => solve(p, taps({ tree: "auto", vias: [{ x: -14, y: -10 }] })))).toBe("CONFIG_INVALID")
    expect(codeOf(() => solve(p, taps({ tree: "auto", path: [{ x: -24, y: 0 }, { x: 0, y: 0 }, { x: 10, y: 10 }] })))).toBe("UNSUPPORTED_ANGLE")
    // A pad boxed in by an obstacle: nowhere to exit.
    const boxed = tapProblem({
      starts: [{ name: "a", at: [-14, -20] }],
      extra: [{ type: "rect", layers: ["top"], center: { x: -14, y: -20 }, width: 6, height: 6, connectedTo: [] }],
    })
    // The box covers the pad itself; carve a hole for it so only the exits are blocked.
    boxed.obstacles = boxed.obstacles.filter((o: any) => o.width !== 6).concat(
      [[-14, -16.6], [-14, -23.4], [-10.6, -20], [-17.4, -20]].map(([x, y]) => ({ type: "rect", layers: ["top"], center: { x: x!, y: y! }, width: x === -14 ? 8 : 0.4, height: x === -14 ? 0.4 : 8, connectedTo: [] })) as any,
    )
    expect(codeOf(() => solve(boxed, taps({ tree: "auto", maxUncoupled: "5mm" })))).toBe("TREE_NO_ROUTE")
  })
})

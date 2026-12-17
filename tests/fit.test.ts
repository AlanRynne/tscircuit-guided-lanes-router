import { describe, expect, test } from "bun:test"
import { checkFit, GuidedLanesError, solveGuidedLanes, type BundleConfig, type SimpleRouteJsonInput } from "../src"

/**
 * The pre-route fit check (src/fit.ts). Boards here: an N-line bus from a pad row at x = -30 to one at
 * x = 30 (1.27 mm pitch), guided along y = 0; 0.2 mm traces at the default 0.6 mm pitch; 0.15 mm clearance.
 */
type P = [number, number]
const rect = (at: P, w: number, h: number, name?: string, id?: string) => ({
  type: "rect", layers: ["top"], center: { x: at[0], y: at[1] }, width: w, height: h,
  connectedTo: name ? [name] : [], ...(id ? { circuitJsonMetadata: { pcb_port_id: id } } : {}),
})
const board = (n: number, opts: { extra?: any[]; traces?: any[]; bounds?: [number, number, number, number]; starts?: P[] } = {}): SimpleRouteJsonInput => {
  const obstacles: any[] = [...(opts.extra ?? [])]
  const names = Array.from({ length: n }, (_, i) => `L${i}`)
  const row = (i: number) => ((n - 1) / 2 - i) * 1.27
  const connections = names.map((name, i) => {
    const a: P = opts.starts?.[i] ?? [-30, row(i)]
    const b: P = [30, row(i)]
    obstacles.push(rect(a, 1.5, 0.6, name, `${name}_a`), rect(b, 1.5, 0.6, name, `${name}_b`))
    return { name, pointsToConnect: [{ x: a[0], y: a[1], layer: "top", pcb_port_id: `${name}_a` }, { x: b[0], y: b[1], layer: "top", pcb_port_id: `${name}_b` }] }
  })
  const [minX, maxX, minY, maxY] = opts.bounds ?? [-40, 40, -30, 30]
  return {
    layerCount: 2, minTraceWidth: 0.15, minTraceToPadEdgeClearance: 0.15, obstacles, connections, traces: opts.traces,
    bounds: { minX, maxX, minY, maxY },
    buses: [{ busId: "BUS", name: "BUS", connectionNames: names, traceWidth: 0.2 }],
  } as SimpleRouteJsonInput
}
const straight = [{ x: -25, y: 0 }, { x: 25, y: 0 }]
// `around: false`: these test the check itself, not the router's ways round a misfit (tests/around.test.ts).
const cfg = (extra: Partial<BundleConfig> = {}): BundleConfig => ({ bus: "BUS", path: straight, around: false, ...extra })
/** Two 2 × 2 mm blocks at x = 0 leaving a gap of `g` mm across y = `y0`. */
const gate = (g: number, y0 = 0) => [rect([0, y0 + g / 2 + 1], 2, 2), rect([0, y0 - g / 2 - 1], 2, 2)]
const errorOf = (fn: () => unknown) => {
  try {
    fn()
  } catch (e) {
    if (e instanceof GuidedLanesError) return e
    throw e
  }
  return undefined
}

describe("pre-route fit check", () => {
  test("8 lanes need 4.4 mm of copper: a 4.7 mm gate fits them exactly, a 4.6 mm one doesn't", () => {
    // Lane centres at ±2.1 mm keep 0.1 mm (half a trace) + 0.15 mm clearance from each block: 2.35 mm.
    expect(checkFit(board(8, { extra: gate(4.7) }), cfg()).misfits).toEqual([])
    expect(checkFit(board(8, { extra: gate(4.7) }), cfg()).slack).toBeCloseTo(0, 6)
    const fit = checkFit(board(8, { extra: gate(4.6) }), cfg())
    expect(fit.misfits.length).toBe(1)
    expect(fit.slack!).toBeCloseTo(-0.05, 6)
    const spot = fit.misfits[0]!
    expect(spot.lanes).toBe(8)
    expect(spot.needs).toBeCloseTo(4.4, 6)
    expect(spot.has).toBeCloseTo(4.3, 6)
    expect(spot.shift).toBeUndefined()
  })

  test("a bus that doesn't fit fails before routing, with the room it needs and has, and what would fit", () => {
    const err = errorOf(() => solveGuidedLanes(board(8, { extra: gate(4) }), { bundles: [cfg()] }))!
    expect(err.code).toBe("BUNDLE_DOES_NOT_FIT")
    expect(err.bundle).toBe("BUS")
    expect(err.at).toBe("path (-25.000, 0.000)–(25.000, 0.000)")
    expect(err.fit!.needs).toBeCloseTo(4.4, 6)
    expect(err.fit!.has).toBeCloseTo(3.7, 6)
    // A 3.5 mm span of lane centres: 6 lanes at 0.6 mm, or all 8 at 0.5 mm.
    expect(err.fit!.maxLanes).toBe(6)
    expect(err.fit!.maxPitch!).toBeCloseTo(0.5, 6)
    expect(err.message).toContain("8 lanes need 4.4 mm of copper (0.2 mm traces at 0.6 mm pitch)")
    expect(err.fit!.near).toEqual({ x: 0, y: 0 })
    expect(err.message).toContain("near (0.000, 0.000) run into obstacle (0.000, 3.000) and obstacle (0.000, -3.000); the room there fits 3.7 mm with every clearance kept")
    expect(err.message).toContain("6 lanes fit at this pitch, all 8 fit at a pitch of 0.5 mm, or split the bundle across two layers")
  })

  test("room on one side: the error gives the shift that fits", () => {
    // A 1 mm block just above the guide: lanes up to y = 2.1 need it at 2.35 or higher.
    const err = errorOf(() => solveGuidedLanes(board(8, { extra: [rect([0, 2], 1, 1)] }), { bundles: [cfg()] }))!
    expect(err.code).toBe("BUNDLE_DOES_NOT_FIT")
    // Its bottom edge is at 1.5: lanes keep 0.25 below it, so the top lane goes to 1.25, a shift of 0.85 down (right of travel).
    expect(err.fit!.shift!).toBeCloseTo(-0.85, 6)
    expect(err.message).toContain("they fit 0.85 mm to the right (looking along the guide): move this stretch of the guide 0.85 mm right")
    // Moved by that much, it routes.
    const moved = straight.map((q) => ({ x: q.x, y: q.y - 0.85 }))
    expect(checkFit(board(8, { extra: [rect([0, 2], 1, 1)] }), cfg({ path: moved })).misfits).toEqual([])
  })

  test("the board edge, kept minBoardEdgeClearance clear, bounds the room", () => {
    // Top edge at y = 2.5; edge clearance 0.2 (the DRC default) + 0.1 half a trace: lane centres to 2.2.
    const b = board(8, { bounds: [-40, 40, -30, 2.5] })
    expect(checkFit(b, cfg()).slack!).toBeCloseTo(0.1, 6)
    const tight = board(8, { bounds: [-40, 40, -30, 2.3] })
    const fit = checkFit(tight, cfg())
    expect(fit.misfits[0]!.blockers).toEqual(["the board edge"])
    expect(fit.misfits[0]!.shift!).toBeCloseTo(-0.1, 6)
  })

  test("an earlier phase's trace counts, with pcbSpacingToOtherSignals when declared", () => {
    const trace = { type: "pcb_trace", pcb_trace_id: "t", connection_name: "OTHER", route: [{ route_type: "wire", x: -10, y: 2.7, width: 0.2, layer: "top" }, { route_type: "wire", x: 10, y: 2.7, width: 0.2, layer: "top" }] }
    // Edge to edge: 2.7 − 2.1 − 0.2 = 0.4 mm, over the 0.15 mm clearance.
    expect(checkFit(board(8, { traces: [trace] }), cfg()).slack!).toBeCloseTo(0.25, 6)
    // Centre to centre it is 0.6 mm, under a declared 1 mm spacing to other signals.
    const fit = checkFit(board(8, { traces: [trace] }), cfg({ declared: { pcbSpacingToOtherSignals: "1mm" } }))
    expect(fit.misfits[0]!.blockers).toEqual(["a trace of OTHER"])
    expect(fit.misfits[0]!.shift!).toBeCloseTo(-0.4, 6)
  })

  test("own pads, other layers and copper pours aren't in the way", () => {
    const bottom = { ...rect([0, 0], 3, 3), layers: ["bottom"] }
    const pour = { ...rect([0, 0], 10, 10), isCopperPour: true }
    const ownPad = rect([0, 0], 1, 1, "L3")
    expect(checkFit(board(8, { extra: [bottom, pour, ownPad] }), cfg()).misfits).toEqual([])
  })

  test("a non-plated hole on any layer keeps the hole clearance", () => {
    const hole = { ...rect([0, 0], 2, 2), shape: "circle", layers: ["bottom"], isNonPlatedHole: true }
    const fit = checkFit(board(4, { extra: [hole] }), cfg())
    expect(fit.misfits[0]!.blockers).toEqual(["the hole at (0.000, 0.000)"])
    // Lanes at ±0.9; the hole's edge at 1 plus its 0.2 mm clearance plus half a trace: 1.3 above, so 2.2 up.
    expect(Math.abs(fit.misfits[0]!.shift!)).toBeCloseTo(2.2, 6)
  })

  test("taps: a lane counts only once it has joined, so a narrow stretch before the taps fits", () => {
    // Four lines tap the guide from pads below it at x = -20, -15, -10, -5; the end row is at x = 30.
    const starts: P[] = [[-20, -3], [-15, -3], [-10, -3], [-5, -3]]
    const tapCfg = (path = [{ x: -28, y: 0 }, { x: 25, y: 0 }]) => cfg({ entry: "taps", path, maxUncoupled: "10mm" })
    // A gate at x = -24 leaving room for no lane at all, before any tap: fine.
    const early = [rect([-24, 1.25], 2, 2), rect([-24, -1.25], 2, 2)]
    expect(checkFit(board(4, { starts, extra: early }), tapCfg()).misfits).toEqual([])
    // The same gate at x = 10, after every tap: four lanes don't fit.
    const late = [rect([10, 1.25], 2, 2), rect([10, -1.25], 2, 2)]
    const fit = checkFit(board(4, { starts, extra: late }), tapCfg())
    expect(fit.misfits.length).toBe(1)
    expect(fit.misfits[0]!.lanes).toBe(4)
  })

  test("bundles whose guide isn't drawn are skipped, and the report says why", () => {
    expect(checkFit(board(4), { bus: "BUS" }).skipped).toContain("no guide drawn")
    expect(checkFit(board(4), cfg({ entry: "taps", tree: "auto" })).skipped).toContain("the planner draws the tree")
    const { report } = solveGuidedLanes(board(4), { bundles: [{ bus: "BUS" }] })
    expect(report.bundles[0]!.fit!.skipped).toContain("no guide drawn")
  })

  test("the report carries the least room to spare and where", () => {
    const { report } = solveGuidedLanes(board(8, { extra: gate(5) }), { bundles: [cfg()] })
    expect(report.bundles[0]!.fit!.slack!).toBeCloseTo(0.15, 6)
    expect(report.bundles[0]!.fit!.at).toBe("path (-25.000, 0.000)–(25.000, 0.000)")
  })

  test("checkFit: false leaves the bundle to stage 1", () => {
    const err = errorOf(() => solveGuidedLanes(board(8, { extra: gate(4) }), { bundles: [cfg()], checkFit: false }))!
    expect(err.code).toBe("OBSTACLE_COLLISION")
  })

  test("every bundle is checked before any is routed", () => {
    const b = board(8, { extra: gate(4) })
    // The first bundle is fine; the second doesn't fit. Nothing is routed.
    const two = { ...b, buses: [{ busId: "A", connectionNames: ["L0", "L1", "L2", "L3"], traceWidth: 0.2 }, { busId: "B", connectionNames: ["L4", "L5", "L6", "L7"], traceWidth: 0.2 }] } as SimpleRouteJsonInput
    const err = errorOf(() => solveGuidedLanes(two, { bundles: [{ bus: "A", path: [{ x: -25, y: 8 }, { x: 25, y: 8 }] }, { bus: "B", path: [{ x: -25, y: -4 }, { x: 25, y: -4 }], around: false }] }))!
    expect(err.code).toBe("BUNDLE_DOES_NOT_FIT")
    expect(err.bundle).toBe("B")
  })
})

describe("the fit check is never stricter than stage 1", () => {
  // Random blocks beside straight and bent guides: whenever the check refuses a bundle, stage 1 refuses it too.
  const rng = (seed: number) => () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32)
  const paths = [
    straight,
    [{ x: -25, y: 0 }, { x: -5, y: 0 }, { x: 5, y: 10 }, { x: 25, y: 10 }],
    [{ x: -25, y: 0 }, { x: 0, y: 0 }, { x: 0, y: -8 }, { x: 25, y: -8 }],
  ]
  for (const [pi, path] of paths.entries())
    test(`guide ${pi}: 150 random boards`, () => {
      const rand = rng(17 + pi)
      let refused = 0
      for (let k = 0; k < 150; k++) {
        const n = 2 + Math.floor(rand() * 6)
        const extra = Array.from({ length: 1 + Math.floor(rand() * 3) }, () => rect([-20 + rand() * 40, -12 + rand() * 24], 0.4 + rand() * 2.5, 0.4 + rand() * 2.5))
        const b = board(n, { extra })
        const c = cfg({ path, maxUncoupled: "30mm" })
        if (!checkFit(b, c).misfits.length) continue
        refused++
        expect(errorOf(() => solveGuidedLanes(b, { bundles: [c], checkFit: false }))).toBeDefined()
      }
      expect(refused).toBeGreaterThan(10)
    })
})

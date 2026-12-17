import { describe, expect, test } from "bun:test"
import { boardRules, GuidedBus, GuidedPair, guidedLanes, solveGuidedLanes, type BundleConfig, type SimpleRouteJsonInput } from "../src"
import { applyDeclarations } from "../src/declared"
import { DECLARATIONS, Declarations } from "../src/wrapper"
import { drcThresholds } from "./helpers/drc-probe"

/** Four lanes between pad rows at x = ±30, on hand-built routing data. Each test adds the rules it is about. */
function srj(extra: Partial<SimpleRouteJsonInput> = {}, busExtra: object = {}): SimpleRouteJsonInput {
  const obstacles: SimpleRouteJsonInput["obstacles"] = []
  const connections = [0, 1, 2, 3].map((k) => {
    const y = (k - 1.5) * 1.27
    const pts = [-30, 30].map((x, i) => {
      const id = `p${k}_${i}`
      obstacles.push({ type: "rect", layers: ["top"], center: { x, y }, width: 1.5, height: 0.6, connectedTo: [`c${k}`], circuitJsonMetadata: { pcb_port_id: id } })
      return { x, y, layer: "top", pcb_port_id: id }
    })
    return { name: `c${k}`, nominalTraceWidth: 0.15, width: 0.15, pointsToConnect: pts }
  })
  return {
    layerCount: 2,
    minTraceWidth: 0.15,
    obstacles,
    connections,
    bounds: { minX: -40, maxX: 40, minY: -20, maxY: 20 },
    buses: [{ busId: "BUS", name: "BUS", connectionNames: connections.map((c) => c.name), ...busExtra }],
    ...extra,
  }
}
const path = [{ x: -25, y: 0 }, { x: 25, y: 0 }]
const bus = (extra: Partial<BundleConfig> = {}): BundleConfig[] => [{ bus: "BUS", path, ...extra }]
const codeOf = (fn: () => unknown) => {
  try {
    fn()
  } catch (e) {
    return (e as { code?: string }).code ?? (e as Error).message
  }
  return "no error"
}
const solve = (p: SimpleRouteJsonInput, bundles: BundleConfig[], d?: Declarations) => solveGuidedLanes(p, { bundles }, d)

describe("board rules", () => {
  test("unset rules fall back to the DRC's own defaults, measured on a bare board", () => {
    const ours = boardRules(srj())
    const drc = drcThresholds({ type: "pcb_board", pcb_board_id: "b" })
    for (const k of Object.keys(drc) as (keyof typeof drc)[]) {
      expect({ k, ok: drc[k] <= ours[k] + 1e-6 && drc[k] > ours[k] - 0.01 }).toEqual({ k, ok: true })
    }
  })

  test("the outline is the routing bounds when tscircuit sends none, else tscircuit's", () => {
    expect(boardRules(srj()).outline).toEqual([{ x: -40, y: -20 }, { x: 40, y: -20 }, { x: 40, y: 20 }, { x: -40, y: 20 }])
    const tri = [{ x: -40, y: -20 }, { x: 40, y: -20 }, { x: 0, y: 20 }]
    expect(boardRules(srj({ outline: tri })).outline).toEqual(tri)
  })

  test("the bundle routes at the board's clearance; vias are the board's smallest", () => {
    const r = solve(srj({ minTraceToPadEdgeClearance: 0.12, minViaPadDiameter: 0.4, minViaHoleDiameter: 0.22, minBoardEdgeClearance: 0.3 }), bus())
    expect(r.report.bundles[0]!.rules).toEqual({ clearance: 0.12, boardEdge: 0.3, viaDiameter: 0.4, viaHoleDiameter: 0.22 })
  })

  test("copper inside the board's edge clearance, or outside a shaped outline, is refused", () => {
    // The top pad's stub runs along y = 1.905: 0.92 mm (edge to edge) under a board edge at y = 2.9.
    const near = srj({ bounds: { minX: -40, maxX: 40, minY: -20, maxY: 2.9 }, minBoardEdgeClearance: 1.5 })
    expect(codeOf(() => solve(near, bus()))).toBe("OBSTACLE_COLLISION")
    expect(codeOf(() => solve({ ...near, minBoardEdgeClearance: 0.5 }, bus()))).toBe("no error")
    // A notch cut out of the outline across the bundle's path.
    const notch = [{ x: -40, y: -20 }, { x: 40, y: -20 }, { x: 40, y: 20 }, { x: 1, y: 20 }, { x: 1, y: -1 }, { x: -1, y: -1 }, { x: -1, y: 20 }, { x: -40, y: 20 }]
    expect(codeOf(() => solve(srj({ outline: notch }), bus()))).toBe("BUNDLE_DOES_NOT_FIT")
    expect(codeOf(() => solveGuidedLanes(srj({ outline: notch }), { bundles: bus(), checkFit: false }))).toBe("OBSTACLE_COLLISION")
  })
})

describe("zero drift: config that disagrees with tscircuit is refused", () => {
  const cases: [string, SimpleRouteJsonInput, BundleConfig[]][] = [
    ["clearance vs the board's minTraceToPadEdgeClearance", srj({ minTraceToPadEdgeClearance: 0.1 }), bus({ clearance: "0.2mm" })],
    ["pcbTraceWidth vs the <bus> pcbTraceWidth", srj({}, { traceWidth: 0.2 }), bus({ pcbTraceWidth: "0.25mm" })],
    ["pcbTraceWidth vs the traces' own width", srj(), bus({ pcbTraceWidth: "0.25mm" })],
    ["maxLengthSkew vs the <bus> maxLengthSkew", srj({}, { maxLengthSkew: 1 }), bus({ maxLengthSkew: "2mm" })],
    ["layer outside the <bus> pcbAllowedLayers", srj({}, { allowedLayers: ["bottom"] }), bus({ layer: "top" })],
    ["viaDiameter under the board's minViaPadDiameter", srj({ minViaPadDiameter: 0.4 }), bus({ viaDiameter: "0.35mm" })],
    ["viaHoleDiameter under the board's minViaHoleDiameter", srj({ minViaHoleDiameter: 0.25 }), bus({ viaHoleDiameter: "0.2mm" })],
  ]
  for (const [what, p, b] of cases) test(what, () => expect(codeOf(() => solve(p, b))).toBe("CONFIG_CONFLICT"))

  test("the same value in both places is fine", () => {
    expect(codeOf(() => solve(srj({ minTraceToPadEdgeClearance: 0.1 }), bus({ clearance: "0.1mm" })))).toBe("no error")
    expect(codeOf(() => solve(srj({}, { traceWidth: 0.2 }), bus({ pcbTraceWidth: 0.2 })))).toBe("no error")
  })

  test("pairs: gap, skew and uncoupled length", () => {
    const p = srj({ buses: [], differentialPairs: [{ connectionNames: ["c1", "c2"], lengthTolerance: 0.1, traceGap: 0.15, maxUncoupledLength: 4 }], connections: srj().connections.slice(1, 3) })
    const pair = (extra: Partial<BundleConfig>) => [{ pair: 0, path, ...extra }]
    expect(codeOf(() => solve(p, pair({ pcbTraceGap: "0.2mm" })))).toBe("CONFIG_CONFLICT")
    expect(codeOf(() => solve(p, pair({ maxLengthSkew: "0.635mm" })))).toBe("CONFIG_CONFLICT")
    expect(codeOf(() => solve(p, pair({ maxUncoupledLength: "6mm" })))).toBe("CONFIG_CONFLICT")
    expect(codeOf(() => solve(p, pair({ pcbTraceGap: "0.15mm", maxLengthSkew: 0.1 })))).not.toBe("CONFIG_CONFLICT")
  })

  test("the message names both values and where tscircuit's comes from", () => {
    expect(() => solve(srj({ minTraceToPadEdgeClearance: 0.1 }), bus({ clearance: "0.2mm" }))).toThrow(
      /clearance is 0.2 mm in the bundle config but 0.1 mm in tscircuit \(the board's minTraceToPadEdgeClearance\)/,
    )
  })
})

describe("<GuidedBus> and <GuidedPair>", () => {
  test("render tscircuit's own <bus> and <differentialpair> with every prop as given", () => {
    const phase = guidedLanes({ bundles: [] })
    const busEl = GuidedBus({ phase, name: "DATA", connections: ["A", "B"], pcbTraceSpacing: "0.5mm", pcbTraceWidth: "0.2mm", routingPhaseIndex: 1 }) as any
    expect(busEl.type).toBe("bus")
    expect(busEl.props).toEqual({ name: "DATA", connections: ["A", "B"], pcbTraceSpacing: "0.5mm", pcbTraceWidth: "0.2mm", routingPhaseIndex: 1 })
    const pairEl = GuidedPair({ phase, name: "USB", positiveConnection: "DP", negativeConnection: "DM", targetDifferentialImpedance: "90ohm" }) as any
    expect(pairEl.type).toBe("differentialpair")
    expect(pairEl.props.targetDifferentialImpedance).toBe("90ohm")
    expect(phase[DECLARATIONS].buses.get("DATA")).toEqual({ kind: "bus", name: "DATA", pcbTraceSpacing: "0.5mm" })
    expect(phase[DECLARATIONS].pairs.get("USB")).toEqual({ kind: "pair", name: "USB", positiveConnection: "DP", negativeConnection: "DM", targetDifferentialImpedance: "90ohm" })
  })

  test("need the phase, and refuse one name declared twice with different values", () => {
    expect(() => GuidedBus({ name: "X", connections: [] } as any)).toThrow(/needs phase/)
    const phase = guidedLanes({ bundles: [] })
    GuidedBus({ phase, name: "X", connections: [], pcbTraceSpacing: "0.5mm" })
    GuidedBus({ phase, name: "X", connections: [], pcbTraceSpacing: "0.5mm" })
    expect(() => GuidedBus({ phase, name: "X", connections: [], pcbTraceSpacing: "0.6mm" })).toThrow(/declare different values/)
  })

  test("the declared pitch is the bus pitch; a config pitch that differs is refused", () => {
    const d = new Declarations()
    d.declare({ kind: "bus", name: "BUS", pcbTraceSpacing: "3.5w" })
    const p = srj({}, { traceWidth: 0.2 })
    expect(solve(p, bus(), d).report.bundles[0]!.pitch).toBeCloseTo(0.7, 9)
    expect(codeOf(() => solve(p, bus({ pcbTraceSpacing: "0.7mm" }), d))).toBe("no error")
    expect(codeOf(() => solve(p, bus({ pcbTraceSpacing: "0.8mm" }), d))).toBe("CONFIG_CONFLICT")
  })

  test("pcbSpacingToOtherSignals holds other traces off by centre-to-centre spacing", () => {
    // An earlier phase's trace 0.75 mm (centre to centre) above the top lane: clear by the board's 0.1 mm, not by a 1 mm spacing.
    const p = srj({}, { traceWidth: 0.2 })
    p.traces = [{ type: "pcb_trace", pcb_trace_id: "t", connection_name: "other", route: [
      { route_type: "wire", x: -10, y: 0.9 + 0.75, width: 0.2, layer: "top" },
      { route_type: "wire", x: 10, y: 0.9 + 0.75, width: 0.2, layer: "top" },
    ] }]
    expect(codeOf(() => solve(p, bus({ pcbTraceSpacing: "0.6mm" })))).toBe("no error")
    const d = new Declarations()
    d.declare({ kind: "bus", name: "BUS", pcbTraceSpacing: "0.6mm", pcbSpacingToOtherSignals: "1mm" })
    // The fit check sees it before routing (0.25 mm short); stage 1 refuses it too.
    expect(() => solve(p, bus({ around: false }), d)).toThrow(/BUNDLE_DOES_NOT_FIT .*run into a trace of other; they fit 0.25 mm to the right/)
    expect(() => solveGuidedLanes(p, { bundles: bus({ around: false }), checkFit: false }, d)).toThrow(/pcbSpacingToOtherSignals needs 1 mm/)
    const d5 = new Declarations()
    d5.declare({ kind: "bus", name: "BUS", pcbTraceSpacing: "0.6mm", pcbSpacingToOtherSignals: "3w" })
    expect(solve(p, bus(), d5).report.bundles[0]!.rules.spacingToOtherSignals).toBeCloseTo(0.6, 9)
  })

  test("a named pair is found among several through the circuit", () => {
    const conns = srj().connections.map((c, k) => ({ ...c, source_trace_id: `source_trace_${k}` }))
    const p = srj({ buses: [], connections: conns, differentialPairs: [
      { connectionNames: ["c0", "c1"], lengthTolerance: 0.1, traceGap: 0.15 },
      { connectionNames: ["c2", "c3"], lengthTolerance: 0.1, traceGap: 0.15 },
    ] })
    const circuit = { getCircuitJson: () => [
      { type: "source_bus", name: "ETH", differential_pair: { positive_source_trace_id: "source_trace_0" } },
      { type: "source_bus", name: "USB", differential_pair: { positive_source_trace_id: "source_trace_2" } },
    ] }
    const [usb] = applyDeclarations(p, { bundles: [{ pair: "USB", path }], circuit })
    expect(usb!.pairIndex).toBe(1)
    expect(codeOf(() => applyDeclarations(p, { bundles: [{ pair: "USB", path }] }))).toBe("no error")
    expect(applyDeclarations(p, { bundles: [{ pair: "USB", path }] })[0]!.pairIndex).toBeUndefined()
  })
})

describe("length bounds and length matching, as tscircuit's DRC checks them", () => {
  // Each lane runs about 60 mm pad to pad.
  test("a lane outside the bus's minLength/maxLength → LENGTH_OUT_OF_BOUNDS", () => {
    const len = solve(srj(), bus()).report.bundles[0]!.lanes.map((l) => l.length)
    expect(codeOf(() => solve(srj({}, { maxLength: Math.max(...len) + 0.01 }), bus()))).toBe("no error")
    expect(codeOf(() => solve(srj({}, { maxLength: Math.max(...len) - 0.01 }), bus()))).toBe("LENGTH_OUT_OF_BOUNDS")
    expect(codeOf(() => solve(srj({}, { minLength: Math.min(...len) + 0.01 }), bus({ tune: false })))).toBe("LENGTH_OUT_OF_BOUNDS")
    // With tuning on, the inner lanes' stubs (pad pitch 1.27 mm, the outer lanes' jogs beside them) have no
    // room for a meander: the error says so.
    expect(() => solve(srj({}, { minLength: Math.min(...len) + 0.01 }), bus())).toThrow(/stub tuning couldn't fix lane c\d: no meander/)
  })

  test("a pair's bounds come from <GuidedPair> (target ± tolerance)", () => {
    const p = srj({ buses: [], differentialPairs: [{ connectionNames: ["c1", "c2"], lengthTolerance: 0.1, traceGap: 0.15 }], connections: srj().connections.slice(1, 3) })
    const pair = [{ pair: "USB", path }]
    const len = solve(p, pair).report.bundles[0]!.lanes[0]!.length
    const d = (extra: object) => {
      const x = new Declarations()
      x.declare({ kind: "pair", name: "USB", ...extra })
      return x
    }
    // Too short: stub tuning lengthens both lanes into the window; with tuning off it's an error.
    expect(codeOf(() => solve(p, [{ ...pair[0]!, tune: false }], d({ targetLength: len + 5, lengthTolerance: 1 })))).toBe("LENGTH_OUT_OF_BOUNDS")
    const tuned = solve(p, pair, d({ targetLength: len + 5, lengthTolerance: 1 })).report.bundles[0]!
    for (const l of tuned.lanes) expect(Math.abs(l.length - (len + 5))).toBeLessThan(1)
    expect(tuned.skew).toBeLessThanOrEqual(0.1 + 1e-8)
    expect(tuned.tuning!.lanes.length).toBe(2)
    // Too long can't be tuned: tuning only adds length.
    expect(codeOf(() => solve(p, pair, d({ targetLength: len - 5, lengthTolerance: 1 })))).toBe("LENGTH_OUT_OF_BOUNDS")
    expect(codeOf(() => solve(p, pair, d({ targetLength: len, lengthTolerance: 1 })))).toBe("no error")
    expect(codeOf(() => solve(p, pair, d({ targetLength: len })))).toBe("CONFIG_CONFLICT")
  })

  test("lengthMatchTo: the skew limit covers the matched connections routed earlier; one not yet routed is noted", () => {
    const early = (len: number) => [{ type: "pcb_trace" as const, pcb_trace_id: "e", connection_name: "ext", route: [
      { route_type: "wire" as const, x: -30, y: 15, width: 0.15, layer: "top" },
      { route_type: "wire" as const, x: -30 + len, y: 15, width: 0.15, layer: "top" },
    ] }]
    const len = solve(srj(), bus()).report.bundles[0]!.lanes.map((l) => l.length)
    const match = { maxLengthSkew: 1, lengthMatchToConnectionNames: ["ext"] }
    expect(codeOf(() => solve(srj({ traces: early(Math.max(...len)) }, match), bus()))).toBe("no error")
    expect(codeOf(() => solve(srj({ traces: early(Math.max(...len) + 2) }, match), bus()))).toBe("SKEW_EXCEEDED")
    expect(solve(srj({}, match), bus()).report.bundles[0]!.warnings.join()).toContain("lengthMatchTo not checked: ext")
  })
})


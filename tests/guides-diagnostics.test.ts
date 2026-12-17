import { describe, expect, test } from "bun:test"
import { GuidedLanesError, planBundle, type BundleConfig, type SimpleRouteJsonInput } from "../src"

/** Pads on a 1.5 x 0.6 mm footprint; the trunk runs east along y = 0, a branch climbs to it at x = -10. */
type P = [number, number]
const pad = (name: string | undefined, at: P, id?: string) => ({
  type: "rect", layers: ["top"], center: { x: at[0], y: at[1] }, width: 1.5, height: 0.6,
  connectedTo: name ? [name] : [], ...(id ? { circuitJsonMetadata: { pcb_port_id: id } } : {}),
})
const board = (starts: { name: string; at: P }[], extra: P[] = []): SimpleRouteJsonInput => {
  const obstacles: any[] = extra.map((at) => pad(undefined, at))
  const connections = starts.map((s, i) => {
    const end: P = [30, ((starts.length - 1) / 2 - i) * 1.27]
    obstacles.push(pad(s.name, s.at, `${s.name}_a`), pad(s.name, end, `${s.name}_b`))
    return { name: s.name, pointsToConnect: [{ x: s.at[0], y: s.at[1], layer: "top", pcb_port_id: `${s.name}_a` }, { x: end[0], y: end[1], layer: "top", pcb_port_id: `${s.name}_b` }] }
  })
  const buses = [{ busId: "BUS", name: "BUS", connectionNames: starts.map((s) => s.name), traceWidth: 0.2 }]
  return { layerCount: 2, minTraceWidth: 0.15, minTraceToPadEdgeClearance: 0.15, obstacles, connections, bounds: { minX: -40, maxX: 40, minY: -30, maxY: 30 }, buses } as SimpleRouteJsonInput
}
const cfg = (extra: Partial<BundleConfig> = {}): BundleConfig => ({
  bus: "BUS", path: [{ x: -24, y: 0 }, { x: 25, y: 0 }], branches: [[{ x: -10, y: -20 }, { x: -10, y: 0 }]], entry: "taps", maxUncoupled: "10mm",
  ...extra, tree: { planner: "guides", pins: "free" } as any,
})
const errorOf = (srj: SimpleRouteJsonInput, c: BundleConfig) => {
  try {
    planBundle(srj, c)
  } catch (e) {
    return e as GuidedLanesError
  }
  throw new Error("expected a failure")
}
const Y = { name: "y", at: [5, -5] as P }

describe("guides planner: diagnostics", () => {
  const far = board([{ name: "far", at: [-35, -25] }, Y])

  test("a far pad: nearest guide, distance, and a verified maxUncoupled", () => {
    const err = errorOf(far, cfg())
    expect(err.code).toBe("TREE_NO_ROUTE")
    expect(err.hint?.pad).toBe("far")
    expect(err.hint?.nearestGuide?.at).toEqual({ x: -10, y: -20 })
    expect(err.hint?.nearestGuide?.distance).toBeCloseTo(25.5, 2)
    expect(err.hint?.suggestMaxUncoupled).toBe("30mm")
    expect(err.message).toContain("pad far's nearest guide is 25.50 mm away at (-10, -20); raising maxUncoupled to 30mm would route it")
  })

  test("applying the suggestion routes", () => {
    const err = errorOf(far, cfg())
    expect(() => planBundle(far, cfg({ maxUncoupled: err.hint!.suggestMaxUncoupled! }))).not.toThrow()
  })

  test("a boxed-in pad: the nearest guide and an exit, but no maxUncoupled suggestion", () => {
    // slide: false: by default the trunk slides so the pad joins end-on (tests/slide.test.ts).
    const err = errorOf(board([{ name: "c", at: [5, -0.8] }]), cfg({ branches: [], slide: false }))
    expect(err.hint?.suggestMaxUncoupled).toBeUndefined()
    expect(err.hint?.nearestGuide?.distance).toBeCloseTo(0.8, 2)
    expect(err.hint?.exit).toBeDefined()
    expect(err.message).toContain("a guide through (")
  })

  test("the suggestion is the smallest on the 0.5 mm grid: half a mm less still fails", () => {
    expect(errorOf(far, cfg({ maxUncoupled: "29.5mm" })).code).toBe("TREE_NO_ROUTE")
  })
})

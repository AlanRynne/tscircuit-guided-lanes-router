import { describe, expect, test } from "bun:test"
import { GuidedLanesError, planBundle, solveGuidedLanes, type BundleConfig, type SimpleRouteJsonInput } from "../src"
import { slideTrunk } from "../src/slide"

/**
 * Sliding a tap tree's trunk off pads that sit inside its band (src/slide.ts), and the end-on join of a pad
 * whose lane runs through it.
 *
 * KEYS: Alan's dragged board from the tree playground (17 Dec 2026): three columns of keys (1.5 x 0.6 mm pads),
 * the middle key of each column about a millimetre above the trunk drawn along y = 0, a header at x = 30. With
 * every lane centred on the drawn trunk, those keys sit inside the band; before the slide the guides planner
 * and the comb were refused and the grid search went round them (317 mm).
 */
type P = [number, number]
const keyCols: { x: number; ys: number[] }[] = [
  { x: -12.7, ys: [6.1, 1.05, -3.8] },
  { x: -3.8, ys: [5.6, 0.7, -4.4] },
  { x: 5.5, ys: [1.05, -3.8] },
]
const keys = (cols = keyCols, extra: { at: P; net: string }[] = [], order?: string[]): SimpleRouteJsonInput => {
  const obstacles: any[] = []
  const connections: any[] = []
  const names: string[] = []
  const n = cols.reduce((k, c) => k + c.ys.length, 0)
  let i = 0
  for (const c of cols)
    for (const y of c.ys) {
      const name = `L${i}`
      const slot = order ? order.indexOf(name) : i
      const hy = ((n - 1) / 2 - slot) * 1.27
      obstacles.push({ type: "rect", layers: ["top"], center: { x: c.x, y }, width: 1.5, height: 0.6, connectedTo: [name], circuitJsonMetadata: { pcb_port_id: `pa${i}` } })
      obstacles.push({ type: "rect", layers: ["top"], center: { x: 30, y: hy }, width: 1.5, height: 0.6, connectedTo: [name], circuitJsonMetadata: { pcb_port_id: `pb${i}` } })
      connections.push({ name, pointsToConnect: [{ x: c.x, y, layer: "top", pcb_port_id: `pa${i}` }, { x: 30, y: hy, layer: "top", pcb_port_id: `pb${i}` }] })
      names.push(name)
      i++
    }
  for (const [j, e] of extra.entries())
    obstacles.push({ type: "rect", layers: ["top"], center: { x: e.at[0], y: e.at[1] }, width: 1.5, height: 0.6, connectedTo: [e.net], circuitJsonMetadata: { pcb_port_id: `px${j}` } })
  return {
    bounds: { minX: -30, maxX: 40, minY: -15, maxY: 15 },
    obstacles,
    connections,
    buses: [{ busId: "BUS", name: "BUS", connectionNames: names, traceWidth: 0.2 }],
    layerCount: 2,
    minTraceWidth: 0.15,
    minTraceToPadEdgeClearance: 0.1,
    minPadEdgeToPadEdgeClearance: 0.1,
  } as SimpleRouteJsonInput
}
const trunk = [{ x: -16.7, y: 0 }, { x: 22, y: 0 }]
const cfg = (extra: Partial<BundleConfig> = {}): BundleConfig => ({ bus: "BUS", entry: "taps", maxUncoupled: "10mm", path: trunk, tree: {}, ...extra })
const wire = (traces: { route: { x: number; y: number }[] }[]) =>
  traces.reduce((L, t) => L + t.route.slice(1).reduce((a, p, i) => a + Math.hypot(p.x - t.route[i]!.x, p.y - t.route[i]!.y), 0), 0)
/** Plan with the pins free, wire the header in the plan's order, route. */
const route = (c: BundleConfig, cols = keyCols, extra: { at: P; net: string }[] = []) => {
  const plan = planBundle(keys(cols, extra), { ...c, tree: { ...(typeof c.tree === "object" ? c.tree : {}), pins: "free" } })
  return solveGuidedLanes(keys(cols, extra, [...plan.order].reverse()), { bundles: [c] })
}

describe("slide: a tap tree's trunk moves off pads inside its band", () => {
  test("KEYS: the drawn trunk routes, slid 1.05 mm down, with no grid search", () => {
    const r = route(cfg())
    const b = r.report.bundles[0]!
    expect(b.tree?.attempts?.map((a) => `${a.planner}:${a.result}`)).toEqual(["guides:ok"])
    expect(b.slid?.by).toBeCloseTo(-1.05, 6)
    // The trunk keeps its drawn line's direction, moves down, and comes back onto it by one 45° jog before its end.
    const path = b.slid!.path
    expect(path[0]!.x).toBeCloseTo(-16.7, 9)
    expect(path[0]!.y).toBeCloseTo(-1.05, 9)
    expect(path[path.length - 1]).toMatchObject({ x: 22, y: 0 })
    expect(path.length).toBe(4)
    expect(Math.abs(path[2]!.x - path[1]!.x)).toBeCloseTo(1.05, 6)
    // Shorter than the search tree it replaced (317 mm).
    expect(wire(r.traces)).toBeLessThan(310)
  })

  test("KEYS: the key level with its lane joins end-on: its trace leaves the pad straight along the trunk", () => {
    const r = route(cfg())
    const t = r.traces.find((x) => x.route.some((p) => Math.abs(p.x - 5.5) < 1e-6 && Math.abs(p.y - 1.05) < 1e-6))!
    const [a, b] = [t.route[0]!, t.route[1]!]
    // From the pad's centre, along y = 1.05, to the right.
    expect(Math.abs(a.y - 1.05) + Math.abs(b.y - 1.05)).toBeLessThan(1e-6)
    expect(b.x).toBeGreaterThan(a.x)
  })

  test("slide: false keeps today's refusal", () => {
    expect(() => planBundle(keys(), { ...cfg({ slide: false }), tree: { planner: "guides", pins: "free" } })).toThrow(GuidedLanesError)
  })

  test("a foreign pad just above the trunk: the band passes below it", () => {
    const cols = [{ x: -12.7, ys: [6.1, -3.8] }, { x: -3.8, ys: [5.6, -4.4] }]
    const r = route(cfg({ tree: { planner: "guides" } }), cols, [{ at: [0, 0.9], net: "OTHER" }])
    const by = r.report.bundles[0]!.slid?.by
    expect(by).toBeLessThan(0)
  })

  test("a bundle that routes on its drawn trunk is never moved", () => {
    const cols = [{ x: -12.7, ys: [6.1, -3.8] }, { x: -3.8, ys: [5.6, -4.4] }, { x: 5.5, ys: [3.5, -3.8] }]
    const r = route(cfg(), cols)
    expect(r.report.bundles[0]!.slid).toBeUndefined()
  })
})

describe("slideTrunk (unit)", () => {
  const pads: Record<string, { center: { x: number; y: number }; width: number; height: number }> = {
    up: { center: { x: 0, y: 1 }, width: 1.5, height: 0.6 },
  }
  const refusal = (lane: number) =>
    Object.assign(new GuidedLanesError("OBSTACLE_COLLISION", "BUS", "test", "lane"), {
      refusal: { kind: "near-pad" as const, pad: "up", lane: [{ x: -20, y: lane }, { x: 20, y: lane }] as [{ x: number; y: number }, { x: number; y: number }] },
    })
  const base = { path: [{ x: -20, y: 0 }, { x: 20, y: 0 }], width: 0.2, clearance: 0.1, lmin: 0.3, pad: (p: string) => pads[p] }

  test("smallest move first: below the pad, then above it", () => {
    const m = slideTrunk(refusal(0.6), base)
    // Below: the lane's top edge + clearance under the pad's bottom (0.7): 0.7 - 0.2 - 0.01 - 0.6 = -0.11 mm,
    // taken to the smallest jog back (3 minimum segments of diagonal) instead.
    expect(m[0]!.by).toBeCloseTo(-(3 * 0.3) / Math.SQRT2, 6)
    expect(m.some((x) => Math.abs(x.by + 0.11) < 1e-6)).toBe(true)
    expect(m.some((x) => x.by > 0)).toBe(true)
  })

  test("branch ends on the moved trunk follow it", () => {
    const m = slideTrunk(refusal(0.6), { ...base, branches: [[{ x: -5, y: -6 }, { x: -5, y: 0 }]] })[0]!
    const end = m.branches![0]![1]!
    expect(end.x).toBeCloseTo(-5, 9)
    expect(end.y).toBeCloseTo(m.by, 9)
  })

  test("not a pad refusal: nothing to slide", () => {
    expect(slideTrunk(new GuidedLanesError("SEGMENT_TOO_SHORT", "BUS", "x"), base)).toEqual([])
  })
})

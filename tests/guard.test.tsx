import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { allFixtures } from "../examples/fixtures"
import { guardFixtures } from "../examples/guard"
import { GuidedLanesError, solveGuidedLanes, type BundleConfig, type GuidedLanesConfig, type SimpleRouteJsonInput } from "../src"
import { crosstalkCheck } from "../src/guard"
import { dist, pointSegDist, type Pt } from "../src/geometry"
import { renderWithLanes, type RenderResult } from "./fixtures/harness"
import { writePcbSnapshot } from "./fixtures/snapshot"

setDefaultTimeout(60_000)

/** Phase 4 brief P: guard lanes with stitching vias, reference-plane and crosstalk checks (src/guard.ts). */

const results = new Map<string, RenderResult>()
beforeAll(async () => {
  for (const id of ["GUARD1", "GUARD2", "GUARD3", "SWAP-GUARD", "E13", "I2"]) {
    const f = allFixtures.find((x) => x.id === id)!
    const r = await renderWithLanes(f.board, f.bundles, f.options)
    if (id.startsWith("GUARD") || id === "SWAP-GUARD") writePcbSnapshot(r.circuitJson, `snapshots/${id}.svg`)
    results.set(id, r)
  }
})
const get = (id: string) => results.get(id)!
const wires = (t: any): Pt[] => t.route.filter((p: any) => p.route_type === "wire").map((p: any) => ({ x: p.x, y: p.y }))

/** Where traces cross the vertical line x = x0, sorted by y, with their connection names. */
const crossings = (r: RenderResult, x0: number) => {
  const hits: { y: number; name: string }[] = []
  for (const t of r.traces) {
    const pts = wires(t)
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i]!
      const b = pts[i + 1]!
      if ((a.x - x0) * (b.x - x0) <= 0 && a.x !== b.x) hits.push({ y: a.y + ((x0 - a.x) * (b.y - a.y)) / (b.x - a.x), name: t.connection_name })
    }
  }
  return hits.sort((p, q) => p.y - q.y)
}

const expectClean = (r: RenderResult) => {
  expect(r.errors.map((e) => e.message)).toEqual([])
  expect(r.drc.map((e: any) => e.message)).toEqual([])
}

describe("guard lanes: fixtures GUARD1–GUARD3 and SWAP-GUARD route with DRC 0", () => {
  for (const f of guardFixtures.filter((x) => !x.expect)) test(`${f.id}: ${f.title}`, () => expectClean(get(f.id)))
})

describe("guard lanes", () => {
  test("GUARD1: GND guards at both edges, at the bus pitch, routed pad to pad on the GND pins", () => {
    const r = get("GUARD1")
    const b = r.report!.bundles[0]!
    expect(b.lanes.length).toBe(8)
    expect(b.guards!.map((g) => [g.from, g.to, g.slot])).toEqual([["pin1", "pin1", 0], ["pin10", "pin10", 9]])
    // Across the trunk: ten lanes at exactly the pitch, the guards outermost, on the net's id.
    const hits = crossings(r, -10).filter((h) => !/_via_/.test(h.name))
    expect(hits.length).toBe(10)
    hits.slice(1).forEach((h, i) => expect(h.y - hits[i]!.y).toBeCloseTo(0.8, 6))
    const net = b.guards![0]!.net
    expect(net).toMatch(/^source_net_/)
    expect([hits[0]!.name, hits[9]!.name]).toEqual([net, net])
    expect(hits.slice(1, 9).every((h) => h.name !== net)).toBe(true)
    // Guards aren't lanes: lengths, skew and totals are the signal lanes' alone.
    expect(b.totalLength).toBeCloseTo(b.lanes.reduce((s, l) => s + l.length, 0), 9)
  })

  test("GUARD1: stitching vias along each guard, about every 5 mm, clear of the signal lanes", () => {
    const r = get("GUARD1")
    const b = r.report!.bundles[0]!
    const rules = r.srj!
    const vias = r.circuitJson.filter((e) => e.type === "pcb_via")
    for (const g of b.guards!) {
      expect(g.vias.length).toBeGreaterThanOrEqual(10)
      expect(g.longestGap!).toBeLessThanOrEqual(5 + 1e-6)
    }
    expect(vias.length).toBe(b.guards!.reduce((s, g) => s + g.vias.length, 0))
    // Each via keeps the via-to-trace clearance from every signal lane, and the via rules from the others.
    const signals = r.traces.filter((t) => !t.connection_name?.startsWith("source_net_"))
    const need = rules.minTraceToPadEdgeClearance ?? 0.1
    for (const v of vias) {
      for (const t of signals) {
        const pts = wires(t)
        for (let i = 0; i < pts.length - 1; i++) expect(pointSegDist(v, pts[i]!, pts[i + 1]!) - v.outer_diameter / 2 - 0.1).toBeGreaterThanOrEqual(need - 1e-6)
      }
      for (const o of vias) if (o !== v) expect(dist(v, o) - v.outer_diameter).toBeGreaterThanOrEqual(0.1 - 1e-6)
    }
  })

  test("GUARD2: a guard after every 4 lanes too, on the connector's middle GND pin", () => {
    const r = get("GUARD2")
    const b = r.report!.bundles[0]!
    expect(b.guards!.map((g) => [g.from, g.slot])).toEqual([["pin1", 0], ["pin6", 5], ["pin11", 10]])
    const hits = crossings(r, -10).filter((h) => !/_via_/.test(h.name))
    expect(hits.length).toBe(11)
    hits.slice(1).forEach((h, i) => expect(h.y - hits[i]!.y).toBeCloseTo(0.8, 6))
    expect([0, 5, 10].map((k) => hits[k]!.name)).toEqual(Array(3).fill(b.guards![0]!.net))
  })

  test("SWAP-GUARD: each group between guards swaps on its own; the guards stay straight on top, without vias", () => {
    const r = get("SWAP-GUARD")
    const b = r.report!.bundles[0]!
    expect(b.swaps!.length).toBe(1)
    // Each group of 4 reversed: two sections, the middle pair of each group runs straight.
    expect(b.swaps![0]!.sections).toBe(2)
    expect(b.lanes.map((l) => l.vias?.length ?? 0).filter((v) => v === 0).length).toBe(2)
    const guardTraces = r.traces.filter((t) => /~guard|_guard/.test(String(t.connection_name)) || String(t.pcb_trace_id).includes("guard"))
    expect(guardTraces.length).toBeGreaterThan(0)
    for (const t of guardTraces) expect(t.route.every((p: any) => p.route_type === "wire" ? p.layer === "top" : true)).toBe(true)
    // At the far end, each J2 pin carries the trace wired to it: the order across the bus reversed within each group.
    // Signals before the block (it starts at x -24.2) and after it: reversed within each group of 4.
    const sig = (x: number) => crossings(r, x).map((h) => h.name).filter((n) => n.startsWith("source_trace"))
    const near = sig(-24.6)
    const far = sig(-10)
    expect(near.length).toBe(8)
    expect(far).toEqual([...near.slice(0, 4).reverse(), ...near.slice(4).reverse()])
  })

  test("E13: a signal wired into the group across a guard is SWAP_ACROSS_GUARD, naming the lanes", () => {
    const msg = get("E13").errors.map((e) => e.message).find((m) => m.startsWith("SWAP_ACROSS_GUARD in bundle"))
    expect(msg).toBeDefined()
    expect(msg!).toMatch(/source_trace_3, source_trace_4 would have to cross under a guard lane/)
  })

  test("reference plane: an unbroken bottom pour is the bus's plane; GUARD3's notch is reported, not refused", () => {
    expect(get("GUARD1").report!.bundles[0]!.referencePlane).toEqual({ checked: true, planes: ["bottom"], gaps: [] })
    const plane = get("GUARD3").report!.bundles[0]!.referencePlane!
    expect(plane.checked).toBe(true)
    expect(plane.gaps.length).toBeGreaterThan(0)
    for (const g of plane.gaps) {
      expect(g.plane).toBe("bottom")
      expect(g.length).toBeGreaterThan(5)
      expect(g.length).toBeLessThan(7)
    }
    expect(get("GUARD3").report!.bundles[0]!.warnings.some((w) => /crosses a gap in its reference plane/.test(w))).toBe(true)
  })

  test("no pours reach the phase: no reference-plane check", () => {
    expect(get("I2").report!.bundles[0]!.referencePlane).toBeUndefined()
  })
})

describe("guard lanes: refusals", () => {
  const srj = () => get("GUARD1").srj!
  // The <GuidedBus> declares the 0.8 mm pitch to its own phase; routing the data directly, the config gives it.
  const base: BundleConfig = { ...guardFixtures[0]!.bundles[0]!, pcbTraceSpacing: "0.8mm" }
  const code = (bundle: Partial<BundleConfig>, config: Partial<GuidedLanesConfig> = {}, s: SimpleRouteJsonInput = srj()) => {
    try {
      solveGuidedLanes(s, { bundles: [{ ...base, ...bundle } as BundleConfig], ...config })
      return "routed"
    } catch (e) {
      if (e instanceof GuidedLanesError) return e.code
      throw e
    }
  }

  test("routes from the routing data alone: the guard net is the GND pins' net", () => {
    const { report } = solveGuidedLanes(srj(), { bundles: [base] })
    expect(report.bundles[0]!.guards!.length).toBe(2)
  })

  test("the net by name through the circuit, or by id; a name the circuit lacks is refused", () => {
    const id = get("GUARD1").report!.bundles[0]!.guards![0]!.net
    const circuit = { getCircuitJson: () => [{ type: "source_net", name: "GND", source_net_id: id }] }
    expect(code({}, { circuit })).toBe("routed")
    expect(code({ guardLanes: { net: id, stitch: "5mm" } })).toBe("routed")
    expect(code({ guardLanes: { net: "VCC" } }, { circuit })).toBe("GUARD_NOT_CONNECTED")
  })

  test("a slot with no pad of the net is GUARD_NOT_CONNECTED", () => {
    expect(code({ guardLanes: { net: "GND", every: 3 } })).toBe("GUARD_NOT_CONNECTED")
  })

  test("bad options and shapes it doesn't run on yet are CONFIG_INVALID", () => {
    expect(code({ guardLanes: true as any })).toBe("CONFIG_INVALID")
    expect(code({ guardLanes: { net: "GND", edges: false } })).toBe("CONFIG_INVALID")
    expect(code({ guardLanes: { net: "GND", every: 0 } })).toBe("CONFIG_INVALID")
    expect(code({ guardLanes: { net: "GND", stitch: 0 } })).toBe("CONFIG_INVALID")
    expect(code({ tree: "auto" })).toBe("CONFIG_INVALID")
    expect(code({ entry: "taps" })).toBe("CONFIG_INVALID")
  })

  test("without stitch, no vias", () => {
    const { report, traces } = solveGuidedLanes(srj(), { bundles: [{ ...base, guardLanes: { net: "GND" } }] })
    expect(report.bundles[0]!.guards!.every((g) => g.vias.length === 0)).toBe(true)
    expect(traces.some((t) => t.route.some((p) => p.route_type === "via"))).toBe(false)
  })
})

describe("crosstalk budget (maxParallel)", () => {
  const i2 = allFixtures.find((f) => f.id === "I2")!
  const run = (maxParallel: GuidedLanesConfig["maxParallel"]) => solveGuidedLanes(get("I2").srj!, { bundles: i2.bundles, maxParallel })

  test("two buses running side by side: within the spacing, over the length, is reported", () => {
    const { report } = run({ length: "10mm", spacing: "6mm" })
    const ct = report.crosstalk!
    expect(ct.pass).toBe(false)
    // Only the facing lanes of the two buses, and never two lanes of one bus.
    expect(ct.over.every((o) => o.bundles[0] !== o.bundles[1])).toBe(true)
    expect(ct.over[0]!.length).toBeGreaterThan(40)
    expect(report.bundles.every((b) => b.warnings.some((w) => /^crosstalk:/.test(w)))).toBe(true)
  })

  test("further apart than the spacing: passes, and strict refuses only an over-budget route", () => {
    expect(run({ length: "10mm", spacing: "1mm" }).report.crosstalk).toMatchObject({ pass: true, over: [] })
    // strict refuses the route: without the phase's own strict, the worst pair's first bundle is left out.
    const refused = run({ length: "10mm", spacing: "6mm", strict: true }).report
    expect(refused.failed).toHaveLength(1)
    expect(refused.issues!.find((i) => i.severity === "error")!.code).toBe("CROSSTALK_EXCEEDED")
    expect(() => solveGuidedLanes(get("I2").srj!, { bundles: i2.bundles, maxParallel: { length: "10mm", spacing: "6mm", strict: true }, strict: true })).toThrow(/CROSSTALK_EXCEEDED/)
    expect(run({ length: "100mm", spacing: "6mm", strict: true }).report.crosstalk!.pass).toBe(true)
  })

  test("crosstalkCheck: parallel overlap summed per lane pair, perpendicular runs don't count", () => {
    const seg = (a: Pt, b: Pt, connection: string) => ({ a, b, width: 0.2, layer: "top", connection, role: "lane" })
    const rep = (bundle: string) => ({ bundle }) as any
    const ct = crosstalkCheck(
      [
        { report: rep("A"), copper: [seg({ x: 0, y: 0 }, { x: 10, y: 0 }, "a1"), seg({ x: 10, y: 0 }, { x: 10, y: 10 }, "a1")] },
        { report: rep("B"), copper: [seg({ x: 2, y: 0.5 }, { x: 8, y: 0.5 }, "b1"), seg({ x: 9.5, y: -5 }, { x: 9.5, y: 5 }, "b2")] },
      ],
      { length: "5mm", spacing: "0.4mm" },
    )
    expect(ct.over).toEqual([{ a: "a1", b: "b1", bundles: ["A", "B"], length: 6, minGap: 0.3, at: { x: 5, y: 0 } }])
  })
})

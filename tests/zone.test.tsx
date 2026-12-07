import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { renderWithLanes, type RenderResult } from "./fixtures/harness"
import { allFixtures } from "../examples/fixtures"
import { tzBoard, tzBundles, tzPath } from "../examples/tuning"
import { busBoard } from "../examples/lib"
import { matchGroupLine, minMeanderGain, meanderGeometry, planZone, planZones, spliceZone, zoneStraights, type ZonePlan } from "../src"
import { dir, dist, dot, isMultipleOf45, perpLeft, polylineLength, segSegDist, sub, type Pt } from "../src/geometry"

setDefaultTimeout(60_000)

const lanesOf = (r: { traces: any[] }): Pt[][] => r.traces.map((t) => t.route.filter((p: any) => p.route_type === "wire").map((p: any) => ({ x: p.x, y: p.y })))
const laneError = (r: RenderResult) => r.errors.map((e) => String(e.message)).find((m) => /^[A-Z_]+ in bundle/.test(m))
const cache = new Map<string, Promise<RenderResult>>()
const render = (id: string) => {
  if (!cache.has(id)) {
    const f = allFixtures.find((x) => x.id === id)!
    cache.set(id, renderWithLanes(f.board, f.bundles, f.options))
  }
  return cache.get(id)!
}

/** A zone's lanes as polylines, with a little straight either side. */
const zonePolys = (plan: ZonePlan) =>
  plan.lanes.map((l) => [[-1, l.offset], ...l.pts, [plan.length + 1, l.offset]].map(([s, o]) => ({ x: s!, y: o! })))

/** Where each lane crosses the line through P square to direction u: offsets along perpLeft(u), sorted. */
const crossSection = (lanes: Pt[][], P: Pt, u: Pt) => {
  const n = perpLeft(u)
  const out: number[] = []
  for (const l of lanes)
    for (let i = 0; i < l.length - 1; i++) {
      const sa = dot(sub(l[i]!, P), u)
      const sb = dot(sub(l[i + 1]!, P), u)
      if (sa * sb <= 0 && Math.abs(sa - sb) > 1e-12) {
        const t = sa / (sa - sb)
        out.push(dot(sub(l[i]!, P), n) + t * (dot(sub(l[i + 1]!, P), n) - dot(sub(l[i]!, P), n)))
        break
      }
    }
  return out.sort((a, b) => a - b)
}

describe("planZone: the geometry of a tuning zone", () => {
  // 16 lanes at 0.6 mm pitch after a 90° bend (each corner cut in two): inner lanes up to 1.66 × 9 mm short.
  const w = 0.2
  const clr = 0.15
  const lmin = 0.3
  const lanes = Array.from({ length: 16 }, (_, i) => {
    const d = (i - 7.5) * 0.6
    return { name: `L${i}`, offset: d, length: 100 + 1.657 * d }
  })
  const plans = planZones({ lanes, width: w, clearance: clr, minSegment: lmin, amplitude: 2, skewLimit: 0.1 })
  const plan = plans[0]!

  test("every lane lands within the skew limit", () => {
    expect(plan.shortfall).toEqual([])
    const final = plan.lanes.map((l, i) => lanes[i]!.length + l.added)
    expect(Math.max(...final) - Math.min(...final)).toBeLessThanOrEqual(0.1)
    // `added` is exactly what the polyline gains over the straight it replaces.
    zonePolys(plan).forEach((pts, i) => expect(polylineLength(pts) - (plan.length + 2)).toBeCloseTo(plan.lanes[i]!.added, 9))
  })

  test("45° only, no segment under the minimum, lanes and their own loops a trace width plus clearance apart", () => {
    const polys = zonePolys(plan)
    for (const pts of polys)
      for (let k = 1; k < pts.length; k++) {
        if (dist(pts[k - 1]!, pts[k]!) < 1e-9) continue
        expect(isMultipleOf45(dir(pts[k - 1]!, pts[k]!), 1e-6)).toBe(true)
        if (k > 1 && k < pts.length - 1) expect(dist(pts[k - 1]!, pts[k]!)).toBeGreaterThanOrEqual(lmin - 1e-6)
      }
    let worst = Infinity
    for (let i = 0; i < polys.length; i++)
      for (let j = i; j < polys.length; j++)
        for (let a = 1; a < polys[i]!.length; a++)
          for (let b = 1; b < polys[j]!.length; b++) {
            // A lane's own segments: those that share a vertex (or a corner's two legs) meet by design.
            if (i === j && Math.abs(a - b) <= 2) continue
            worst = Math.min(worst, segSegDist(polys[i]![a - 1]!, polys[i]![a]!, polys[j]![b - 1]!, polys[j]![b]!))
          }
    expect(worst).toBeGreaterThanOrEqual(w + clr - 1e-6)
  })

  test("the lanes keep their order, and the longest lane stays put when it is the pivot", () => {
    const p = planZone({ lanes, width: w, clearance: clr, minSegment: lmin, amplitude: 1, skewLimit: 0.1 })
    const zo = p.lanes.map((l) => l.zoneOffset)
    for (let i = 1; i < zo.length; i++) expect(zo[i]!).toBeGreaterThan(zo[i - 1]!)
    expect(p.lanes[15]!.zoneOffset).toBeCloseTo(lanes[15]!.offset, 9)
  })

  test("meanders rise no higher than the amplitude; the plans try lower ones too", () => {
    for (const p of plans) for (const l of p.lanes) expect(l.amplitude).toBeLessThanOrEqual(2 + 1e-9)
    expect(new Set(plans.map((p) => Math.max(...p.lanes.map((l) => l.amplitude)).toFixed(3))).size).toBeGreaterThan(1)
  })

  test("a lane just short of the window: the least meander overshoots it, so the window's top is raised", () => {
    const g = meanderGeometry(w, clr, lmin)
    const gMin = minMeanderGain(g)
    // Lane B is 0.12 short of A against a 0.1 limit; the least a meander adds is about 0.18.
    const p = planZone({ lanes: [{ name: "A", offset: 0.3, length: 50 }, { name: "B", offset: -0.3, length: 49.88 }], width: w, clearance: clr, minSegment: lmin, amplitude: 1, skewLimit: 0.1 })
    expect(gMin).toBeGreaterThan(0.12)
    expect(p.shortfall).toEqual([])
    const final = p.lanes.map((l, i) => [50, 49.88][i]! + l.added)
    expect(Math.abs(final[0]! - final[1]!)).toBeLessThanOrEqual(0.1)
  })

  test("tuning only adds length: a lane over a fixed lengthMatchTo connection is a shortfall", () => {
    const p = planZone({ lanes: [{ name: "A", offset: 0.3, length: 50 }, { name: "B", offset: -0.3, length: 48 }], width: w, clearance: clr, minSegment: lmin, amplitude: 1, skewLimit: 0.1, fixed: [49] })
    expect(p.shortfall.map((s) => s.name)).toContain("A")
  })

  test("a zone of a given length: meanders that don't fit it are a shortfall", () => {
    const p = planZone({ lanes, width: w, clearance: clr, minSegment: lmin, amplitude: 1, skewLimit: 0.1, length: 8 })
    expect(p.shortfall.length).toBeGreaterThan(0)
    expect(p.shortfall[0]!.reason).toContain("lengthen the zone")
  })
})

describe("zoneStraights and spliceZone", () => {
  test("a straight every lane runs along, a minimum segment clear of each lane's ends", () => {
    const cl = [{ x: 0, y: 0 }, { x: 20, y: 0 }]
    const cores = [[{ x: 2, y: 1 }, { x: 20, y: 1 }], [{ x: 0, y: -1 }, { x: 15, y: -1 }]]
    const st = zoneStraights(cl, cores, 0.3, 5)
    expect(st.length).toBe(1)
    expect(st[0]!.from).toBeCloseTo(2.3, 9)
    expect(st[0]!.to).toBeCloseTo(14.7, 9)
    expect(st[0]!.offsets).toEqual([1, -1])
    const spliced = spliceZone(cores[0]!, [{ x: 5, y: 1 }, { x: 6, y: 2 }, { x: 8, y: 2 }, { x: 9, y: 1 }])!
    expect(spliced.length).toBe(6)
    expect(spliceZone(cores[0]!, [{ x: 5, y: 3 }])).toBeUndefined()
  })
})

describe("TZ fixtures: tuning zones on routed boards", () => {
  test("TZ1: a 16-line bus's bend skew, taken by a zone it places itself; DRC 0, every lane within 0.1 mm", async () => {
    const r = await render("TZ1")
    expect(laneError(r)).toBeUndefined()
    expect(r.errors).toEqual([])
    expect(r.drc).toEqual([])
    const b = r.report!.bundles[0]!
    expect(b.skew).toBeLessThanOrEqual(0.1)
    expect(b.tuning!.zone).toBeDefined()
    expect(b.tuning!.zone!.lanes.length).toBeGreaterThan(8)
    const g = r.report!.matchGroups!
    expect(g.length).toBe(1)
    expect(g[0]!.pass).toBe(true)
    expect(g[0]!.tolerance).toBe(0.1)
    expect(g[0]!.members.length).toBe(16)
    expect(matchGroupLine(g[0]!)).toMatch(/^DATA: pass, spread 0\.0\d+ \/ 0\.1 mm \(16 members\)$/)
    // Lengths reported are the traces' lengths.
    const L = lanesOf(r).map(polylineLength)
    expect(Math.max(...L) - Math.min(...L)).toBeCloseTo(b.skew, 6)
    for (const pts of lanesOf(r)) for (let i = 1; i < pts.length; i++) if (dist(pts[i - 1]!, pts[i]!) > 1e-9) expect(isMultipleOf45(dir(pts[i - 1]!, pts[i]!), 1e-3)).toBe(true)
  })

  test("TZ1: lanes keep the exact pitch outside the zone, and spread wider inside it", async () => {
    const r = await render("TZ1")
    const z = r.report!.bundles[0]!.tuning!.zone!
    const p = r.report!.bundles[0]!.pitch
    const u = dir(z.from, z.to)
    const lanes = lanesOf(r)
    const at = (P: Pt) => {
      const xs = crossSection(lanes, P, u)
      return xs.slice(1).map((x, i) => x - xs[i]!)
    }
    const before = at({ x: z.from.x - 1.5 * u.x, y: z.from.y - 1.5 * u.y })
    const after = at({ x: z.to.x + 1.5 * u.x, y: z.to.y + 1.5 * u.y })
    for (const gap of [...before, ...after]) expect(gap).toBeCloseTo(p, 6)
    expect(before.length).toBe(15)
    const mid = at({ x: (z.from.x + z.to.x) / 2, y: (z.from.y + z.to.y) / 2 })
    expect(Math.max(...mid)).toBeGreaterThan(p + 0.1)
  })

  test("TZ2: a zone where the designer puts it (tune.at), on that straight", async () => {
    const r = await render("TZ2")
    expect(r.errors).toEqual([])
    expect(r.drc).toEqual([])
    const z = r.report!.bundles[0]!.tuning!.zone!
    // On the first straight (y = -20), at x = -6 or slid along it only as far as its length needs (relax
    // shortens that straight: the corner is cut to a 45° run).
    expect(z.from.y).toBeCloseTo(-20, 6)
    expect(z.to.y).toBeCloseTo(-20, 6)
    expect(z.from.x).toBeLessThanOrEqual(-6)
    expect(z.to.x).toBeGreaterThan(-6 - 1)
    expect(r.report!.matchGroups![0]!.pass).toBe(true)
  })

  test("TZ3: a bus matched to a strobe pair routed before it in the phase: every line within 0.25 mm, both groups pass", async () => {
    const r = await render("TZ3")
    expect(r.errors).toEqual([])
    expect(r.drc).toEqual([])
    const groups = r.report!.matchGroups!
    const bus = groups.find((g) => g.bundle === "ADDR")!
    expect(bus.members.length).toBe(10)
    expect(bus.unmeasured).toBeUndefined()
    expect(bus.spread).toBeLessThanOrEqual(0.25)
    expect(bus.pass).toBe(true)
    expect(groups.find((g) => g.kind === "pair")!.pass).toBe(true)
  })

  test("TZ4: stub tuning alone can't take the bend's skew (SKEW_EXCEEDED, as E9)", async () => {
    const r = await render("TZ4")
    const msg = laneError(r)!
    expect(msg).toMatch(/^SKEW_EXCEEDED/)
    expect(msg).toContain("stub tuning couldn't fix lane")
  })

  test("a zone with no room beside its straight is BUNDLE_DOES_NOT_FIT, naming what it runs into", async () => {
    // Two holes either side of the first straight: the bus fits between them, a zone spread wider doesn't.
    const board = tzBoard()
    const withHole = (phase: any) => {
      const b = board(phase)
      const holes = [-14, -26].map((y) => <hole key={`zh${y}`} diameter="3mm" pcbX={-6} pcbY={y} />)
      return { ...b, props: { ...b.props, children: [...[b.props.children].flat(), ...holes] } }
    }
    const r = await renderWithLanes(withHole, tzBundles({ tune: { at: { x: -6, y: -20 } }, relax: false }))
    const msg = laneError(r)!
    expect(msg).toMatch(/^BUNDLE_DOES_NOT_FIT in bundle "DATA" at tuning zone/)
    expect(msg).toContain("the hole at")
    expect(r.traces.length).toBe(0)
  })

  test("a zone longer than any straight is BUNDLE_DOES_NOT_FIT", async () => {
    const r = await renderWithLanes(tzBoard(), tzBundles({ tune: { at: "auto", length: "200mm" } }))
    expect(laneError(r)).toMatch(/^BUNDLE_DOES_NOT_FIT .*the tuning zone needs 200\.00 mm of straight/)
  })

  test("a bus that meets its rules is never touched: the same traces with or without a zone", async () => {
    const plain = await renderWithLanes(busBoard({ n: 4, maxLengthSkew: "5mm" }), [{ bus: "BUS", path: [{ x: -25, y: 0 }, { x: 25, y: 0 }] }])
    const zoned = await renderWithLanes(busBoard({ n: 4, maxLengthSkew: "5mm" }), [{ bus: "BUS", path: [{ x: -25, y: 0 }, { x: 25, y: 0 }], tune: { at: "auto" } }])
    expect(zoned.errors).toEqual([])
    expect(lanesOf(zoned)).toEqual(lanesOf(plain))
    expect(zoned.report!.bundles[0]!.tuning).toBeUndefined()
    expect(zoned.report!.matchGroups![0]!.pass).toBe(true)
  })

  test("with relax off the zone still goes in (on the drawn first straight)", async () => {
    const r = await renderWithLanes(tzBoard(), tzBundles({ relax: false }))
    expect(r.errors).toEqual([])
    expect(r.drc).toEqual([])
    const z = r.report!.bundles[0]!.tuning!.zone!
    expect(z.from.y).toBeCloseTo(tzPath[0]!.y, 6)
  })
})

describe("a zone under match: \"delay\"", () => {
  // A plain 2-layer FR-4 stackup for the delay model (TZ1's board has no fabricatorPreset).
  const stackup = {
    layers: [
      { layer_type: "copper", layer: "top", thickness: 0.035 },
      { layer_type: "dielectric", thickness: 1.5, relative_permittivity: 4.5 },
      { layer_type: "copper", layer: "bottom", thickness: 0.035 },
    ],
  }
  // The showcase board (MIXED-4L) found tuning.window in mm while tuning.unit said ps once a zone ran.
  test("tuning.window stays in ps (the stubs' delay window); the zone's own window is in mm", async () => {
    const r = await renderWithLanes(tzBoard(), tzBundles({ match: "delay", maxDelaySkew: "1ps" }), { stackup } as any)
    expect(laneError(r)).toBeUndefined()
    expect(r.drc).toEqual([])
    const t = r.report!.bundles[0]!.tuning!
    expect(t.unit).toBe("ps")
    expect(t.zone).toBeDefined()
    // ~120 mm of lane at ~5.4 ps/mm on top: the delay window is hundreds of ps, the length window ~120 mm.
    const [lo, hi] = t.window!
    expect(lo).toBeGreaterThan(400)
    expect(hi - lo).toBeCloseTo(1, 6)
    const [zlo, zhi] = t.zone!.window!
    expect(zlo).toBeGreaterThan(100)
    expect(zlo).toBeLessThan(200)
    expect(zhi - zlo).toBeCloseTo(0.1, 6)
  })
})

import { describe, expect, test } from "bun:test"
import { renderWithLanes } from "./fixtures/harness"
import { tuneBoard, tuneBundles } from "../examples/fixtures"
import { allFixtures } from "../examples/fixtures"
import { bendDelta, bendSkew, bendSkews, chamferPath, lengthWindow, minSegmentLength, offsetPolyline, pathBendSkew, tuneStubs, type TuneLane } from "../src"
import { treeDistance } from "../src/skew"
import { dir, dist, isMultipleOf45, polylineLength, turnDeg, type Pt } from "../src/geometry"

const lanesOf = (r: { traces: any[] }): Pt[][] => r.traces.map((t) => t.route.filter((p: any) => p.route_type === "wire").map((p: any) => ({ x: p.x, y: p.y })))

describe("lengthWindow: the range every lane must land in", () => {
  test("skew limit: from the longest lane less the limit up to it", () => {
    expect(lengthWindow([10, 11, 12], { skewLimit: 0.5 })).toEqual([11.5, 12])
  })
  test("lengthMatchTo lengths count, and can't move", () => {
    expect(lengthWindow([10, 11], { skewLimit: 0.5, fixed: [12] })).toEqual([11.5, 12])
    // A fixed connection longer than the lanes can reach still sets the floor; a short one caps the top.
    expect(lengthWindow([10, 11], { skewLimit: 0.5, fixed: [10.2] })).toEqual([10.5, 10.7])
  })
  test("min and max length, with and without a skew limit", () => {
    expect(lengthWindow([10, 11], { minLength: 12 })).toEqual([12, Infinity])
    expect(lengthWindow([10, 11], { minLength: 12, maxLength: 13, skewLimit: 0.4 })).toEqual([12, 12.4])
    expect(lengthWindow([10, 11], {})).toBeUndefined()
  })
})

describe("tuneStubs on a synthetic lane", () => {
  const w = 0.2
  const lmin = minSegmentLength(w)
  // Two lanes: a long straight stub (room for meanders) into a 20 mm lane, and a reference 3 mm longer.
  const lane = (y: number, stubLen: number): TuneLane => ({
    name: `L${y}`,
    start: { variants: [[{ x: 0, y }, { x: stubLen, y }]], from: 0, keepOut: 0.8 },
    end: { variants: [[{ x: 30, y }, { x: 29, y }]], from: 0, keepOut: 0.8 },
    inner: [],
  })
  const base = { width: w, clearance: 0.1, minSegment: lmin, maxUncoupled: 10 }

  test("brings the short lane into the window with 45° meanders, each segment at least the minimum", () => {
    const short = lane(0, 6)
    const long: TuneLane = { ...lane(5, 6), inner: [{ x: 10, y: 5 }, { x: 11.5, y: 6.5 }, { x: 13, y: 5 }] }
    const r = tuneStubs({ ...base, lanes: [short, long], skewLimit: 0.3, accept: () => true })
    expect(r.shortfall).toEqual([])
    const [lo, hi] = r.window!
    for (const L of r.after) expect(L >= lo && L <= hi).toBe(true)
    expect(Math.max(...r.after) - Math.min(...r.after)).toBeLessThanOrEqual(0.3)
    const pts = r.lanes[0]!.start
    expect(pts.length).toBeGreaterThan(2)
    for (let i = 1; i < pts.length; i++) {
      expect(dist(pts[i - 1]!, pts[i]!)).toBeGreaterThanOrEqual(lmin - 1e-9)
      expect(isMultipleOf45(dir(pts[i - 1]!, pts[i]!))).toBe(true)
      if (i < pts.length - 1) expect(Math.abs(turnDeg(dir(pts[i - 1]!, pts[i]!), dir(pts[i]!, pts[i + 1]!)))).toBeLessThanOrEqual(90 + 1e-9)
    }
    // Stub within maxUncoupled; the long lane untouched.
    expect(polylineLength(pts)).toBeLessThanOrEqual(10)
    expect(r.lanes[1]!.added).toBe(0)
    expect(r.lanes[1]!.start).toBe(long.start.variants[0]!)
  })

  test("a lane already in the window is never touched; nothing to do, nothing checked", () => {
    const r = tuneStubs({ ...base, lanes: [lane(0, 6), lane(5, 6)], skewLimit: 0.3, accept: () => true })
    expect(r.checks).toBe(0)
    expect(r.lanes.every((l) => l.added === 0)).toBe(true)
  })

  test("when every candidate is refused, the lane is reported short, with the reason", () => {
    const long: TuneLane = { ...lane(5, 6), inner: [{ x: 10, y: 5 }, { x: 11.5, y: 6.5 }, { x: 13, y: 5 }] }
    const r = tuneStubs({ ...base, lanes: [lane(0, 6), long], skewLimit: 0.3, accept: () => false })
    expect(r.shortfall.map((s) => s.name)).toEqual(["L0"])
    expect(r.shortfall[0]!.reason).toContain("no meander")
    expect(r.lanes[0]!.added).toBe(0)
  })

  test("the maxUncoupled budget bounds the meanders", () => {
    const long: TuneLane = { ...lane(5, 6), inner: [{ x: 10, y: 5 }, { x: 13, y: 8 }, { x: 16, y: 5 }] }
    const r = tuneStubs({ ...base, maxUncoupled: 6.5, lanes: [lane(0, 6), long], skewLimit: 0.3, accept: () => true })
    expect(r.shortfall.map((s) => s.name)).toEqual(["L0"])
  })
})

describe("bend skew (src/skew.ts)", () => {
  const offsets = [-0.9, -0.3, 0.3, 0.9]
  test("a cut 90° bend: the formula and the lanes agree", () => {
    const center = chamferPath([{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }], 3, { label: "t" })
    const cores = offsets.map((d) => offsetPolyline(center, d))
    const per = bendSkews(center, cores, offsets)
    expect(per.length).toBe(2)
    expect(per[per.length - 1]!.cumulative).toBeCloseTo(bendSkew(90, offsets, 2), 9)
    // Lane lengths say the same.
    const L = cores.map(polylineLength)
    expect(Math.max(...L) - Math.min(...L)).toBeCloseTo(bendSkew(90, offsets, 2), 9)
    expect(pathBendSkew([{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }], 1.8)).toBeCloseTo(bendSkew(90, offsets, 2), 9)
  })
  test("opposite bends cancel: skew-neutral", () => {
    const raw = [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 40, y: 20 }]
    const center = chamferPath(raw, 3, { label: "t" })
    const cores = offsets.map((d) => offsetPolyline(center, d))
    const per = bendSkews(center, cores, offsets)
    expect(per[1]!.cumulative).toBeGreaterThan(1)
    expect(per[per.length - 1]!.cumulative).toBeCloseTo(0, 9)
    expect(pathBendSkew(raw, 1.8)).toBeCloseTo(0, 9)
    // A left turn shortens the left lane.
    expect(bendDelta(90, 1)).toBeCloseTo(-2, 9)
  })
  test("treeDistance runs along a branch to its parent, then to the end", () => {
    const trunk = [{ x: 0, y: 0 }, { x: 10, y: 0 }]
    const branch = [{ x: 4, y: 5 }, { x: 4, y: 0 }]
    expect(treeDistance([trunk, branch], [-1, 0], 1, { x: 4, y: 3 })).toBeCloseTo(3 + 6, 9)
    expect(treeDistance([trunk, branch], [-1, 0], 0, { x: 2, y: 0 })).toBeCloseTo(8, 9)
  })
})

describe("T1: a tapped bus over its maxLengthSkew, tuned in its stubs", () => {
  test("routes with DRC 0 and skew within the limit; the short lanes gained meanders within maxUncoupled", async () => {
    const r = await renderWithLanes(tuneBoard(), tuneBundles())
    expect(r.errors).toEqual([])
    expect(r.drc).toEqual([])
    const b = r.report!.bundles[0]!
    expect(b.skew).toBeLessThanOrEqual(0.5)
    expect(b.tuning!.lanes.length).toBe(3)
    expect(b.tuning!.shortfall).toBeUndefined()
    for (const l of b.lanes) expect(Math.max(l.uncoupledStart, l.uncoupledEnd)).toBeLessThanOrEqual(14 + 1e-9)
    // Every lane still 45° only, measured on the emitted traces; lengths as reported.
    const lanes = lanesOf(r)
    for (const pts of lanes) for (let i = 1; i < pts.length; i++) expect(isMultipleOf45(dir(pts[i - 1]!, pts[i]!), 1e-3)).toBe(true)
    const L = lanes.map(polylineLength)
    expect(Math.max(...L) - Math.min(...L)).toBeCloseTo(b.skew, 6)
  })

  test("with tune: false the same board fails SKEW_EXCEEDED, as before tuning", async () => {
    const r = await renderWithLanes(tuneBoard(), tuneBundles({ tune: false }))
    expect(r.errors.map((e) => e.message).find((m) => /^[A-Z_]+ in bundle/.test(m))).toMatch(/^SKEW_EXCEEDED in bundle "BUS": bus skew is 1\.322 mm.*tune: false/)
  })

  test("a skew no stub can absorb still fails, and says what tuning lacked (E9)", async () => {
    const f = allFixtures.find((x) => x.id === "E9")!
    const r = await renderWithLanes(f.board, f.bundles)
    const msg = r.errors.map((e) => e.message).find((m) => /^[A-Z_]+ in bundle/.test(m))!
    expect(msg).toMatch(/^SKEW_EXCEEDED/)
    expect(msg).toContain("stub tuning couldn't fix lane")
  })
})

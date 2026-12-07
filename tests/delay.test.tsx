import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { delayFixtures, JLC4 } from "../examples/delay"
import { normalizeStackup, parseTime, PS_PER_MM_VACUUM, standInDelayPerMm, tuneStubs, viaDelay, type TuneLane } from "../src"
import { renderWithLanes, type RenderResult } from "./fixtures/harness"
import { writePcbSnapshot } from "./fixtures/snapshot"

setDefaultTimeout(60_000)

/** Phase 4 brief R: delay-domain matching (src/delay.ts, the delay measure in src/tune.ts and src/router.ts). */

const s = normalizeStackup(JLC4, "config")

describe("delay per mm (stand-in until the impedance solver lands)", () => {
  test("inner layer: stripline, √εr / c with εr weighted over both sides", () => {
    const er = (4.1 * 0.0994 + 4.42 * 1.265) / (0.0994 + 1.265)
    expect(standInDelayPerMm("inner1", s)).toBeCloseTo(PS_PER_MM_VACUUM * Math.sqrt(er), 9)
  })
  test("outer layer: IPC-2141's microstrip delay, faster than the inner layer", () => {
    expect(standInDelayPerMm("top", s)).toBeCloseTo(PS_PER_MM_VACUUM * Math.sqrt(0.475 * 4.1 + 0.67), 9)
    // About 5.4 against 7.0 ps/mm: 6.7 and 5.2 in/ns, the usual FR-4 rules of thumb.
    expect(standInDelayPerMm("top", s)).toBeCloseTo(5.397, 2)
    expect(standInDelayPerMm("inner1", s)).toBeCloseTo(6.997, 2)
  })
  test("a stackup without Dk: NO_STACKUP_FOR_DELAY", () => {
    const noDk = normalizeStackup({ layers: [{ layer_type: "copper", layer: "top", thickness: 0.035 }, { layer_type: "dielectric", thickness: 1.5 }, { layer_type: "copper", layer: "bottom", thickness: 0.035 }] }, "config")
    expect(() => standInDelayPerMm("top", noDk)).toThrow(/NO_STACKUP_FOR_DELAY/)
  })
  test("via barrel delay: its length at √εr of the dielectric it passes; zero on one layer", () => {
    expect(viaDelay(s, "top", "top")).toBe(0)
    const barrel = 0.035 + 0.0994 + 0.0152
    expect(viaDelay(s, "top", "inner1")).toBeCloseTo(barrel * PS_PER_MM_VACUUM * Math.sqrt(4.1), 9)
    expect(viaDelay(s, "inner1", "top")).toBeCloseTo(viaDelay(s, "top", "inner1"), 12)
  })
  test("parseTime: ps by default, ns and fs", () => {
    expect(parseTime(3)).toBe(3)
    expect(parseTime("2ps")).toBe(2)
    expect(parseTime("0.01ns")).toBeCloseTo(10, 12)
    expect(parseTime("500fs")).toBeCloseTo(0.5, 12)
    expect(() => parseTime("2mm")).toThrow()
  })
})

describe("tuneStubs with a measure: tuning to delay", () => {
  // Two equal-length lanes, one at twice the delay per mm: by length they match; by delay the fast one is short.
  const lane = (y: number): TuneLane => ({
    name: `L${y}`,
    start: { variants: [[{ x: 0, y }, { x: 8, y }]], from: 0, keepOut: 0.8 },
    end: { variants: [[{ x: 30, y }, { x: 29, y }]], from: 0, keepOut: 0.8 },
    inner: [],
  })
  const lanes = [lane(0), lane(5)]
  const k = [5, 5.2]
  const len = (l: TuneLane, a: any[], b: any[]) => {
    let t = 0
    const pts = [...a, ...l.inner, ...b.slice().reverse()]
    for (let i = 1; i < pts.length; i++) t += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
    return t
  }
  test("the fast lane gains the delay it lacks, at its own ps/mm; the window is in ps", () => {
    const r = tuneStubs({
      lanes,
      width: 0.2,
      clearance: 0.1,
      minSegment: 0.3,
      maxUncoupled: 12,
      skewLimit: 0.5,
      measure: { unit: "ps", of: (i, a, b) => len(lanes[i]!, a, b) * k[i]!, perMm: (i) => k[i]! },
      accept: () => true,
    })
    expect(r.shortfall).toEqual([])
    expect(Math.max(...r.after) - Math.min(...r.after)).toBeLessThanOrEqual(0.5)
    expect(r.lanes[1]!.added).toBe(0)
    expect(r.lanes[0]!.measured! / r.lanes[0]!.added).toBeCloseTo(5, 9)
    // Before: 30 mm each, 150 against 156 ps.
    expect(r.before[1]! - r.before[0]!).toBeCloseTo(6, 6)
  })
})

const results = new Map<string, RenderResult>()
beforeAll(async () => {
  for (const f of delayFixtures) {
    const r = await renderWithLanes(f.board, f.bundles, f.options)
    writePcbSnapshot(r.circuitJson, `snapshots/${f.id}.svg`)
    results.set(f.id, r)
  }
})

describe("DL1: a bus top → inner1 → top, matched by delay", () => {
  const f = delayFixtures.find((x) => x.id === "DL1")!
  test("routes with DRC 0 (relax on), two via rows, every lane's delay within 0.5 ps", () => {
    const r = results.get("DL1")!
    expect(r.errors.map((e) => e.message)).toEqual([])
    expect(r.drc.map((e: any) => e.message)).toEqual([])
    const b = r.report!.bundles[0]!
    expect(b.viaRows?.length).toBe(2)
    expect(b.match).toBe("delay")
    expect(b.maxDelaySkew).toBe(0.5)
    const ds = b.lanes.map((l) => l.delay!)
    expect(Math.max(...ds) - Math.min(...ds)).toBeLessThanOrEqual(0.5 + 1e-9)
    expect(b.delaySkew!).toBeCloseTo(Math.max(...ds) - Math.min(...ds), 9)
    expect(b.tuning?.unit).toBe("ps")
    for (const l of b.tuning!.lanes) expect(l.delayAdded!).toBeGreaterThan(l.added * 5)
    // Planar length is still reported, pad to pad, as the DRC measures it.
    for (const l of b.lanes) expect(l.length).toBeGreaterThan(60)
  })
  test("matched by length the same bus is out by far more than 0.5 ps: the delay match is the tighter one", async () => {
    const r = await renderWithLanes(f.board, f.bundles.map((b) => ({ ...b, match: undefined, maxDelaySkew: undefined })), f.options)
    expect(r.errors).toEqual([])
    const b = r.report!.bundles[0]!
    expect(b.match).toBeUndefined()
    expect(b.tuning).toBeUndefined()
    expect(b.delaySkew!).toBeGreaterThan(5)
  })
  test("delayPerMm is injected: the pipeline's own is used (with the trace width)", async () => {
    const seen: [string, number | undefined][] = []
    const r = await renderWithLanes(f.board, f.bundles, { ...f.options, pipeline: { delayPerMm: (layer, _s, w) => (seen.push([layer, w]), layer === "top" ? 6 : 6) } })
    expect(r.errors).toEqual([])
    const b = r.report!.bundles[0]!
    // Same delay on every layer: delay is planar length × 6 plus vias, and no tuning is needed beyond the planar skew's.
    expect(seen.some(([l, w]) => l === "inner1" && w === 0.2)).toBe(true)
    expect(b.lanes[0]!.delay!).toBeGreaterThan(b.lanes[0]!.length * 6)
  })
  test("without a stackup: NO_STACKUP_FOR_DELAY", async () => {
    const r = await renderWithLanes(f.board, f.bundles, {})
    expect(r.errors.map((e) => e.message).join()).toMatch(/NO_STACKUP_FOR_DELAY/)
  })
  test("without maxDelaySkew or maxLengthSkew: refused, naming the option", async () => {
    const r = await renderWithLanes(f.board, f.bundles.map((b) => ({ ...b, maxDelaySkew: undefined })), f.options)
    expect(r.errors.map((e) => e.message).join()).toMatch(/maxDelaySkew/)
  })
  test("with tuning off: DELAY_SKEW_EXCEEDED, saying so", async () => {
    const r = await renderWithLanes(f.board, f.bundles.map((b) => ({ ...b, tune: false })), f.options)
    expect(r.errors.map((e) => e.message).join()).toMatch(/DELAY_SKEW_EXCEEDED.*over the 0.5 ps maxDelaySkew; stub tuning is off/)
  })
})

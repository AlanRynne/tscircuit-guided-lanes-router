import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { taperBoard, taperBundles, TAPER_N } from "../examples/taper"
import { allFixtures } from "../examples/fixtures"
import { taperCores, type TaperTap } from "../src/taper"
import { offsetPolyline } from "../src/path"
import { renderWithLanes, type RenderResult } from "./fixtures/harness"
import type { Pt } from "../src/geometry"

setDefaultTimeout(30_000)

const PIN = (k: number) => (k - 8.5) * 2.54 // J1 pin k's y (pin 1 at the bottom)
const PAD_EDGE = -30 + 1.7 / 2
const cache = new Map<string, Promise<RenderResult>>()
const render = (id: string) => {
  if (!cache.has(id)) {
    const f = allFixtures.find((x) => x.id === id)!
    cache.set(id, renderWithLanes(f.board, f.bundles, f.options))
  }
  return cache.get(id)!
}
const wires = (t: any): Pt[] => t.route.filter((p: any) => p.route_type === "wire").map((p: any) => ({ x: p.x, y: p.y }))
/** How far from the pads lane `k` runs where it passes the next pin up: the strip its stub crosses. */
const outAtNextPin = (r: RenderResult, k: number) => {
  const pts = wires(r.traces.find((t) => t.connection_name === `source_trace_${k - 1}`)!)
  const y = PIN(k) + 1.27
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]!, b = pts[i + 1]!
    if ((a.y - y) * (b.y - y) <= 0 && a.y !== b.y) return a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y) - PAD_EDGE
  }
  throw new Error(`lane ${k} never passes y = ${y}`)
}
const minLaneGap = (r: RenderResult) => {
  const ls = r.traces.map(wires)
  let best = Infinity
  for (let i = 0; i < ls.length; i++)
    for (let j = i + 1; j < ls.length; j++)
      for (let a = 0; a < ls[i]!.length - 1; a++)
        for (let b = 0; b < ls[j]!.length - 1; b++) best = Math.min(best, segDist(ls[i]![a]!, ls[i]![a + 1]!, ls[j]![b]!, ls[j]![b + 1]!))
  return best
}
function segDist(p1: Pt, p2: Pt, q1: Pt, q2: Pt) {
  const pt = (p: Pt, a: Pt, b: Pt) => {
    const dx = b.x - a.x, dy = b.y - a.y
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)))
    return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy)
  }
  return Math.min(pt(p1, q1, q2), pt(p2, q1, q2), pt(q1, p1, p2), pt(q2, p1, p2))
}

describe("tapered taps on a 16-pin header column (examples/taper.tsx)", () => {
  test("untapered (taper: false): every lane keeps its final slot, pin 1's lane 9.6 mm out", async () => {
    const r = await render("TAPER-OFF")
    expect(r.errors).toEqual([])
    expect(r.drc).toEqual([])
    expect(r.traces.length).toBe(TAPER_N)
    expect(r.report!.bundles[0]!.taper).toBeUndefined()
    expect(outAtNextPin(r, 1)).toBeCloseTo(9.65, 1)
  })

  test("taper: 3 (the default): five jogs, lanes by the pins, DRC clean, less copper", async () => {
    const [off, r] = await Promise.all([render("TAPER-OFF"), render("TAPER-3")])
    expect(r.errors).toEqual([])
    expect(r.drc).toEqual([])
    const t = r.report!.bundles[0]!.taper!
    expect(t.group).toBe(3)
    expect(t.untapered).toBeUndefined()
    expect(t.jogs.map((j) => j.width)).toEqual([1, 3, 3, 3, 3])
    // Pin 1's lane runs beside pins 2 and 3 at its group slot (two lanes in), not 9.6 mm out.
    expect(outAtNextPin(r, 1)).toBeLessThan(2.5)
    expect(outAtNextPin(r, 4)).toBeLessThan(2.5)
    expect(r.report!.bundles[0]!.totalLength).toBeLessThan(off.report!.bundles[0]!.totalLength)
    // Lanes keep their pitch on straights; on a block's 45° jog neighbours are pitch/√2 apart.
    expect(minLaneGap(r)).toBeGreaterThan(0.6 / Math.SQRT2 - 1e-3)
  })

  test("taper: 1 steps out before every pin", async () => {
    const r = await render("TAPER-1")
    expect(r.errors).toEqual([])
    expect(r.drc).toEqual([])
    expect(r.report!.bundles[0]!.taper!.jogs.length).toBe(TAPER_N - 1)
    for (let k = 1; k < TAPER_N; k++) expect(outAtNextPin(r, k)).toBeLessThan(1.4)
  })

  test("a pad where a tapered lane would run: the lanes move off it and still taper, DRC clean", async () => {
    // A small pad of no bundle's net between pins 1 and 2, on pin 1's tapered lane as planned without it.
    const board = (phase: any) => {
      const b = taperBoard(phase)
      return { ...b, props: { ...b.props, children: [...[b.props.children].flat(), <chip key="x" name="X1" pcbX={-27.3} pcbY={PIN(1) + 1.27} footprint={<footprint><smtpad shape="rect" width="0.3mm" height="0.3mm" pcbX={0} pcbY={0} portHints={["pin1"]} /></footprint>} />] } }
    }
    const r = await renderWithLanes(board, taperBundles())
    expect(r.errors).toEqual([])
    expect(r.drc).toEqual([])
    expect(r.report!.bundles[0]!.taper!.jogs.length).toBeGreaterThanOrEqual(4)
  })

  test("taper must be false or a whole number", async () => {
    const r = await renderWithLanes(taperBoard, taperBundles({ taper: 1.5 }))
    expect(r.errors[0]?.message).toMatch(/^CONFIG_INVALID in bundle .*taper must be false or a whole number/)
  })
})

describe("taperCores", () => {
  // A straight trunk up x = 0; taps from the left (lat > 0) at a given pin pitch, lanes 0.6 mm apart.
  const setup = (pinPitch: number, n: number) => {
    const line = [{ x: 0, y: -1 }, { x: 0, y: n * pinPitch + 10 }]
    // Leftmost is the last to join: final offsets put tap i at slot n - 1 - i from the right (+ left).
    const taps: TaperTap[] = Array.from({ length: n }, (_, i) => ({
      name: `t${i}`, node: 0, s: 1 + i * pinPitch, lat: 5, segA: line[0]!, segB: line[1]!, T: { x: -5, y: i * pinPitch }, d: (i - (n - 1) / 2) * -0.6 + 0,
    }))
    const cores = new Map(taps.map((t) => [t.name, offsetPolyline(line, t.d)]))
    return { line, taps, cores }
  }
  test("a group's jog that doesn't fit between two pins is left out, and says which tap is in the way", () => {
    const { line, taps, cores } = setup(1.27, 6)
    const before = JSON.stringify([...cores])
    const r = taperCores({ group: 3, pitch: 0.6, lmin: 0.3, stubJog: 0.3, nodeLines: [line], parentOf: [-1], taps, fixed: [], cores })
    expect(r.jogs).toEqual([])
    expect(r.skipped).toEqual([{ node: 0, before: "t3", reason: "t2 taps too close before it" }])
    expect(JSON.stringify([...cores])).toBe(before)
  })
  test("at 2.54 mm the same group jogs: earlier lanes move toward the pads before it, then step out", () => {
    const { line, taps, cores } = setup(2.54, 6)
    const r = taperCores({ group: 3, pitch: 0.6, lmin: 0.3, stubJog: 0.3, nodeLines: [line], parentOf: [-1], taps, fixed: [], cores })
    expect(r.jogs).toEqual([{ node: 0, before: "t3", width: 3, moved: 3 }])
    const t0 = cores.get("t0")!
    // t0 runs 1.8 mm nearer the pads (+x is left of the trunk here... the pads are at -x) until the jog, then at its slot.
    expect(t0.length).toBe(4)
    expect(Math.abs(t0[1]!.x - t0[3]!.x)).toBeCloseTo(1.8, 6)
    expect(Math.abs(t0[2]!.y - t0[1]!.y)).toBeCloseTo(1.8, 6)
  })
})

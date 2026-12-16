import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { teeBoard, teeBundles, TEE_N, TEE_VIA_PATH } from "../examples/tee"
import { allFixtures } from "../examples/fixtures"
import { planTee } from "../src/tee"
import { renderWithLanes, type RenderResult } from "./fixtures/harness"
import type { Pt } from "../src/geometry"

setDefaultTimeout(30_000)

const cache = new Map<string, Promise<RenderResult>>()
const render = (id: string) => {
  if (!cache.has(id)) {
    const f = allFixtures.find((x) => x.id === id)!
    cache.set(id, renderWithLanes(f.board, f.bundles, f.options))
  }
  return cache.get(id)!
}
const wires = (t: any): Pt[] => t.route.filter((p: any) => p.route_type === "wire").map((p: any) => ({ x: p.x, y: p.y }))
const copper = (r: RenderResult) => r.traces.map(wires).reduce((s, pts) => s + pts.slice(1).reduce((a, q, i) => a + Math.hypot(q.x - pts[i]!.x, q.y - pts[i]!.y), 0), 0)
/** How far right of J1's pads any copper reaches where it crosses y = ±Y (beside the outer pins, off the trunk). */
const reachBeside = (r: RenderResult, Y = 8) => {
  let best = 0
  for (const pts of r.traces.map(wires))
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i]!, b = pts[i + 1]!
      if (a.x > 0 || b.x > 0) continue
      for (const y of [Y, -Y])
        if ((a.y - y) * (b.y - y) <= 0 && a.y !== b.y) best = Math.max(best, a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y) + 30 - 0.85)
    }
  return best
}

describe("T ends on a 16-pin header column (examples/tee.tsx)", () => {
  test("usual stubs: a V fan reaching far out beside the outer pins", async () => {
    const r = await render("TEE-OFF")
    expect(r.errors).toEqual([])
    expect(r.drc).toEqual([])
    expect(r.traces.length).toBe(TEE_N)
    expect(r.report!.bundles[0]!.tee).toBeUndefined()
    expect(reachBeside(r)).toBeGreaterThan(8)
  })

  test('tee: "start": the two middle pins run straight in, the arms hug the header, DRC clean', async () => {
    const [off, r] = await Promise.all([render("TEE-OFF"), render("TEE")])
    expect(r.errors).toEqual([])
    expect(r.drc).toEqual([])
    const tee = r.report!.bundles[0]!.tee!
    expect(tee.start).toEqual({ straight: ["source_trace_8", "source_trace_7"] })
    expect(reachBeside(r)).toBeLessThan(5)
    expect(copper(r)).toBeLessThan(copper(off) * 1.06)
  })

  test("tee: true makes both ends of a header-to-header bus T's", async () => {
    const r = await render("TEE-BOTH")
    expect(r.errors).toEqual([])
    expect(r.drc).toEqual([])
    const tee = r.report!.bundles[0]!.tee!
    expect(typeof tee.start).toBe("object")
    expect(typeof tee.end).toBe("object")
  })

  test("a bus with a via row away from its ends still gets T's at both ends", async () => {
    const r = await render("TEE-VIAS")
    expect(r.errors).toEqual([])
    expect(r.drc).toEqual([])
    expect(r.traces.length).toBe(TEE_N)
    const tee = r.report!.bundles[0]!.tee!
    expect(typeof tee.start).toBe("object")
    expect(typeof tee.end).toBe("object")
    expect(tee.fallback).toBeUndefined()
    const vias = r.traces.reduce((k, t: any) => k + t.route.filter((p: any) => p.route_type === "via").length, 0)
    expect(vias).toBe(2 * TEE_N)
  })

  test("a guide that starts too close to the pads keeps the usual stubs and says why", async () => {
    const r = await renderWithLanes(teeBoard("fine"), teeBundles("fine", { tee: "start", path: [{ x: -28.8, y: 0 }, { x: 27, y: 0 }] }))
    expect(r.errors).toEqual([])
    expect(r.drc).toEqual([])
    expect(r.report!.bundles[0]!.tee!.start).toMatch(/too close to the pads/)
  })

  test("tee must be true, false, start or end", async () => {
    const r = await renderWithLanes(teeBoard("fine"), teeBundles("fine", { tee: "middle" as any }))
    expect(r.errors[0]?.message).toMatch(/^CONFIG_INVALID in bundle .*tee must be true, false, "start" or "end"/)
  })
})

describe("planTee", () => {
  const lanes = (k: number, pitch: number, lane: number) =>
    Array.from({ length: k }, (_, i) => ({ name: `L${i}`, pad: { x: -2, y: (i - (k - 1) / 2) * pitch }, half: 0.85, core: { x: 0, y: (i - (k - 1) / 2) * lane } }))
  test("middle lanes straight, arms nested and ending on their lane offsets", () => {
    const t = planTee({ origin: { x: 0, y: 0 }, u: { x: 1, y: 0 }, pitch: 0.6, lmin: 0.3, lanes: lanes(6, 2.54, 0.6) })
    if (typeof t === "string") throw new Error(t)
    expect(t.straight.sort()).toEqual(["L2", "L3"])
    for (const [name, pts] of t.stubs) {
      const i = Number(name.slice(1))
      const end = pts[pts.length - 1]!
      expect(end.y).toBeCloseTo((i - 2.5) * 0.6, 6)
      expect(end.x).toBeCloseTo(t.join.get(name)!, 6)
      // Every step is square or 45°.
      for (let k = 1; k < pts.length; k++) {
        const dx = Math.abs(pts[k]!.x - pts[k - 1]!.x), dy = Math.abs(pts[k]!.y - pts[k - 1]!.y)
        expect(dx < 1e-9 || dy < 1e-9 || Math.abs(dx - dy) < 1e-9).toBe(true)
      }
    }
  })
  test("refuses pads that aren't in one row, or a start too close to them", () => {
    const ls = lanes(4, 2.54, 0.6)
    ls[0]!.pad = { x: -5, y: ls[0]!.pad.y }
    expect(planTee({ origin: { x: 0, y: 0 }, u: { x: 1, y: 0 }, pitch: 0.6, lmin: 0.3, lanes: ls })).toMatch(/one row/)
    expect(planTee({ origin: { x: -1, y: 0 }, u: { x: 1, y: 0 }, pitch: 0.6, lmin: 0.3, lanes: lanes(4, 2.54, 0.6) })).toMatch(/too close/)
  })
})

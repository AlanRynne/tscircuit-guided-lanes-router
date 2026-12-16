import { describe, expect, test } from "bun:test"
import { groupSections, placeSwapBlock, planSwapSections, type SwapSection } from "../src/swap"
import { solveGuidedLanes } from "../src"
import { dist, pointSegDist, segSegDist } from "../src/geometry"
import { renderBoard } from "./helpers/plan"

const perms = (n: number): number[][] => (n === 0 ? [[]] : perms(n - 1).flatMap((p) => Array.from({ length: n }, (_, i) => [...p.slice(0, i), n - 1, ...p.slice(i)])))

test("every permutation of 6 lanes: sections compose to the target, ceil(log2 r) of them, and no two lanes on one layer cross", () => {
  for (const target of perms(6)) {
    const secs = planSwapSections(target)
    let slot = target.map((_, i) => i)
    for (const s of secs) {
      expect(s.from).toEqual(slot)
      for (let a = 0; a < 6; a++)
        for (let b = a + 1; b < 6; b++) {
          const crosses = (s.from[a]! - s.from[b]!) * (s.to[a]! - s.to[b]!) < 0
          if (crosses) expect(s.under[a]).not.toBe(s.under[b])
        }
      slot = s.to
    }
    expect(slot).toEqual(target)
    expect(secs.length).toBeLessThanOrEqual(3)
  }
})

test("swap blocks lay out at a 1.27 mm pitch for a few orders", () => {
  for (const target of [[1, 0, 2, 3], [3, 1, 2, 0], [2, 3, 0, 1], [3, 2, 1, 0]]) {
    const blk = placeSwapBlock({ at: { x: 0, y: 0 }, dir: { x: 1, y: 0 }, slots: [0, 1.27, 2.54, 3.81], target, layer: "top", under: "bottom", width: 0.2, traceGap: 0.15, via: { pad: 0.6, hole: 0.3 }, clearance: { viaToVia: 0.1, holeToHole: 0.1, viaToTrace: 0.1 }, minSegment: 0.3 })
    blk.lanes.forEach((l, i) => expect(l.pts[l.pts.length - 1]!.y).toBeCloseTo(target[i]! * 1.27, 6))
  }
})

test("at a pitch tighter than two vias, lanes that both drop still settle (every order of 6 lanes)", () => {
  // Two lanes dropping side by side: the via rule and the trace rule must push the same lane, or they
  // leapfrog until the layout gives up (srj13 example-30 in the tscircuit-autorouter datasets).
  const slots = [0, 0.3, 0.6, 0.9, 1.2, 1.5]
  for (const target of perms(6)) {
    const blk = placeSwapBlock({ at: { x: 0, y: 0 }, dir: { x: 1, y: 0 }, slots, target, layer: "top", under: "bottom", width: 0.1, traceGap: 0.1, via: { pad: 0.3, hole: 0.2 }, clearance: { viaToVia: 0.1, holeToHole: 0.1, viaToTrace: 0.1 }, minSegment: 0.2 })
    blk.lanes.forEach((l, i) => expect(l.pts[l.pts.length - 1]!.y).toBeCloseTo(slots[target[i]!]!, 6))
  }
})

test("bend skew follows lanes through a swap: two opposite bends cancel, unless the lanes trade slots between them", async () => {
  const { bendSkews } = await import("../src/skew")
  const { offsetPolyline } = await import("../src")
  const centerline = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 20, y: 10 }]
  const offsets = [-0.5, 0.5]
  const cores = offsets.map((d) => offsetPolyline(centerline, d))
  const plain = bendSkews(centerline, cores, offsets)
  expect(plain[1]!.cumulative).toBeCloseTo(0, 9)
  // Lanes trade slots after the first bend: the second bend's gain goes to the other lane, so the skews add.
  const swapped = bendSkews(centerline, cores, offsets, (k) => (k >= 2 ? [1, 0] : [0, 1]))
  expect(swapped[1]!.cumulative).toBeCloseTo(2 * plain[0]!.skew, 9)
})

describe("groupSections (guard lanes stay put)", () => {
  const apply = (secs: SwapSection[], n: number) => {
    let slot = Array.from({ length: n }, (_, i) => i)
    for (const s of secs) {
      expect(s.from).toEqual(slot)
      slot = s.to
    }
    return slot
  }
  test("each group sorts on its own; fixed slots never move or cross under", () => {
    // G S S S S G S S S S G, both groups reversed.
    const fixed = [true, false, false, false, false, true, false, false, false, false, true]
    const target = [0, 4, 3, 2, 1, 5, 9, 8, 7, 6, 10]
    const secs = groupSections(target, fixed)
    expect(apply(secs, 11)).toEqual(target)
    for (const s of secs) for (const k of [0, 5, 10]) expect([s.from[k], s.to[k], s.under[k]]).toEqual([k, k, false])
    // No lane moves past a fixed slot within a section.
    for (const s of secs) s.from.forEach((f, id) => [0, 5, 10].forEach((g) => expect(Math.sign(f - g)).toBe(Math.sign(s.to[id]! - g) || Math.sign(f - g))))
  })
  test("a group that needs fewer sections holds still; a lane leaving its group throws", () => {
    const fixed = [false, false, true, false, false, false, false]
    const target = [1, 0, 2, 6, 5, 4, 3]
    const secs = groupSections(target, fixed)
    expect(apply(secs, 7)).toEqual(target)
    expect(() => groupSections([2, 1, 0], [false, true, false])).toThrow()
  })
})

describe("swap blocks on a pitch under the via-to-trace gap (srj18 sample002 B1 at 0.25 mm)", () => {
  // A via sits on its lane's slot, so at 0.25 mm a neighbour always passes it 0.25 mm away, under the
  // 0.3 mm via-to-trace gap: no timing works, and the layout used to spin until it gave up. The block now
  // spreads its slots with 45° fans either side.
  const opts = { at: { x: 0, y: 0 }, dir: { x: 1, y: 0 }, layer: "bottom", under: "top", width: 0.1, traceGap: 0.1, via: { pad: 0.3, hole: 0.2 }, clearance: { viaToVia: 0.1, holeToHole: 0.1, viaToTrace: 0.1 }, minSegment: 0.2 }
  test("every order of 2 to 5 lanes lays out, ends in its slots, and keeps every gap", () => {
    for (const N of [2, 3, 4, 5]) {
      const slots = Array.from({ length: N }, (_, i) => -0.875 + i * 0.25)
      for (const target of perms(N)) {
        if (target.every((t, i) => t === i)) continue
        const L = placeSwapBlock({ ...opts, slots, target }).lanes
        L.forEach((l, i) => {
          expect(l.pts[0]!.y).toBeCloseTo(slots[i]!, 6)
          expect(l.pts[l.pts.length - 1]!.y).toBeCloseTo(slots[target[i]!]!, 6)
          for (let k = 1; k < l.pts.length; k++) expect(dist(l.pts[k - 1]!, l.pts[k]!)).toBeGreaterThan(0.2 - 1e-9)
        })
        for (let i = 0; i < N; i++)
          for (let k = 0; k < N; k++) {
            if (i === k) continue
            for (const v of L[i]!.vias) {
              const V = L[i]!.pts[v]!
              for (let s = 1; s < L[k]!.pts.length; s++) expect(pointSegDist(V, L[k]!.pts[s - 1]!, L[k]!.pts[s]!)).toBeGreaterThan(0.3 - 1e-7)
              for (const v2 of L[k]!.vias) expect(dist(V, L[k]!.pts[v2]!)).toBeGreaterThan(0.4 - 1e-7)
            }
            if (k > i)
              for (let a = 1; a < L[i]!.pts.length; a++)
                for (let b = 1; b < L[k]!.pts.length; b++)
                  if (L[i]!.layers[a - 1] === L[k]!.layers[b - 1]) expect(segSegDist(L[i]!.pts[a - 1]!, L[i]!.pts[a]!, L[k]!.pts[b - 1]!, L[k]!.pts[b]!)).toBeGreaterThan(0.2 - 1e-7)
          }
      }
    }
  })

  test("a reversed 0.25 mm bus routes with the spread block instead of an internal error", () => {
    const names = ["a", "b", "c", "d"]
    const srj = renderBoard({ starts: names.map((name, i) => ({ name, at: [-30, (1.5 - i) * 1.27] as [number, number] })), endOrder: { BUS: [...names].reverse() } })
    ;(srj as any).minViaDiameter = 0.3
    srj.buses![0]!.traceWidth = 0.1
    const { report } = solveGuidedLanes(srj, { bundles: [{ bus: "BUS", path: [{ x: -27, y: 0 }, { x: 27, y: 0 }], pcbTraceSpacing: "0.25mm", maxUncoupled: "30mm" }] })
    expect(report.bundles[0]!.swaps!.length).toBe(1)
  })
})

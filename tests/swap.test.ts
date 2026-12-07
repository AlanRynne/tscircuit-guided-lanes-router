import { expect, test } from "bun:test"
import { placeSwapBlock, planSwapSections } from "../src/swap"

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

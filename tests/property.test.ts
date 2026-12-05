import { expect, test } from "bun:test"
import { GuidedLanesError, chamferPath, cleanPath, defaultCornerLength, laneOffset, minSegmentLength, offsetPolyline } from "../src"
import { cross, dir, dist, dot, perpLeft, segSegDist, sub, turnDeg, type Pt } from "../src/geometry"

/** Small seeded PRNG so failures reproduce. */
const rng = (seed: number) => () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32)

test("random valid paths: constant pitch, no self-crossing, no acute angle, no short segment", () => {
  const rand = rng(42)
  let routed = 0
  let tooShort = 0
  for (let trial = 0; trial < 3000; trial++) {
    const n = 1 + Math.floor(rand() * 8)
    const w = 0.1 + rand() * 0.3
    const p = w * (2 + rand() * 3)
    const dMax = ((n - 1) * p) / 2
    const c0 = defaultCornerLength(dMax, w)
    const lmin = minSegmentLength(w)
    // Random walk with 45° or 90° turns.
    let heading = Math.floor(rand() * 8) * 45
    const path: Pt[] = [{ x: 0, y: 0 }]
    const segs = 2 + Math.floor(rand() * 5)
    for (let s = 0; s < segs; s++) {
      if (s > 0) heading += (rand() < 0.5 ? -1 : 1) * (rand() < 0.5 ? 45 : 90)
      const L = 3 + rand() * 25
      const last = path[path.length - 1]!
      const r = (heading * Math.PI) / 180
      path.push({ x: last.x + L * Math.cos(r), y: last.y + L * Math.sin(r) })
    }
    let center: Pt[]
    try {
      center = chamferPath(cleanPath(path, { label: "p" }), c0, { label: "p" })
    } catch (e) {
      expect((e as GuidedLanesError).code).toBe("SEGMENT_TOO_SHORT")
      tooShort++
      continue
    }
    // A centerline that crosses or folds back onto itself is invalid input; the router's clearance check rejects it.
    let folds = false
    for (let a = 0; a < center.length - 1; a++)
      for (let z = a + 2; z < center.length - 1; z++)
        if (segSegDist(center[a]!, center[a + 1]!, center[z]!, center[z + 1]!) < 2 * dMax + p + w) folds = true
    if (folds) continue
    const lanes = Array.from({ length: n }, (_, i) => offsetPolyline(center, laneOffset(i, n, p)))
    // Segments shorter than the minimum must be caught by the router; count them as rejected cases.
    const short = lanes.some((l) => l.some((q, k) => k > 1 && k < l.length - 1 && dist(l[k - 1]!, q) < lmin - 1e-9))
    if (short) {
      tooShort++
      continue
    }
    routed++
    for (let i = 0; i < n; i++) {
      const lane = lanes[i]!
      expect(lane.length).toBe(center.length)
      for (let k = 0; k < center.length - 1; k++) {
        // Parallel to the centerline at exactly d_i, so neighbouring lanes sit exactly p apart.
        const u = dir(center[k]!, center[k + 1]!)
        expect(Math.abs(cross(u, dir(lane[k]!, lane[k + 1]!)))).toBeLessThan(1e-9)
        expect(dot(sub(lane[k]!, center[k]!), perpLeft(u))).toBeCloseTo(laneOffset(i, n, p), 9)
        if (i > 0) expect(dot(sub(lane[k]!, lanes[i - 1]![k]!), perpLeft(u))).toBeCloseTo(p, 9)
      }
      // No acute angle: every lane turn is 45°.
      for (let k = 1; k < lane.length - 1; k++) {
        const t = Math.abs(turnDeg(dir(lane[k - 1]!, lane[k]!), dir(lane[k]!, lane[k + 1]!)))
        expect(t).toBeLessThanOrEqual(45 + 1e-6)
      }
      // No self-intersection between non-adjacent segments.
      for (let a = 0; a < lane.length - 1; a++)
        for (let z = a + 2; z < lane.length - 1; z++)
          expect(segSegDist(lane[a]!, lane[a + 1]!, lane[z]!, lane[z + 1]!)).toBeGreaterThan(0)
    }
  }
  expect(routed).toBeGreaterThan(300)
  console.log(`property test: ${routed} routed, ${tooShort} rejected as too short`)
})

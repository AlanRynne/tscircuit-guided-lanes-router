import { describe, expect, test } from "bun:test"
import {
  BUMP_GAIN,
  chamferPath,
  cleanPath,
  defaultCornerLength,
  laneOffset,
  minSegmentLength,
  offsetPolyline,
  orderAtEnd,
  parseLength,
  parseSpacing,
  planBumps,
} from "../src"
import { TAN_22_5, dist, polylineLength, removeSlivers } from "../src/geometry"

const b = { label: "test" }
const close = (a: number, e: number, tol = 1e-9) => expect(Math.abs(a - e)).toBeLessThan(tol)

describe("units", () => {
  test("lengths", () => {
    expect(parseLength("4mm")).toBe(4)
    close(parseLength("25mil"), 0.635)
    expect(parseLength(0.2)).toBe(0.2)
    expect(parseLength("1in")).toBe(25.4)
    expect(() => parseLength("4 parsecs")).toThrow()
  })
  test("width multiples", () => {
    close(parseSpacing("3w", 0.2), 0.6)
    expect(parseSpacing("0.5mm", 0.2)).toBe(0.5)
  })
})

describe("lane offsets", () => {
  test("bundle is centred on the path for odd and even counts", () => {
    for (const n of [1, 2, 3, 8]) {
      const d = Array.from({ length: n }, (_, i) => laneOffset(i, n, 0.6))
      close(d.reduce((s, x) => s + x, 0), 0)
      for (let i = 1; i < n; i++) close(d[i]! - d[i - 1]!, 0.6)
    }
    expect(laneOffset(0, 8, 0.6)).toBeCloseTo(-2.1, 12)
  })
  test("straight lanes keep the exact pitch", () => {
    const c = [{ x: 0, y: 0 }, { x: 10, y: 0 }]
    const a = offsetPolyline(c, 0.3)
    const z = offsetPolyline(c, -0.3)
    close(dist(a[0]!, z[0]!), 0.6)
    close(dist(a[1]!, z[1]!), 0.6)
  })
})

describe("length at bends", () => {
  test("a 45° turn changes a lane's length by 2·d·tan(22.5°) ≈ 0.83·d", () => {
    const c = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 10 }]
    const L = polylineLength(c)
    for (const d of [0.3, 1, 2.1]) {
      close(L - polylineLength(offsetPolyline(c, d)), 2 * d * TAN_22_5) // inside of a left turn
      close(polylineLength(offsetPolyline(c, -d)) - L, 2 * d * TAN_22_5)
    }
    close(2 * TAN_22_5, 0.8284271247, 1e-9)
  })
  test("a chamfered 90° bend changes a lane's length by 4·d·tan(22.5°) ≈ 1.66·d", () => {
    const path = cleanPath([{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }], b)
    const c = chamferPath(path, 3, b)
    const L = polylineLength(c)
    for (const d of [0.3, 1]) close(L - polylineLength(offsetPolyline(c, d)), 4 * d * TAN_22_5, 1e-9)
  })
  test("corner cut at offset d is c0 − 2·d·tan(22.5°)", () => {
    const c = chamferPath(cleanPath([{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }], b), 3, b)
    for (const d of [-1, 0, 0.5, 1]) {
      const lane = offsetPolyline(c, d)
      close(dist(lane[1]!, lane[2]!), 3 - 2 * d * TAN_22_5)
    }
  })
  test("default corner keeps the innermost cut at the minimum segment", () => {
    const w = 0.2
    const dMax = 2.1
    const c0 = defaultCornerLength(dMax, w)
    close(c0 - 2 * TAN_22_5 * dMax, minSegmentLength(w))
    expect(minSegmentLength(0.1)).toBe(0.2)
    close(minSegmentLength(0.25), 0.375)
  })
})

describe("path cleanup", () => {
  test("duplicate and collinear points are removed", () => {
    const p = cleanPath([{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 5, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 0 }, { x: 15, y: 5 }], b)
    expect(p).toEqual([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 15, y: 5 }])
  })
  test("a 30° segment is refused", () => {
    expect(() => cleanPath([{ x: 0, y: 0 }, { x: 10, y: 10 * Math.tan(Math.PI / 6) }], b)).toThrow(/UNSUPPORTED_ANGLE/)
  })
  test("a 135° turn is refused", () => {
    expect(() => cleanPath([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }], b)).toThrow(/UNSUPPORTED_ANGLE/)
  })
})

describe("lane order", () => {
  const S = { x: 0, y: 0 }
  const u = { x: 1, y: 0 }
  test("sorted across the path", () => {
    expect(orderAtEnd([{ key: "a", pos: { x: -2, y: 1 } }, { key: "b", pos: { x: -2, y: -1 } }], S, u)).toEqual(["b", "a"])
  })
  test("a second row is ordered so nested stubs don't cross", () => {
    // Pads beside the path on its left: the lane farthest from them takes the pad farthest back.
    const pads = [0, 1, 2].map((k) => ({ key: `p${k}`, pos: { x: -5 + 2.54 * k, y: 4 } }))
    expect(orderAtEnd(pads, S, u)).toEqual(["p0", "p1", "p2"])
    const right = [0, 1, 2].map((k) => ({ key: `p${k}`, pos: { x: -5 + 2.54 * k, y: -4 } }))
    expect(orderAtEnd(right, S, u)).toEqual(["p2", "p1", "p0"])
  })
})

describe("correction bumps", () => {
  test("each bump adds 2h(√2 − 1) ≈ 0.83·h", () => close(BUMP_GAIN, 0.8284271247, 1e-9))
  test("plans land strictly inside the limit", () => {
    const plan = planBumps(0.66, 0.127, 0.25, 0.15, 0.4)!
    expect(plan).not.toBeNull()
    expect(plan.height).toBeLessThanOrEqual(0.3 + 1e-12)
    expect(Math.abs(0.66 - plan.count * BUMP_GAIN * plan.height)).toBeLessThan(0.127)
    expect(plan.top).toBeGreaterThanOrEqual(3 * 0.25)
  })
})

describe("removeSlivers", () => {
  test("drops a µm jog but keeps both ends", () => {
    const pts = [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5.005, y: 0.005 }, { x: 10, y: 0.005 }]
    const out = removeSlivers(pts)
    expect(out[0]).toEqual(pts[0]!)
    expect(out[out.length - 1]).toEqual(pts[3]!)
    expect(out.length).toBe(2)
  })
  test("keeps real bends", () => {
    const pts = [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 6, y: 1 }, { x: 10, y: 1 }]
    expect(removeSlivers(pts)).toEqual(pts)
  })
})

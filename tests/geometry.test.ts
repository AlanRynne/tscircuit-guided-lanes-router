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
import { TAN_22_5, arcCorners, dir, dist, isArcChord, isMultipleOf45, polylineLength, removeSlivers, turnDeg } from "../src/geometry"
import { buildStub, innerCutFactor } from "../src/router"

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

describe("any-angle and arc corners", () => {
  const deg = (a: number) => ({ x: Math.cos((a * Math.PI) / 180), y: Math.sin((a * Math.PI) / 180) })
  const at = (p: { x: number; y: number }, d: { x: number; y: number }, k: number) => ({ x: p.x + d.x * k, y: p.y + d.y * k })
  test("any-angle accepts a 30° segment and still refuses a turn over 90°", () => {
    expect(cleanPath([{ x: 0, y: 0 }, at({ x: 0, y: 0 }, deg(30), 10)], b, "any-angle").length).toBe(2)
    expect(() => cleanPath([{ x: 0, y: 0 }, { x: 10, y: 0 }, at({ x: 10, y: 0 }, deg(120), 10)], b, "any-angle")).toThrow(/UNSUPPORTED_ANGLE/)
  })
  test("a 60° turn is cut into two 30° turns; the cut at offset d is c0 − 2·d·tan(15°)", () => {
    const c = chamferPath(cleanPath([{ x: 0, y: 0 }, { x: 20, y: 0 }, at({ x: 20, y: 0 }, deg(60), 20)], b, "any-angle"), 3, b)
    expect(c.length).toBe(4)
    close(turnDeg(dir(c[0]!, c[1]!), dir(c[1]!, c[2]!)), 30)
    close(innerCutFactor(60), 2 * Math.tan(Math.PI / 12))
    for (const d of [-1, 0, 0.5, 1]) close(dist(offsetPolyline(c, d)[1]!, offsetPolyline(c, d)[2]!), 3 - d * innerCutFactor(60))
  })
  test("turns of 45° or less stay sharp, on any angle", () => {
    const p = cleanPath([{ x: 0, y: 0 }, { x: 20, y: 0 }, at({ x: 20, y: 0 }, deg(40), 20)], b, "any-angle")
    expect(chamferPath(p, 3, b)).toEqual(p)
  })
  test("arc corners: chords within the chord error of every lane's arc, tangent at both ends", () => {
    const path = [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }]
    const R = 2
    const dMax = 1
    const { pts, arcs, used } = arcCorners(path, R, R + dMax, 0.01)
    expect(arcs.length).toBe(1)
    const arc = arcs[0]!
    close(arc.center.x, 18)
    close(arc.center.y, 2)
    close(used[0]!, R)
    close(used[1]!, R)
    const delta = Math.abs(arc.sweep) / arc.n
    expect((R + dMax) * (1 - Math.cos(delta / 2))).toBeLessThanOrEqual(0.01 + 1e-12)
    expect(pts.length).toBe(arc.n + 3)
    for (const d of [-1, 0, 1]) {
      const lane = offsetPolyline(pts, d)
      // Every chord of every lane is recognised; the straights are not.
      for (let i = 1; i < lane.length - 2; i++) expect(isArcChord(lane[i]!, lane[i + 1]!, arcs, dMax)).toBe(true)
      expect(isArcChord(lane[0]!, lane[1]!, arcs, dMax)).toBe(false)
      expect(isArcChord(lane[lane.length - 2]!, lane[lane.length - 1]!, arcs, dMax)).toBe(false)
      // Each chord sits square to its radius at R·cos(δ/2) − d: lanes stay exactly |d| apart.
      for (let i = 1; i < lane.length - 2; i++) {
        const u = dir(lane[i]!, lane[i + 1]!)
        const rel = { x: lane[i]!.x - arc.center.x, y: lane[i]!.y - arc.center.y }
        close(Math.abs(rel.x * u.y - rel.y * u.x), R * Math.cos(delta / 2) - d, 1e-9)
      }
    }
  })
  test("any-angle stubs: leave along the pad's axis, then one 45° jog onto the lane", () => {
    const u = deg(30)
    const S = { x: 0, y: 0 }
    // A pad below the lane line, left square to the path (a tap) and along the 45° grid (a header).
    for (const e of [deg(120), { x: 1, y: 0 }, deg(30)]) {
      const Q = { x: -3, y: -2 }
      const st = buildStub(Q, e, S, u, 0.5, b, "test")
      const J = st.pts[st.pts.length - 1]!
      close(J.x * u.y - J.y * u.x, 0, 1e-9) // J is on the lane line
      const last = dir(st.pts[st.pts.length - 2]!, J)
      const t = Math.abs(turnDeg(last, u))
      expect(t < 1e-6 || Math.abs(t - 45) < 1e-6 || st.pts.length === 2).toBe(true)
    }
    // 45° paths are unchanged: an exit square to a 45° lane jogs exactly as before.
    const st = buildStub({ x: 0, y: -2 }, { x: 0, y: 1 }, { x: 0, y: 0 }, { x: 1, y: 0 }, 0.5, b, "test")
    expect(isMultipleOf45(dir(st.pts[1]!, st.pts[2]!))).toBe(true)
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

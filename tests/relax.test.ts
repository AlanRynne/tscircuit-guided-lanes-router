import { describe, expect, test } from "bun:test"
import { cleanPath, relaxTree, type RelaxInput, type RelaxObstacle, type RelaxPt } from "../src"
import { cross, dist, polylineLength, segShapeDist, sub, type Pt, type RectShape } from "../src/geometry"

const b = { label: "relax" }
const rect = (x: number, y: number, w: number, h: number, clearance = 0.1): RelaxObstacle => ({
  shape: { center: { x, y }, width: w, height: h },
  clearance,
  layers: ["top"],
})
const pts = (...xy: [number, number][]): RelaxPt[] => xy.map(([x, y]) => ({ x, y }))

const base = (path: RelaxPt[], obstacles: RelaxObstacle[] = [], over: Partial<RelaxInput> = {}): RelaxInput => ({
  path,
  branches: [],
  pinned: [path[0]!, path[path.length - 1]!],
  halfWidth: () => 0.5,
  obstacles,
  boardEdge: 0.2,
  geometry: "45",
  minSegment: 0.3,
  ...over,
})

const winding = (loop: Pt[], p: Pt) => {
  let w = 0
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i]!
    const c = loop[(i + 1) % loop.length]!
    const s = cross(sub(c, a), sub(p, a))
    if (a.y <= p.y) {
      if (c.y > p.y && s > 0) w++
    } else if (c.y <= p.y && s < 0) w--
  }
  return w
}

/** Every property the brief asks of a relaxed line. */
const expectGood = (input: RelaxInput, out: RelaxPt[], before: RelaxPt[], hw = 0.5) => {
  expect(polylineLength(out)).toBeLessThanOrEqual(polylineLength(before) + 1e-9)
  expect(out[0]).toEqual(before[0]!)
  if (input.geometry === "45") {
    // cleanPath accepts it, and changes nothing but pinned points on a straight run.
    const kept = out.filter((p, i) => i === 0 || i === out.length - 1 || !input.pinned.some((q) => dist(p, q) < 1e-9))
    expect(cleanPath(out, b)).toEqual(cleanPath(kept, b))
    if (kept.length === out.length) expect(cleanPath(out, b)).toHaveLength(out.length)
  }
  for (const o of input.obstacles) {
    // Same side: the loop input + reversed output holds no obstacle.
    expect(winding([...before, ...[...out].reverse()], o.shape.center)).toBe(0)
    for (let s = 0; s < out.length - 1; s++)
      expect(segShapeDist(out[s]!, out[s + 1]!, o.shape)).toBeGreaterThanOrEqual(hw + o.clearance - 1e-9)
  }
}

describe("relaxTree", () => {
  test("a straight unobstructed path comes back unchanged", () => {
    const path = pts([0, 0], [20, 0])
    const r = relaxTree(base(path))
    expect(r.path).toEqual(path)
    expect(r.lengthAfter).toBe(r.lengthBefore)
  })

  test("a straight path with a mid point and a nearby obstacle stays put", () => {
    const path = pts([0, 0], [10, 0], [20, 0])
    const r = relaxTree(base(path, [rect(10, 3, 4, 2)], { pinned: [path[0]!, path[1]!, path[2]!] }))
    expect(r.path).toEqual(path)
  })

  test("a detour over an obstacle is pulled tight on the same side", () => {
    const path = pts([0, 0], [0, 10], [30, 10], [30, 0])
    const input = base(path, [rect(15, 2, 4, 4)])
    const r = relaxTree(input)
    expect(r.lengthAfter).toBeLessThan(r.lengthBefore - 5)
    expectGood(input, r.path, path)
    // The ends leave in their original directions.
    expect(r.path[1]!.x).toBeCloseTo(0, 9)
    expect(r.path[r.path.length - 2]!.x).toBeCloseTo(30, 9)
    // Still above the obstacle: not pulled through it.
    expect(Math.max(...r.path.map((p) => p.y))).toBeGreaterThan(4 + 0.6 - 1e-9)
  })

  test("a detour under an obstacle stays under it", () => {
    // The obstacle sits above the straight line; the input dips below it and must not jump over.
    const path = pts([0, 0], [10, 0], [15, -5], [25, -5], [30, 0], [40, 0])
    const input = base(path, [rect(20, -1, 3, 3)])
    const r = relaxTree(input)
    expectGood(input, r.path, path)
    expect(r.lengthAfter).toBeLessThan(r.lengthBefore)
  })

  test("pinned points don't move", () => {
    const path = pts([0, 0], [0, 10], [15, 10], [30, 10], [30, 0])
    const pinned = [path[0]!, path[2]!, path[4]!]
    const input = base(path, [], { pinned })
    const r = relaxTree(input)
    for (const p of pinned) expect(r.path.some((q) => dist(p, q) < 1e-9)).toBe(true)
    expectGood(input, r.path, path)
  })

  test("any-angle keeps relaxed angles and is shorter", () => {
    const path = pts([0, 0], [0, 10], [30, 10], [30, 0])
    const input = base(path, [rect(15, 2, 4, 4)], { geometry: "any-angle" })
    const r = relaxTree(input)
    expect(r.lengthAfter).toBeLessThan(r.lengthBefore - 8)
    expectGood(input, r.path, path)
  })

  test("a guide stiffness holds the line nearer the drawn guide", () => {
    const path = pts([0, 0], [0, 10], [30, 10], [30, 0])
    const guide = { path, branches: [], stiffness: 0 }
    const free = relaxTree(base(path, [], { geometry: "any-angle", guide }))
    const stiff = relaxTree(base(path, [], { geometry: "any-angle", guide: { ...guide, stiffness: 2 } }))
    expect(stiff.lengthAfter).toBeGreaterThan(free.lengthAfter + 1)
    expect(stiff.lengthAfter).toBeLessThanOrEqual(stiff.lengthBefore + 1e-9)
  })

  test("a branch follows its trunk and keeps meeting it", () => {
    const path = pts([0, 0], [10, 0], [10, 5], [30, 5], [30, 0], [40, 0])
    const branch = pts([20, 20], [20, 5])
    const input = base(path, [], { branches: [branch], pinned: [path[0]!, path[5]!, branch[0]!] })
    const r = relaxTree(input)
    expect(r.path).toEqual(pts([0, 0], [40, 0]))
    const end = r.branches[0]![r.branches[0]!.length - 1]!
    expect(end.y).toBeCloseTo(0, 9)
    expect(r.branches[0]![0]).toEqual(branch[0]!)
    expect(cleanPath(r.branches[0]!, b).length).toBeGreaterThanOrEqual(2)
    // Total never rises (the branch grew by what the trunk lost, at most).
    expect(r.lengthAfter).toBeLessThanOrEqual(r.lengthBefore + 1e-9)
  })

  test("the board edge holds the envelope in", () => {
    const path = pts([2, 2], [2, 12], [28, 12], [28, 2])
    const outline = pts([0, 0], [30, 0], [30, 14], [0, 14])
    const input = base(path, [rect(15, 4, 4, 6)], { outline })
    const r = relaxTree(input)
    expectGood(input, r.path, path)
    for (const p of r.path) expect(p.y).toBeLessThanOrEqual(14 - 0.7 + 1e-9)
  })

  test("layers: an obstacle on another layer doesn't block", () => {
    const path = pts([0, 0], [0, 10], [30, 10], [30, 0]).map((p) => ({ ...p, layer: "top" }))
    const bottom: RelaxObstacle = { ...rect(15, 5, 4, 20), layers: ["bottom"] }
    const r = relaxTree(base(path, [bottom]))
    expect(r.lengthAfter).toBeLessThan(r.lengthBefore - 15)
    expect(r.path.every((p) => p.layer === "top")).toBe(true)
  })

  test("same input, same output", () => {
    const path = pts([0, 0], [0, 10], [30, 10], [30, 0])
    const input = base(path, [rect(15, 2, 4, 4), rect(8, 6, 2, 2)])
    expect(relaxTree(input)).toEqual(relaxTree(input))
  })
})

/* ------------------------------------------------------------------ */
/* Randomised: octilinear walks among random rectangles               */
/* ------------------------------------------------------------------ */

const rng = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0
  return seed / 2 ** 32
}

const DIRS: Pt[] = [
  { x: 1, y: 0 },
  { x: Math.SQRT1_2, y: Math.SQRT1_2 },
  { x: 0, y: 1 },
  { x: Math.SQRT1_2, y: -Math.SQRT1_2 },
  { x: 0, y: -1 },
]

describe("relaxTree, randomised", () => {
  test("never longer, same side, clear, cleanPath-valid", () => {
    let relaxedSome = 0
    let cases = 0
    for (let seed = 1; cases < 40 && seed < 400; seed++) {
      const r = rng(seed)
      // A walk to the right in 45° steps, turns of at most 90°.
      const path: RelaxPt[] = [{ x: 0, y: 0 }]
      let d = 0
      for (let k = 0; k < 6; k++) {
        const nd = Math.max(0, Math.min(4, d + Math.floor(r() * 5) - 2))
        d = Math.abs(nd - d) > 2 ? d : nd
        const len = 2 + r() * 8
        const p = path[path.length - 1]!
        path.push({ x: p.x + DIRS[d]!.x * len, y: p.y + DIRS[d]!.y * len })
      }
      let clean: RelaxPt[]
      try {
        clean = cleanPath(path, b)
      } catch {
        continue
      }
      const obstacles: RelaxObstacle[] = []
      for (let k = 0; k < 8; k++) {
        const o = rect(-5 + r() * 50, -20 + r() * 40, 0.5 + r() * 4, 0.5 + r() * 4)
        if (clean.every((_, s) => s === clean.length - 1 || segShapeDist(clean[s]!, clean[s + 1]!, o.shape as RectShape) >= 0.6 + 0.3))
          obstacles.push(o)
      }
      cases++
      const input = base(clean, obstacles)
      const out = relaxTree(input)
      expectGood(input, out.path, clean)
      expect(out.path[out.path.length - 1]).toEqual(clean[clean.length - 1]!)
      expect(relaxTree(input)).toEqual(out)
      if (out.lengthAfter < out.lengthBefore - 1e-6) relaxedSome++
      const anyAngle = { ...input, geometry: "any-angle" as const }
      expectGood(anyAngle, relaxTree(anyAngle).path, clean)
    }
    expect(cases).toBe(40)
    expect(relaxedSome).toBeGreaterThan(20)
  })
})

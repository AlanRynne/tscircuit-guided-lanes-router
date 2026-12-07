import { describe, expect, test } from "bun:test"
import { buildLineLayers } from "../src/line-layers"
import { layerChanges } from "../src/viarow"

const fail = (bi: number, a: string, p: string): never => {
  throw new Error(`branch ${bi} arrives on ${a}, parent ${p}`)
}

describe("LineLayers", () => {
  // Trunk along x from 0 to 30, changing to bottom at x = 10. Branch 0 comes down from (20, 10) to (20, 0).
  const trunkRaw = [{ x: 0, y: 0 }, { x: 10, y: 0, layer: "bottom" }, { x: 30, y: 0 }]
  const trunk = trunkRaw.map(({ x, y }) => ({ x, y }))
  const trunkChanges = layerChanges(trunkRaw, "top").changes

  test("the trunk changes layer past its change point, not at it", () => {
    const L = buildLineLayers({ layer: "top", nodeLines: [trunk], parentOf: [-1], trunkChanges, rawBranches: [], mismatch: fail })
    expect(L.at(0, 5)).toBe("top")
    expect(L.at(0, 10)).toBe("top")
    expect(L.at(0, 10.1)).toBe("bottom")
    expect(L.changes()).toHaveLength(1)
  })

  test("a branch that names no layer runs on its parent's layer where it merges", () => {
    const branch = [{ x: 20, y: 10 }, { x: 20, y: 0 }]
    const L = buildLineLayers({ layer: "top", nodeLines: [trunk, branch], parentOf: [-1, 0], trunkChanges, rawBranches: [branch], mismatch: fail })
    expect(L.base(1)).toBe("bottom")
    expect(L.at(1, 5)).toBe("bottom")
  })

  test("a branch that starts on another layer changes before it merges, or is refused", () => {
    const ok = [{ x: 20, y: 10, layer: "top" }, { x: 20, y: 5, layer: "bottom" }, { x: 20, y: 0 }]
    const L = buildLineLayers({ layer: "top", nodeLines: [trunk, ok], parentOf: [-1, 0], trunkChanges, rawBranches: [ok], mismatch: fail })
    expect(L.base(1)).toBe("top")
    expect(L.at(1, 6)).toBe("bottom")
    const bad = [{ x: 20, y: 10, layer: "top" }, { x: 20, y: 0 }]
    expect(() => buildLineLayers({ layer: "top", nodeLines: [trunk, bad], parentOf: [-1, 0], trunkChanges, rawBranches: [bad], mismatch: fail })).toThrow("branch 0 arrives on top, parent bottom")
  })
})

import { describe, expect, test } from "bun:test"
import { GuidedLanesError, solveGuidedLanes, type BundleConfig, type SimpleRouteJsonInput } from "../src"
import { shiftEnd, snapCandidates } from "../src/snap"

// Four lanes between two pad rows at 1.27 mm, routed at the pads' own pitch: a guide on the pads' centre
// meets every pad square; one 0.05 mm off needs 0.07 mm jogs, under the minimum segment.
function board(): SimpleRouteJsonInput {
  let port = 0
  const obstacles: SimpleRouteJsonInput["obstacles"] = []
  const connections = [0, 1, 2, 3].map((k) => ({
    name: `c${k}`,
    nominalTraceWidth: 0.15,
    pointsToConnect: ([[-30, (k - 1.5) * 1.27], [30, (k - 1.5) * 1.27]] as [number, number][]).map(([x, y]) => {
      const id = `pcb_port_${port++}`
      obstacles.push({ type: "rect", layers: ["top"], center: { x, y }, width: 1.5, height: 0.6, connectedTo: [`c${k}`], circuitJsonMetadata: { pcb_port_id: id } })
      return { x, y, layer: "top", pcb_port_id: id }
    }),
  }))
  return {
    layerCount: 2,
    minTraceWidth: 0.15,
    minTraceToPadEdgeClearance: 0.15,
    obstacles,
    connections,
    bounds: { minX: -40, maxX: 40, minY: -20, maxY: 20 },
    buses: [{ busId: "BUS", name: "BUS", connectionNames: connections.map((c) => c.name), traceWidth: 0.2 }],
  }
}
const solve = (bundle: BundleConfig) => solveGuidedLanes(board(), { bundles: [{ relax: false, pcbTraceSpacing: "1.27mm", ...bundle }] })
const codeOf = (fn: () => unknown) => {
  try {
    fn()
  } catch (e) {
    return (e as GuidedLanesError).code
  }
  return "no error"
}

describe("snap: a guide end a hair off its pads", () => {
  test("a straight guide 0.05 mm off routes, snapped onto the pads; snap: false still refuses", () => {
    const path = [{ x: -25, y: 0.05 }, { x: 25, y: 0.05 }]
    const { report } = solve({ bus: "BUS", path })
    const b = report.bundles[0]!
    expect(b.snapped).toBeDefined()
    expect(Math.abs(b.snapped!.start)).toBeCloseTo(0.05, 6)
    expect(codeOf(() => solve({ bus: "BUS", path, snap: false }))).toBe("SEGMENT_TOO_SHORT")
  })

  test("a guide that already meets its pads isn't touched", () => {
    const { report } = solve({ bus: "BUS", path: [{ x: -25, y: 0 }, { x: 25, y: 0 }] })
    expect(report.bundles[0]!.snapped).toBeUndefined()
  })

  test("with a bend, only the end's straight moves and the bend slides along the segment before it", () => {
    const path = [{ x: -25, y: 0 }, { x: -10, y: 0 }, { x: -5, y: 5 }, { x: 5, y: 5 }, { x: 10, y: 0 }, { x: 25, y: 0 }]
    const moved = shiftEnd(path, 1, 0.05, 0.2)!
    // The end straight is 0.05 mm to the path's left (up), still level.
    expect(moved[5]!.y).toBeCloseTo(0.05, 9)
    expect(moved[4]!.y).toBeCloseTo(0.05, 9)
    // The bend stays on the 45° segment before it, and nothing earlier moves.
    expect(moved[4]!.x - 5).toBeCloseTo(5 - moved[4]!.y, 9)
    expect(moved.slice(0, 4)).toEqual(path.slice(0, 4))
    // The start end moves the same way, mirrored.
    const m0 = shiftEnd(path, 0, 0.05, 0.2)!
    expect(m0[0]!.y).toBeCloseTo(0.05, 9)
    expect(m0[1]!.x - -10).toBeCloseTo(0.05, 9)
  })

  test("candidates: remove each jog or grow it to the minimum, smallest shift first, both ways", () => {
    const c = snapCandidates([{ len: 0.05 * Math.SQRT2 }], 0.2)
    expect(c[0]).toBeCloseTo(0.05, 9)
    expect(c[1]).toBeCloseTo(-0.05, 9)
    expect(c.length).toBe(4)
  })
})

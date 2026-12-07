import { describe, expect, test } from "bun:test"
import { count, stage, withTiming } from "../src/perf"
import { solveGuidedLanes, type SimpleRouteJsonInput } from "../src"

const busy = (ms: number) => {
  const t = performance.now()
  while (performance.now() - t < ms);
}

describe("src/perf", () => {
  test("off: nothing recorded, the result passes through", () => {
    const { result, timing } = withTiming(false, () => stage("plan", () => 42))
    expect(result).toBe(42)
    expect(timing).toBeUndefined()
    // Outside withTiming, stage and count are plain calls.
    expect(stage("x", () => "y")).toBe("y")
    count("searches")
  })

  test("stage times are exclusive and add up to the total", () => {
    const { timing } = withTiming(true, () => {
      stage("plan", () => {
        busy(15)
        stage("stage1", () => busy(10))
        count("searches", 3)
      })
      busy(5)
    })
    const s = timing!.stages
    expect(s.stage1!).toBeGreaterThanOrEqual(9)
    expect(s.plan!).toBeGreaterThanOrEqual(14)
    expect(s.plan!).toBeLessThan(24) // plan leaves stage1 out
    expect(s.plan! + s.stage1! + s.other!).toBeCloseTo(timing!.totalMs, -1)
    expect(timing!.counts.searches).toBe(3)
  })

  test("a stage that throws still records its time", () => {
    const { timing } = withTiming(true, () => {
      try {
        stage("relax", () => {
          busy(5)
          throw new Error("x")
        })
      } catch {}
    })
    expect(timing!.stages.relax!).toBeGreaterThanOrEqual(4)
  })
})

/* A three-lane bus between two headers. */
function srj(): SimpleRouteJsonInput {
  let port = 0
  const obstacles: SimpleRouteJsonInput["obstacles"] = []
  const connections = [0, 1, 2].map((k) => ({
    name: `c${k}`,
    nominalTraceWidth: 0.15,
    pointsToConnect: [-30, 30].map((x) => {
      const y = (k - 1) * 1.27
      const id = `pcb_port_${port++}`
      obstacles.push({ type: "rect" as const, layers: ["top"], center: { x, y }, width: 1.5, height: 0.6, connectedTo: [`c${k}`], circuitJsonMetadata: { pcb_port_id: id } })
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
    buses: [{ busId: "BUS", name: "BUS", connectionNames: ["c0", "c1", "c2"], traceWidth: 0.2 }],
  }
}
const bundles = [{ bus: "BUS", path: [{ x: -25, y: 0 }, { x: 25, y: 0 }] }]

describe("timing in the report", () => {
  test("absent unless asked for; the routes are the same either way", () => {
    const plain = solveGuidedLanes(srj(), { bundles })
    const timed = solveGuidedLanes(srj(), { bundles, timing: true })
    expect(plain.report.timing).toBeUndefined()
    expect(timed.traces).toEqual(plain.traces)
    const t = timed.report.timing!
    expect(t.totalMs).toBeGreaterThan(0)
    expect(t.stages.stage1).toBeGreaterThan(0)
    expect(Object.values(t.stages).reduce((a, b) => a + b, 0)).toBeCloseTo(t.totalMs, -1)
  })
})

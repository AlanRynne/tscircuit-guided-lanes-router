import { describe, expect, test } from "bun:test"
import { DRC_VIA_LENGTH, earlierLengths, GuidedLanesSolver, phaseOptions, routedLengths, traceLength } from "../src"
import type { SimpleRouteJsonInput, SrjTrace } from "../src"

const wire = (x: number, y: number) => ({ route_type: "wire", x, y, width: 0.15, layer: "top" })
const trace = (id: string, conn: string | undefined, pts: [number, number][]): SrjTrace => ({
  type: "pcb_trace",
  pcb_trace_id: id,
  ...(conn ? { connection_name: conn } : {}),
  route: [...pts.map(([x, y]) => wire(x, y)), { route_type: "via", x: pts.at(-1)![0], y: pts.at(-1)![1] }],
})

const srj = (traces: SrjTrace[]): SimpleRouteJsonInput => ({
  layerCount: 2,
  minTraceWidth: 0.15,
  obstacles: [],
  connections: [],
  bounds: { minX: 0, maxX: 10, minY: 0, maxY: 10 },
  traces,
})

describe("measure", () => {
  test("a trace's length is its wires', planar; vias add nothing", () => {
    expect(traceLength(trace("t", "a", [[0, 0], [3, 0], [3, 4]]))).toBeCloseTo(7, 12)
  })

  test("with vias, each via counts DRC_VIA_LENGTH, on earlier traces and on lanes", () => {
    const t = trace("t", "a", [[0, 0], [3, 0], [3, 4]])
    expect(traceLength(t, true)).toBeCloseTo(7 + DRC_VIA_LENGTH, 12)
    const m = routedLengths(srj([t]), [{ lanes: [{ connection: "b", length: 4, vias: [{}, {}] } as any] }], true)
    expect(m.get("a")).toBeCloseTo(7 + DRC_VIA_LENGTH, 12)
    expect(m.get("b")).toBeCloseTo(4 + 2 * DRC_VIA_LENGTH, 12)
    expect(routedLengths(srj([t]), [{ lanes: [{ connection: "b", length: 4, vias: [{}, {}] } as any] }]).get("b")).toBe(4)
  })

  test("earlier phases' traces sum per connection; a trace without a name goes by its id", () => {
    const m = earlierLengths(srj([trace("t1", "a", [[0, 0], [1, 0]]), trace("t2", "a", [[0, 0], [0, 2]]), trace("t3", undefined, [[0, 0], [0, 5]])]))
    expect(m.get("a")).toBeCloseTo(3, 12)
    expect(m.get("t3")).toBeCloseTo(5, 12)
  })

  test("this phase's lanes win over earlier traces of the same connection", () => {
    const m = routedLengths(srj([trace("t1", "a", [[0, 0], [1, 0]])]), [{ lanes: [{ connection: "a", length: 9 } as any, { connection: "b", length: 4 } as any] }])
    expect(m.get("a")).toBe(9)
    expect(m.get("b")).toBe(4)
  })
})

describe("phase options", () => {
  test("every phase option reaches the solver, and its constructor params replay it", () => {
    const config = { bundles: [], unguided: "pass" as const, checkFit: false, relax: false, negotiate: false, maxParallel: { length: 5, spacing: 1 }, pipeline: {} }
    const stackup = { layers: [] } as any
    const s = new GuidedLanesSolver({ srj: srj([]), bundles: [], ...phaseOptions(config, stackup) })
    expect(s.unguidedMode).toBe("pass")
    expect(s.checkFit).toBe(false)
    expect(s.relax).toBe(false)
    expect(s.negotiate).toBe(false)
    expect(s.maxParallel).toEqual({ length: 5, spacing: 1 })
    expect(s.stackup).toBe(stackup)
    const [params] = s.getConstructorParams() as any[]
    expect(params).toMatchObject({ unguided: "pass", checkFit: false, relax: false, negotiate: false, stackup })
  })
})

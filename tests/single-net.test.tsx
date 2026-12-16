import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { GuidedLanesError, solveGuidedLanes, type BundleConfig } from "../src"
import { PadRow } from "../examples/lib"
import { singleFixtures } from "../examples/single"
import { renderWithLanes } from "./fixtures/harness"
import { gapToRect, renderBoard, type Spec } from "./helpers/plan"

setDefaultTimeout(60_000)

/**
 * Single guided nets (Phase 4 S): a bundle of one line (a clock, a reset) along a guide, with the same
 * rules, planners and relaxing as a bus. Named as a `trace`, or as a `<bus>` of one; N = 1 on every planner.
 */

const codeOf = (fn: () => unknown) => {
  try {
    fn()
  } catch (e) {
    if (e instanceof GuidedLanesError) return e.code
    throw e
  }
  return "no error"
}
const wires = (t: any) => (t.route as any[]).filter((r) => r.route_type === "wire")
const angleOK = (t: any) =>
  wires(t).every((b, i, w) => {
    if (i === 0) return true
    const a = w[i - 1]
    if (Math.hypot(b.x - a.x, b.y - a.y) < 1e-9) return true
    const deg = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI
    return Math.abs(deg / 45 - Math.round(deg / 45)) < 1e-6
  })

/** One line from a pad below the trunk to the end row, past a block. */
const one: Spec = { starts: [{ name: "clk", at: [-20, -12] }], obstacles: [{ at: [0, -3], w: 4, h: 4 }] }
const trunk = [{ x: -24, y: 0 }, { x: 25, y: 0 }]
const taps = (tree?: BundleConfig["tree"]): BundleConfig => ({ trace: "clk", path: trunk, entry: "taps", maxUncoupled: "20mm", ...(tree ? { tree } : {}) })

describe("N = 1 on every planner", () => {
  const cases: [string, BundleConfig][] = [
    ["taps on a drawn guide", taps()],
    ["search planner", taps({ planner: "search" })],
    ["search planner, 45° runs", taps({ planner: "search", runs: "45" })],
    ["guides planner", taps({ planner: "guides" })],
    ["drawn trunk with branches (guides planner)", { ...taps({ planner: "guides" }), branches: [[{ x: -20, y: -6 }, { x: -20, y: 0 }]] }],
  ]
  for (const [name, cfg] of cases)
    for (const relax of [true, false])
      test(`${name}${relax ? "" : ", relax off"}: one clean line, 45° only, clear of the block`, () => {
        const srj = renderBoard(one)
        const { traces, report } = solveGuidedLanes(srj, { bundles: [{ ...cfg, relax }] })
        expect(traces.length).toBe(1)
        expect(traces[0]!.connection_name).toBe("clk")
        expect(angleOK(traces[0])).toBe(true)
        expect(gapToRect(traces, [0, -3], 4, 4)).toBeGreaterThan(0.15 - 1e-6)
        const b = report.bundles[0]!
        expect(b.kind).toBe("trace")
        expect(b.bundle).toBe("clk")
        expect(b.lanes.length).toBe(1)
        expect(b.skew).toBe(0)
      })

  test("the same line as a <bus> of one routes the same copper", () => {
    // The bus's width is 0.2 mm; give the trace the same.
    const wide = () => {
      const srj = renderBoard(one)
      srj.connections[0]!.nominalTraceWidth = 0.2
      return srj
    }
    for (const tree of [undefined, { planner: "search" as const }, { planner: "guides" as const }]) {
      const asTrace = solveGuidedLanes(wide(), { bundles: [taps(tree)] })
      const { trace: _t, ...rest } = taps(tree)
      const asBus = solveGuidedLanes(renderBoard(one), { bundles: [{ ...rest, bus: "BUS" }] })
      expect(JSON.stringify(asTrace.traces)).toBe(JSON.stringify(asBus.traces))
      expect(asBus.report.bundles[0]!.kind).toBe("bus")
    }
  })

  test("relax pulls a drawn detour taut for one line as for many", () => {
    const srj = renderBoard({ starts: [{ name: "clk", at: [-30, 0] }] })
    const path = [{ x: -28, y: 0 }, { x: -10, y: 0 }, { x: -10, y: 10 }, { x: 10, y: 10 }, { x: 10, y: 0 }, { x: 28, y: 0 }]
    const drawn = solveGuidedLanes(srj, { bundles: [{ trace: "clk", path, relax: false }] }).report.bundles[0]!
    const relaxed = solveGuidedLanes(srj, { bundles: [{ trace: "clk", path }] }).report.bundles[0]!
    expect(relaxed.relax?.kept).toBe("relaxed")
    expect(relaxed.totalLength).toBeLessThan(drawn.totalLength - 10)
  })

  test("a single net is matched by its trace id too, and refused next to a bus or pair, or when it isn't there", () => {
    const srj = renderBoard(one)
    srj.connections[0]!.source_trace_id = "source_trace_9"
    expect(solveGuidedLanes(srj, { bundles: [{ ...taps(), trace: "source_trace_9" }] }).traces.length).toBe(1)
    expect(codeOf(() => solveGuidedLanes(renderBoard(one), { bundles: [{ ...taps(), bus: "BUS" }] }))).toBe("CONFIG_INVALID")
    expect(codeOf(() => solveGuidedLanes(renderBoard(one), { bundles: [{ ...taps(), trace: "nope" }] }))).toBe("UNKNOWN_BUNDLE")
    expect(codeOf(() => solveGuidedLanes(renderBoard(one), { bundles: [{ ...taps(), layers: ["top", "bottom"] }] }))).toBe("CONFIG_INVALID")
  })

  test("its width is the trace's own; a different pcbTraceWidth in the config is CONFIG_CONFLICT", () => {
    const srj = renderBoard(one)
    srj.connections[0]!.nominalTraceWidth = 0.3
    const { traces, report } = solveGuidedLanes(srj, { bundles: [taps()] })
    expect(report.bundles[0]!.width).toBe(0.3)
    expect(wires(traces[0]).every((w: any) => w.width === 0.3)).toBe(true)
    expect(codeOf(() => solveGuidedLanes(srj, { bundles: [{ ...taps(), pcbTraceWidth: "0.2mm" }] }))).toBe("CONFIG_CONFLICT")
  })
})

describe("single nets through tscircuit", () => {
  const board = (phase: any) => (
    <board width="80mm" height="40mm">
      {phase}
      <PadRow name="U1" n={4} x={-30} y={0} />
      <PadRow name="U2" n={4} x={30} y={10} />
      <chip name="K1" pcbX={0} pcbY={0} footprint="0805" />
      <trace name="CLK" from=".U1 > .pin1" to=".U2 > .pin4" routingPhaseIndex={1} thickness="0.25mm" />
    </board>
  )
  const path = [{ x: -27, y: -1.905 }, { x: -10, y: -1.905 }, { x: -10, y: 5 }, { x: 10, y: 5 }, { x: 10, y: 11.905 }, { x: 27, y: 11.905 }]

  test("named by its <trace name> (circuit in the config): routed at the trace's thickness, DRC 0", async () => {
    const r = await renderWithLanes(board, [{ trace: "CLK", path }], {}, true)
    expect(r.errors.map((e) => e.message)).toEqual([])
    expect(r.drc.map((e: any) => e.message)).toEqual([])
    expect(r.report!.bundles[0]!.kind).toBe("trace")
    expect(r.report!.bundles[0]!.width).toBe(0.25)
    expect(r.traces.length).toBe(1)
  })

  test("without the circuit, the routing data's connection name works, and a <trace name> says to pass the circuit", async () => {
    const ok = await renderWithLanes(board, [{ trace: "source_trace_0", path }])
    expect(ok.errors.map((e) => e.message)).toEqual([])
    const named = await renderWithLanes(board, [{ trace: "CLK", path }])
    expect(named.errors.map((e) => e.message).find((m) => m.startsWith("UNKNOWN_BUNDLE"))).toContain("pass the circuit in the config")
  })
})

describe("power nets (tree.mergeNets, supported)", () => {
  const pwr = singleFixtures.find((f) => f.id === "PWR1")!

  test("PWR1: one lane and a join to every other ground pad, all at the trace's 0.4 mm, DRC 0", async () => {
    const r = await renderWithLanes(pwr.board, pwr.bundles, pwr.options)
    expect(r.errors.map((e) => e.message)).toEqual([])
    expect(r.drc.map((e: any) => e.message)).toEqual([])
    // The lane, and joins to C2 and C3 (C1 and J1 are the lane's own ends).
    expect(r.traces.length).toBe(3)
    expect(r.traces.flatMap(wires).every((w: any) => w.width === 0.4)).toBe(true)
    expect(r.report!.bundles[0]!.width).toBe(0.4)
  })

  test("mergeNets is for the guides planner: with the search planner or vias: \"auto\" it is refused, not ignored", () => {
    expect(codeOf(() => solveGuidedLanes(renderBoard(one), { bundles: [taps({ planner: "search", mergeNets: true })] }))).toBe("CONFIG_INVALID")
    expect(codeOf(() => solveGuidedLanes(renderBoard(one), { bundles: [{ ...taps({ mergeNets: true }), vias: "auto" }] }))).toBe("CONFIG_INVALID")
    // Unset, the planner is the guides planner, as for any tree.
    expect(solveGuidedLanes(renderBoard(one), { bundles: [taps({ mergeNets: true })] }).traces.length).toBe(1)
  })

  test("a power net named as a trace (circuit in the config) joins the same way", async () => {
    const bundles = pwr.bundles.map(({ bus: _b, ...b }) => ({ ...b, trace: "GND_LANE" }))
    const r = await renderWithLanes(pwr.board, bundles, pwr.options, true)
    expect(r.errors.map((e) => e.message)).toEqual([])
    expect(r.drc.map((e: any) => e.message)).toEqual([])
    expect(r.traces.length).toBe(3)
    expect(r.report!.bundles[0]!.kind).toBe("trace")
  })
})

describe("a pad a hair off the lane line (srj05 SD socket)", () => {
  // Imported boards put pads 1e-5 mm or so off a drawn guide. The straight exit used to end on the pad's
  // line, not the lane's, so the lane's last straight came out a hair skewed and a via row on it found no
  // lane there ("no lane runs on the line").
  const P = (x: number, y: number, layer?: string) => (layer ? { x, y, layer } : { x, y })
  const path = [P(-29, 0), P(-20, 0, "bottom"), P(10, 0, "top"), P(29, 0)]
  for (const bundle of [{ trace: "clk" }, { bus: "BUS" }] as const)
    test(`a via row on a ${"trace" in bundle ? "single trace" : "bus of one"} routes`, () => {
      const srj = renderBoard({ starts: [{ name: "clk", at: [-30, 0.00005] }] })
      const { traces, report } = solveGuidedLanes(srj, { bundles: [{ ...bundle, path } as BundleConfig] })
      expect(traces[0]!.route.filter((r: any) => r.route_type === "via").length).toBe(2)
      expect(report.bundles[0]!.viaRows!.length).toBe(2)
    })
})

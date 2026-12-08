import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { RootCircuit } from "@tscircuit/core"
import { runAllRoutingChecks } from "@tscircuit/checks"
import type { ReactElement } from "react"
import { MEM32_LINES, MEM32_STROBE_OFFSET, mem32BoardWith, mem32Fixture } from "../examples/mem32"
import { usbEthBoardWith, usbEthFixture } from "../examples/usb-eth"
import { phase4Fixtures } from "../examples/phase4"
import { allFixtures } from "../examples/fixtures"
import { guidedLanes, type BundleConfig, type GuidedLanesAlgorithm, type GuidedLanesReport } from "../src"
import { BENCH_BOARDS, PHASE4_BOARDS, benchmark, benchText, gate4Failures, type BenchRow } from "../scripts/site/bench"
import { allEntries } from "../scripts/site/entries"
import type { Result } from "../scripts/site/collect"

setDefaultTimeout(60_000)

/** Render a board with the lanes phase given `circuit`, as the site's worker does: the stackup and pair names come from it. */
async function render(board: (phase: ReactElement, lanes?: GuidedLanesAlgorithm) => ReactElement, bundles: BundleConfig[]) {
  let report: GuidedLanesReport | undefined
  const c = new RootCircuit()
  // The schematic has no effect on the PCB and is most of the render on some boards (CROSS-2L: 26 of 27 s).
  c.schematicDisabled = true
  const lanes = guidedLanes({ bundles, circuit: c, onReport: (r) => (report = r) })
  c.add(board(<autoroutingphase name="lanes" phaseIndex={1} algorithmFn={lanes} />, lanes))
  await c.renderUntilSettled()
  const cj = c.getCircuitJson() as any[]
  return {
    report,
    errors: cj.filter((e) => String(e.type).endsWith("_error")).map((e) => String(e.message)),
    routed: new Set(cj.filter((e) => e.type === "pcb_trace").map((t) => t.source_trace_id)).size,
    drc: (await runAllRoutingChecks(cj as any)).filter((e: any) => e.type !== "pcb_trace_style_warning").map((e: any) => String(e.message)),
  }
}

describe("the Phase 4 gate boards", () => {
  test("are benchmark boards, fixtures and on the site (Phase 4 U)", () => {
    expect(phase4Fixtures.map((f) => f.id)).toEqual(PHASE4_BOARDS)
    for (const k of PHASE4_BOARDS) {
      expect(BENCH_BOARDS).toContain(k)
      expect(allEntries.some((e) => e.key === k)).toBe(true)
      expect(allFixtures.some((f) => f.id === k)).toBe(true)
    }
  })

  test("MEM32: one guide per bundle, top → inner1 → top", () => {
    for (const b of mem32Fixture.bundles) expect(b.path!.map((p: any) => p.layer)).toEqual([undefined, "inner1", undefined, undefined, "top", undefined])
  })

  // With U2's strobe pins in line with its data pins the board routes as drawn: the balanced jog leaves no skew.
  test("MEM32 with the strobe pins in line: 34 lines, DRC 0, two via rows per bundle, no skew", async () => {
    const r = await render(mem32BoardWith({ strobeOffset: 0 }), mem32Fixture.bundles)
    expect(r.errors).toEqual([])
    expect(r.routed).toBe(MEM32_LINES + 2)
    expect(r.drc).toEqual([])
    for (const b of r.report!.bundles) {
      expect(b.viaRows?.length).toBe(2)
      expect(b.skew).toBeLessThan(0.1)
    }
    expect(r.report!.stackup?.copperLayers).toEqual(["top", "inner1", "inner2", "bottom"])
  })

  // The gate board moves them out, so the strobe pair is longer than every data line, by more than stubs
  // absorb: the bus's tuning zone (Phase 4 N) takes it, and the 34-line match group passes.
  test("MEM32 as gated: the strobe pair is 1.5 mm longer; the bus's tuning zone brings all 34 lines within 0.1 mm", async () => {
    const r = await render(mem32Fixture.board, mem32Fixture.bundles)
    expect(r.errors).toEqual([])
    expect(r.routed).toBe(MEM32_LINES + 2)
    expect(r.drc).toEqual([])
    const dq = r.report!.bundles.find((b) => b.bundle === "DQ")!
    expect(dq.tuning?.zone).toBeDefined()
    const group = r.report!.matchGroups!.find((g) => g.bundle === "DQ")!
    expect(group.members.length).toBe(MEM32_LINES + 2)
    expect(group.pass).toBe(true)
    expect(group.spread).toBeLessThanOrEqual(0.1)
    expect(MEM32_STROBE_OFFSET).toBe(1.5)
  })

  test("USB-ETH-4L with a gap given: 3 pairs, DRC 0, every pair within its skew", async () => {
    const r = await render(usbEthBoardWith({ gap: "0.2mm" }), usbEthFixture.bundles)
    expect(r.errors).toEqual([])
    expect(r.routed).toBe(6)
    expect(r.drc).toEqual([])
    expect(r.report!.bundles.map((b) => [b.bundle, b.rules.targetImpedance])).toEqual([
      ["pair USB", "90±9ohm"],
      ["pair ETH_TX", "100±10ohm"],
      ["pair ETH_RX", "100±10ohm"],
    ])
  })

  // A pair leaves pads wider than its pitch straight, then each line jogs in at 45°. At 0.65 mm pads that jog is
  // shorter than the minimum segment, which a pair's fan-in may be (it was SEGMENT_TOO_SHORT before).
  test("USB-ETH-4L with every pair's pads at 0.65 mm: the pairs neck in to their solved pitch, DRC 0", async () => {
    const r = await render(usbEthBoardWith({ padPitch: 0.65 }), usbEthFixture.bundles)
    expect(r.errors).toEqual([])
    expect(r.routed).toBe(6)
    expect(r.drc).toEqual([])
  })

  // As gated, the pairs write no width or gap: both come from the stackup. USB's 90 Ω solves at gap = width;
  // Ethernet's 100 Ω would need 0.144 mm at gap = width, under the board's 0.15 mm minimum, so those pairs take
  // the minimum width and the gap that gives 100 Ω with it.
  test("USB-ETH-4L as gated: DRC 0, widths and gaps from the stackup, every pair within its skew", async () => {
    const r = await render(usbEthFixture.board, usbEthFixture.bundles)
    expect(r.errors).toEqual([])
    expect(r.routed).toBe(6)
    expect(r.drc).toEqual([])
    const imp = Object.fromEntries(r.report!.bundles.map((b) => [b.bundle, b.impedance?.layers.find((l) => l.layer === "top")]))
    expect(imp["pair USB"]).toMatchObject({ width: 0.1877, gap: 0.1877 })
    expect(imp["pair USB"]!.zdiff).toBeCloseTo(90, 0)
    for (const k of ["pair ETH_TX", "pair ETH_RX"]) {
      expect(imp[k]).toMatchObject({ width: 0.15, gap: 0.1708 })
      expect(imp[k]!.zdiff).toBeCloseTo(100, 0)
    }
    for (const g of r.report!.matchGroups!) expect(g.pass).toBe(true)
  })
})

/** A result with just what benchmark() reads. */
const result = (key: string, g: Record<string, unknown> = {}, group = ""): Result => ({
  entry: { key, kind: "fixture", id: key, title: key, group, env: {}, defaultTimeoutMs: 1 },
  guided: { status: "ok", wall: 0, cached: true, data: { routed: 4, total: 4, drc: 0, errors: 0, length: 100, bends: 0, vias: 0, ms: 10, ...g } },
  default: { status: "ok", wall: 0, cached: true, data: { routed: 4, total: 4, length: 100, bends: 0, vias: 0, drc: 0, ms: 10 } },
})
const group = (pass: boolean, spread = pass ? 0.05 : 1.5) => ({ name: "DQ", members: ["DQ1", "DQS_P"], spread, tolerance: 0.1, pass })
const solved = { width: 0.12, gap: 0.15, zdiff: 90.4, model: "microstrip", accuracy: 0.03 }
const lane = (o: { width?: number; gap?: number; solved?: any } = {}) => ({
  bundle: "pair USB",
  connection: "source_trace_0",
  name: "USB_DP",
  kind: "differential",
  target: "90±9ohm",
  parsed: { nominal: 90, min: 81, max: 99 },
  layers: [{ layer: "top", width: o.width ?? 0.12, gap: o.gap ?? 0.15, solved: "solved" in o ? o.solved : solved }],
})
const report = (o: { matchGroups?: any[]; impedance?: any[] }) => ({ report: { detourMax: 1, detourMean: 1, viaRows: [], ...o } })
const gate4 = (results: Result[]) => benchmark(results).gates.find((g) => g.phase === 4)!
const passing = () => [result("MEM32", report({ matchGroups: [group(true)] })), result("USB-ETH-4L", report({ matchGroups: [], impedance: [lane()] }))]

describe("gate 4", () => {
  test("needs both boards", () => {
    expect(gate4([]).failures).toEqual(["MEM32: no result", "USB-ETH-4L: no result"])
  })

  test("passes with both complete at DRC 0, every match group in tolerance, every impedance lane at the solve's geometry", () => {
    expect(gate4(passing())).toMatchObject({ pass: true, failures: [] })
  })

  test("fails on an unrouted line or DRC, and names the router's error", () => {
    const [, usb] = passing()
    const g = gate4([result("MEM32", { routed: 0, errors: 3, errorMessages: ["SKEW_EXCEEDED in bundle \"DQ\": …"] }), usb!])
    expect(g.failures).toEqual(['MEM32: 0/4 routed, 3 errors (SKEW_EXCEEDED in bundle "DQ": …)'])
    expect(gate4([result("MEM32", { drc: 2, ...report({ matchGroups: [group(true)] }) }), usb!]).failures).toEqual(["MEM32: 2 DRC errors"])
  })

  test("fails on a match group out of tolerance, or no match-group status in the report", () => {
    const [, usb] = passing()
    expect(gate4([result("MEM32", report({ matchGroups: [group(false)] })), usb!]).failures).toEqual(["MEM32: match group DQ spreads 1.500 mm, over its 0.1 mm"])
    expect(gate4([result("MEM32", report({})), usb!]).failures).toEqual(["MEM32: the report has no match-group status (report.matchGroups, Phase 4 N)"])
  })

  test("fails on a lane whose width or gap isn't the solve's, whose solve misses the target, or with no solve", () => {
    const usbWith = (l: any) => [passing()[0]!, result("USB-ETH-4L", report({ matchGroups: [], impedance: [l] }))]
    expect(gate4(usbWith(lane({ width: 0.15 }))).failures).toEqual(["USB-ETH-4L: pair USB USB_DP on top: width 0.15 mm, the solve gives 0.1200 mm"])
    expect(gate4(usbWith(lane({ gap: 0.2 }))).failures).toEqual(["USB-ETH-4L: pair USB USB_DP on top: gap 0.2000 mm, the solve gives 0.1500 mm"])
    expect(gate4(usbWith(lane({ solved: { ...solved, zdiff: 105 } }))).failures).toEqual(["USB-ETH-4L: pair USB USB_DP on top: the solve gives 105.0 Ω, outside 90±9ohm (± the formula's 3%)"])
    // Within the band once the formula's stated accuracy widens it (99 + 3% of 90).
    expect(gate4(usbWith(lane({ solved: { ...solved, zdiff: 101 } }))).pass).toBe(true)
    expect(gate4(usbWith(lane({ solved: undefined }))).failures).toEqual(["USB-ETH-4L: pair USB USB_DP on top: no impedance solve (src/impedance.ts solveImpedance, Phase 4 O)"])
  })

  test("the gate boards count towards gate 1 and gate 3 like every benchmark board", () => {
    const gates = benchmark([...BENCH_BOARDS.filter((k) => k !== "MEM32").map((k) => result(k)), result("MEM32", { routed: 0, errors: 1 })]).gates
    expect(gates.find((g) => g.phase === 1)!.failures).toEqual(["MEM32: 0/4 routed, 1 errors"])
    expect(gates.find((g) => g.phase === 3)!.failures).toContain("MEM32: 0/4 routed, 1 errors")
  })

  test("the terminal output lists match groups and impedance per Phase 4 board", () => {
    const text = benchText(benchmark(passing()))
    expect(text).toContain("MEM32 match group DQ (2 lines): spread 0.050 / 0.1 mm ok")
    expect(text).toContain("USB-ETH-4L pair USB USB_DP on top: w 0.12 gap 0.150 mm, target 90±9ohm; solve w 0.120 gap 0.150 mm, 90.4 Ω (microstrip)")
    expect(text).toContain("Gate 4 (")
  })

  test("gate4Failures reads a row on its own", () => {
    const row = { board: "X", lines: 1, routed: 1, drc: 0, errors: 0, matchGroups: [], checks: { completion: true } } as unknown as BenchRow
    expect(gate4Failures(row, {})).toEqual([])
  })
})

import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { CROSS_GAP, crossFixture, crossHalves } from "../examples/cross"
import { BENCH_BOARDS, PHASE3_BOARDS, benchmark, benchText } from "../scripts/site/bench"
import type { Result } from "../scripts/site/collect"
import { renderWithLanes } from "./fixtures/harness"

setDefaultTimeout(30_000)

describe("CROSS-2L, the Phase 3 gate board", () => {
  test("bus V's guide drops to the bottom layer before bus H and comes back up after it", () => {
    const v = crossFixture.bundles.find((b) => b.bus === "V")!
    expect(v.path!.map((p: any) => p.layer)).toEqual([undefined, "bottom", "top", undefined])
    expect(v.path![1]!.y).toBe(-CROSS_GAP)
    expect(v.path![2]!.y).toBe(CROSS_GAP)
  })

  // Each bus alone routes on top today, so the board itself is sound; the crossing needs via rows (Phase 3 H).
  for (const f of crossHalves)
    test(`${f.id}: 16 lines with DRC 0 at an exact 0.6 mm pitch`, async () => {
      const r = await renderWithLanes(f.board, f.bundles)
      expect(r.errors.filter((e) => /in bundle/.test(e.message ?? ""))).toEqual([])
      expect(new Set(r.traces.map((t) => t.source_trace_id)).size).toBe(16)
      expect(r.drc).toEqual([])
      expect(r.report!.bundles[0]!.pitch).toBeCloseTo(0.6, 9)
    })
})

/** A site result with just what benchmark() reads. */
const result = (key: string, g: Record<string, unknown> = {}): Result => ({
  entry: { key, kind: "fixture", id: key, title: key, group: "", env: {}, defaultTimeoutMs: 1 },
  guided: { status: "ok", wall: 0, cached: true, data: { routed: 16, total: 16, drc: 0, errors: 0, length: 100, bends: 0, vias: 0, ms: 10, ...g } },
  default: { status: "ok", wall: 0, cached: true, data: { routed: 16, total: 16, length: 100, bends: 0, vias: 0, drc: 0, ms: 10 } },
})
const gate3 = (results: Result[]) => benchmark(results).gates.find((g) => g.phase === 3)!

describe("gate 3", () => {
  // Every bench board but the crossing one, which each test adds as it needs.
  const bench = BENCH_BOARDS.filter((k) => k !== "CROSS-2L").map((k) => result(k))
  const rowsReport = (layerChanges: number, viaRows: number) => ({
    report: { detourMax: 1, detourMean: 1, viaRows: [{ bundle: "H", layerChanges: 0, viaRows: 0 }, { bundle: "V", layerChanges, viaRows }] },
  })

  test("needs the crossing-buses board", () => {
    expect(PHASE3_BOARDS).toContain("CROSS-2L")
    for (const k of PHASE3_BOARDS) expect(BENCH_BOARDS).toContain(k)
    expect(gate3(bench)).toMatchObject({ pass: false, failures: ["CROSS-2L: no result"] })
  })

  test("passes with every board complete at DRC 0 and one via row per layer change", () => {
    const g = gate3([...bench, result("CROSS-2L", { vias: 32, ...rowsReport(2, 2) })])
    expect(g).toMatchObject({ pass: true, failures: [] })
  })

  test("fails on DRC, an unrouted line, or more via rows than layer changes", () => {
    expect(gate3([...bench, result("CROSS-2L", { drc: 3, ...rowsReport(2, 2) })]).failures).toEqual(["CROSS-2L: 3 DRC errors"])
    expect(gate3([...bench, result("CROSS-2L", { routed: 15, ...rowsReport(2, 2) })]).failures).toEqual(["CROSS-2L: 15/16 routed, 0 errors"])
    expect(gate3([...bench, result("CROSS-2L", rowsReport(2, 3))]).failures).toEqual(["CROSS-2L: bundle V uses 3 via rows for 2 layer changes"])
    expect(gate3([...bench.slice(1), result(BENCH_BOARDS[0]!, { drc: 1 }), result("CROSS-2L", rowsReport(2, 2))]).failures).toEqual([`${BENCH_BOARDS[0]}: 1 DRC errors`])
  })

  test("the terminal table shows vias and via rows per board", () => {
    const text = benchText(benchmark([...bench, result("CROSS-2L", rowsReport(2, 2))]))
    expect(text).toMatch(/\bvias\b.*\brows\b/)
    expect(text).toContain("Gate 3 (")
  })
})

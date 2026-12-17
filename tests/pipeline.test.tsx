import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { RootCircuit } from "@tscircuit/core"
import { runAllRoutingChecks } from "@tscircuit/checks"
import {
  GuidedLanesError,
  guidedLanes,
  identityRelax,
  relaxTree,
  solveGuidedLanes,
  type BundleConfig,
  type GuidedLanesReport,
  type RelaxFn,
  type RelaxPt,
  type SimpleRouteJsonInput,
} from "../src"
import { DECLARATIONS } from "../src/wrapper"
import { dir, dist, segShapeDist, turnDeg, type Pt } from "../src/geometry"
import { allFixtures, errorFixtures } from "../examples/fixtures"
import { SLOW, SLOW_FIXTURES, SLOW_FIXTURE_TIMEOUT } from "./helpers/slow"

setDefaultTimeout(60_000)

/**
 * The relax pipeline (src/pipeline.ts): route, relax, tune, recheck. The real relaxer (src/relax.ts) is a
 * separate piece; these tests drive the pipeline with a small stand-in that cuts 90° corners of the guide to
 * 45° chords (shorter, still 45°), honouring `pinned` and pulling back with `guide.stiffness`.
 */

/** Cuts each unpinned 90° corner of every line with a chord of legs `cut / (1 + stiffness)`. */
const cornerCut =
  (cut: number): RelaxFn =>
  (input) => {
    const k = input.guide?.stiffness ?? 0
    const pinned = (p: Pt) => input.pinned.some((q) => dist(p, q) < 1e-9)
    const relaxLine = (line: RelaxPt[]) => {
      const out: RelaxPt[] = [line[0]!]
      for (let i = 1; i < line.length - 1; i++) {
        const [a, p, b] = [line[i - 1]!, line[i]!, line[i + 1]!]
        const t = Math.abs(turnDeg(dir(a, p), dir(p, b)))
        if (pinned(p) || Math.abs(t - 90) > 1e-6) {
          out.push(p)
          continue
        }
        const leg = Math.min(cut / (1 + k), 0.45 * dist(a, p), 0.45 * dist(p, b))
        const din = dir(a, p)
        const dout = dir(p, b)
        out.push({ x: p.x - din.x * leg, y: p.y - din.y * leg }, { x: p.x + dout.x * leg, y: p.y + dout.y * leg })
      }
      out.push(line[line.length - 1]!)
      return out
    }
    const len = (l: Pt[]) => l.slice(1).reduce((s, q, i) => s + dist(l[i]!, q), 0)
    const path = relaxLine(input.path)
    const branches = input.branches.map(relaxLine)
    return { path, branches, iterations: 1, lengthBefore: len(input.path), lengthAfter: len(path) }
  }

/* ---- A 4-line bus from pads at x = -30 to x = 30 (1.27 mm rows), guided around a U-shaped detour ---- */

type P = [number, number]
const rect = (at: P, w: number, h: number, name?: string, id?: string) => ({
  type: "rect", layers: ["top"], center: { x: at[0], y: at[1] }, width: w, height: h,
  connectedTo: name ? [name] : [], ...(id ? { circuitJsonMetadata: { pcb_port_id: id } } : {}),
})
const board = (extra: any[] = []): SimpleRouteJsonInput => {
  const n = 4
  const obstacles: any[] = [...extra]
  const names = Array.from({ length: n }, (_, i) => `L${i}`)
  const row = (i: number) => ((n - 1) / 2 - i) * 1.27
  const connections = names.map((name, i) => {
    const a: P = [-30, row(i)]
    const b: P = [30, row(i)]
    obstacles.push(rect(a, 1.5, 0.6, name, `${name}_a`), rect(b, 1.5, 0.6, name, `${name}_b`))
    return { name, pointsToConnect: [{ x: a[0], y: a[1], layer: "top", pcb_port_id: `${name}_a` }, { x: b[0], y: b[1], layer: "top", pcb_port_id: `${name}_b` }] }
  })
  return {
    layerCount: 2, minTraceWidth: 0.15, minTraceToPadEdgeClearance: 0.15, obstacles, connections,
    bounds: { minX: -40, maxX: 40, minY: -30, maxY: 30 },
    buses: [{ busId: "BUS", name: "BUS", connectionNames: names, traceWidth: 0.2 }],
  } as SimpleRouteJsonInput
}
const uPath = [{ x: -25, y: 0 }, { x: -10, y: 0 }, { x: -10, y: 10 }, { x: 10, y: 10 }, { x: 10, y: 0 }, { x: 25, y: 0 }]
const bus = (extra: Partial<BundleConfig> = {}): BundleConfig => ({ bus: "BUS", path: uPath, ...extra })
/** An unrelated 1 × 1 mm pad inside the first corner: clear of stage 1's lanes, in the way of a deep corner cut. */
const padInCorner = rect([-12.5, 2.5], 1, 1, "OTHER", "other_pad")

const lanesOf = (traces: any[]) => traces.map((t) => t.route.map((p: any) => ({ x: p.x, y: p.y }) as Pt))

describe("relax pipeline", () => {
  test("on by default; relax: false leaves no relax report and the same route as before", () => {
    expect(solveGuidedLanes(board(), { bundles: [bus()] }).report.bundles[0]!.relax).toBeDefined()
    const off = solveGuidedLanes(board(), { bundles: [bus()], relax: false })
    expect(off.report.bundles[0]!.relax).toBeUndefined()
    const on = solveGuidedLanes(board(), { bundles: [bus()], relax: true, pipeline: { relax: identityRelax } })
    // A relaxer that hands the guide back: no recheck, and stage 1's route stands.
    expect(on.traces).toEqual(off.traces)
    expect(on.report.bundles[0]!.relax).toMatchObject({ kept: "stage1", backedOff: false, rechecks: 0, lengthBefore: off.report.bundles[0]!.totalLength })
    expect(on.report.bundles[0]!.relax!.reason).toContain("left the guide as it was")
  })

  test("a relaxed guide that rechecks cleanly is kept: shorter, no more bends", () => {
    const off = solveGuidedLanes(board(), { bundles: [bus()], relax: false })
    const on = solveGuidedLanes(board(), { bundles: [bus()], relax: true, pipeline: { relax: cornerCut(3) } })
    const r = on.report.bundles[0]!
    expect(r.relax).toMatchObject({ kept: "relaxed", backedOff: false, rechecks: 1 })
    expect(r.totalLength).toBeLessThan(off.report.bundles[0]!.totalLength - 1)
    expect(r.bends).toBeLessThanOrEqual(off.report.bundles[0]!.bends)
    expect(r.relax!.lengthAfter).toBe(r.totalLength)
    expect(r.relax!.lengthBefore).toBe(off.report.bundles[0]!.totalLength)
  })

  test("relaxing into a pad backs off: the corner is cut less, and the lanes keep clear of the pad", () => {
    const srj = board([padInCorner])
    const off = solveGuidedLanes(srj, { bundles: [bus()], relax: false })
    // Stage 1 alone is clean here, and a 4.5 mm cut would run the lanes over the pad.
    const on = solveGuidedLanes(srj, { bundles: [bus()], relax: true, pipeline: { relax: cornerCut(8) } })
    const r = on.report.bundles[0]!
    expect(r.relax!.backedOff).toBe(true)
    expect(r.relax!.kept).toBe("relaxed")
    expect(r.relax!.rechecks).toBeGreaterThan(1)
    expect(r.totalLength).toBeLessThan(off.report.bundles[0]!.totalLength)
    const shape = { center: { x: -12.5, y: 2.5 }, width: 1, height: 1 }
    for (const l of lanesOf(on.traces))
      for (let i = 0; i < l.length - 1; i++) expect(segShapeDist(l[i]!, l[i + 1]!, shape) - 0.1).toBeGreaterThanOrEqual(0.15 - 1e-6)
  })

  test("a relaxer that always runs into the pad: stage 1's route is kept, with the recheck's reason", () => {
    const srj = board([padInCorner])
    const off = solveGuidedLanes(srj, { bundles: [bus()], relax: false })
    // Ignores pins and stiffness: every attempt cuts the same 4.5 mm corner.
    const stubborn: RelaxFn = (input) => cornerCut(8)({ ...input, pinned: input.pinned.slice(0, 2), guide: undefined })
    const on = solveGuidedLanes(srj, { bundles: [bus()], relax: true, pipeline: { relax: stubborn } })
    expect(on.traces).toEqual(off.traces)
    const rel = on.report.bundles[0]!.relax!
    expect(rel).toMatchObject({ kept: "stage1", backedOff: true })
    expect(rel.reason).toContain("OBSTACLE_COLLISION")
  })

  test("a relaxed guide that comes out longer is not kept", () => {
    const off = solveGuidedLanes(board(), { bundles: [bus()], relax: false })
    // Pushes the top of the U up by 2 mm: valid, but longer.
    const longer: RelaxFn = (input) => {
      const path = input.path.map((p) => (Math.abs(p.y - 10) < 1e-9 ? { ...p, y: 12 } : p))
      return { path, branches: input.branches, iterations: 1, lengthBefore: 0, lengthAfter: 0 }
    }
    const on = solveGuidedLanes(board(), { bundles: [bus()], relax: true, pipeline: { relax: longer } })
    expect(on.traces).toEqual(off.traces)
    expect(on.report.bundles[0]!.relax!.reason).toContain("longer")
  })

  test("the relaxer gets stage 1's guide, envelope, other nets' obstacles and the drawn guide", () => {
    let seen: Parameters<RelaxFn>[0] | undefined
    const spy: RelaxFn = (input) => ((seen = input), identityRelax(input))
    solveGuidedLanes(board([padInCorner]), { bundles: [bus({ relax: { guideStiffness: 0.5, maxIterations: 50 } })], pipeline: { relax: spy } })
    expect(seen!.path.map((p) => [p.x, p.y])).toEqual(uPath.map((p) => [p.x, p.y]))
    expect(seen!.path.every((p) => p.layer === "top")).toBe(true)
    expect(seen!.pinned).toEqual([uPath[0], uPath[uPath.length - 1]])
    // The copper's half width (4 lanes at 0.6 mm pitch, 0.2 mm wide) on every straight; the clearance goes on the obstacle.
    for (let k = 0; k < uPath.length - 1; k++) expect(seen!.halfWidth("path", k)).toBeCloseTo((3 * 0.6) / 2 + 0.1, 9)
    // Own pads are open; the other net's pad is an obstacle, with the board's clearance.
    expect(seen!.obstacles.map((o) => [o.net, o.clearance])).toEqual([[["OTHER"], 0.15]])
    expect(seen!.guide).toMatchObject({ stiffness: 0.5 })
    expect(seen!).toMatchObject({ geometry: "45", maxIterations: 50, boardEdge: 0.2 })
    // No straight shorter than stage 1's corner cut: the innermost lane keeps 0.3 mm after two 45° turns.
    expect(seen!.minSegment).toBeCloseTo(2 * Math.tan(Math.PI / 8) * 0.9 + 0.3, 9)
  })

  test("tune runs between relax and recheck, on the relaxed config", () => {
    const seen: BundleConfig[] = []
    solveGuidedLanes(board(), { bundles: [bus()], relax: true, pipeline: { relax: cornerCut(3), tune: (t) => (seen.push(t.cfg), t.cfg) } })
    expect(seen.length).toBe(1)
    expect(seen[0]!.path!.length).toBe(uPath.length + 4)
  })

  test("a straight path, or no path, has nothing to relax", () => {
    const straight = solveGuidedLanes(board(), { bundles: [bus({ path: [{ x: -25, y: 0 }, { x: 25, y: 0 }] })], relax: true, pipeline: { relax: cornerCut(3) } })
    expect(straight.report.bundles[0]!.relax).toMatchObject({ kept: "stage1", rechecks: 0 })
    const none = solveGuidedLanes(board(), { bundles: [bus({ path: undefined })], relax: true, pipeline: { relax: cornerCut(3) } })
    expect(none.report.bundles[0]!.relax!.reason).toContain("no path drawn")
  })

  test("the default relaxer (relaxTree) shortens the U and keeps it clean", () => {
    const off = solveGuidedLanes(board([padInCorner]), { bundles: [bus()], relax: false })
    const on = solveGuidedLanes(board([padInCorner]), { bundles: [bus()], relax: true })
    const r = on.report.bundles[0]!
    expect(r.relax!.kept).toBe("relaxed")
    expect(r.totalLength).toBeLessThan(off.report.bundles[0]!.totalLength)
    expect(r.bends).toBeLessThanOrEqual(off.report.bundles[0]!.bends)
  })

  test("a bundle's own relax wins over the phase's; bad options are refused before routing", () => {
    const r = solveGuidedLanes(board(), { bundles: [bus({ relax: false })], relax: true, pipeline: { relax: cornerCut(3) } })
    expect(r.report.bundles[0]!.relax).toBeUndefined()
    const bad = () => solveGuidedLanes(board(), { bundles: [bus({ relax: { geometry: "30" as any } })] })
    expect(bad).toThrow(GuidedLanesError)
    expect(bad).toThrow(/relax\.geometry/)
  })
})

/* ---- Every fixture: with relax on, no bundle's total length or bends rise, and nothing that routed fails ---- */

const FAST = ["G4", "G7", "MATRIX", "DIRECT-TREE", "D3"]
const errorIds = new Set(errorFixtures.map((f) => f.id))

async function capture(f: (typeof allFixtures)[number]) {
  let srj: SimpleRouteJsonInput | undefined
  const lanes = guidedLanes({ bundles: f.bundles })
  // Capture the routing data only; route nothing in tscircuit (the solves below do it twice).
  const algorithmFn = async (s: any) => {
    srj = s
    return lanes(s)
  }
  const c = new RootCircuit()
  // The schematic has no effect on the PCB and is most of the render on some boards (CROSS-2L: 26 of 27 s).
  c.schematicDisabled = true
  c.add(f.board(<autoroutingphase name="lanes" phaseIndex={1} algorithmFn={algorithmFn} />, lanes))
  await c.renderUntilSettled()
  return { srj: srj!, declarations: lanes[DECLARATIONS], circuit: c }
}

describe("relax pipeline on every fixture", () => {
  for (const f of allFixtures) {
    if (errorIds.has(f.id) || (f as { expect?: string }).expect) continue
    const run = FAST.includes(f.id) || SLOW
    test.skipIf(!run)(`${f.id}: length and bends never rise with relax on`, async () => {
      const { srj, declarations, circuit } = await capture(f)
      // A fixture's own relax: false (kept for its drawn shape) is overridden: this checks relaxing itself.
      const base = { bundles: f.bundles.map((b) => ({ ...b, relax: undefined })), circuit, unguided: "pass" as const }
      let off: GuidedLanesReport
      try {
        off = solveGuidedLanes(srj, { ...base, relax: false }, declarations).report
      } catch {
        return // a board stage 1 refuses on its own; relaxing doesn't change that
      }
      // relaxTree (the default) and the corner-cutting stand-in, which backs off more often.
      for (const pipeline of [{}, { relax: cornerCut(3) }]) {
        const on = solveGuidedLanes(srj, { ...base, relax: true, pipeline }, declarations).report
        if (process.env.RELAX_LOG) console.log(f.id, pipeline.relax ? "cut" : "tree", JSON.stringify(on.bundles.map((b, i) => [+off.bundles[i]!.totalLength.toFixed(2), +b.totalLength.toFixed(2), off.bundles[i]!.bends, b.bends, b.relax?.kept, b.relax?.rechecks, b.relax?.reason?.slice(0, 90)])))
        for (const b of on.bundles) {
          // With partial results (brief D-005) a bus stage 1 refuses with relax off is left out of `off`, not the
          // whole phase: there is nothing to compare that bus against, as before when the phase threw.
          const was = off.bundles.find((x) => x.bundle === b.bundle)
          if (!was) continue
          expect(b.totalLength).toBeLessThanOrEqual(was.totalLength + 1e-6)
          expect(b.bends).toBeLessThanOrEqual(was.bends)
          expect(b.relax).toBeDefined()
          expect(b.relax!.lengthBefore).toBeCloseTo(was.totalLength, 9)
        }
      }
    }, SLOW_FIXTURES.includes(f.id) ? SLOW_FIXTURE_TIMEOUT : undefined)
  }
})

describe("tap trees", () => {
  test("MATRIX: the points lines tap in at are held, and the keyboard's trunk relaxes", async () => {
    const f = allFixtures.find((x) => x.id === "MATRIX")!
    const { srj, declarations, circuit } = await capture(f)
    const pins: Pt[][] = []
    const spy: RelaxFn = (input) => (pins.push(input.pinned), relaxTree(input))
    const off = solveGuidedLanes(srj, { bundles: f.bundles, circuit, relax: false }, declarations).report.bundles[0]!
    const on = solveGuidedLanes(srj, { bundles: f.bundles, circuit, relax: true, pipeline: { relax: spy } }, declarations).report.bundles[0]!
    expect(on.relax).toMatchObject({ kept: "relaxed", backedOff: false })
    expect(on.relax!.tapsHeld).toBeGreaterThan(0)
    expect(on.totalLength).toBeLessThan(off.totalLength - 20)
    // The relaxer got the two path ends and every held tap point as pins.
    expect(pins[0]!.length).toBe(2 + on.relax!.tapsHeld!)
  })
})

describe("relaxed routes pass tscircuit's DRC", () => {
  for (const id of ["G4", "G5", "D2", "D4", "MATRIX"])
    test(`${id} with relax on (relaxTree): relaxed, no routing errors, DRC 0`, async () => {
      const f = allFixtures.find((x) => x.id === id)!
      let report: GuidedLanesReport | undefined
      // A fixture's own relax: false (kept for its drawn shape) is overridden here.
      const lanes = guidedLanes({ bundles: f.bundles.map((b) => ({ ...b, relax: true })), onReport: (r) => (report = r) })
      const c = new RootCircuit()
      // The schematic has no effect on the PCB and is most of the render on some boards (CROSS-2L: 26 of 27 s).
      c.schematicDisabled = true
      c.add(f.board(<autoroutingphase name="lanes" phaseIndex={1} algorithmFn={lanes} />, lanes))
      await c.renderUntilSettled()
      const cj = c.getCircuitJson() as any[]
      expect(cj.filter((e) => String(e.type).endsWith("_error")).map((e) => e.message)).toEqual([])
      expect((await runAllRoutingChecks(cj as any)).map((e: any) => e.message)).toEqual([])
      expect(report!.bundles.some((b) => b.relax?.kept === "relaxed")).toBe(true)
    })
})

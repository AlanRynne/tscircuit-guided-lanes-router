import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { headerBoard, headerBundles, HEADER_N } from "../examples/header-rows"
import { dualRowFixtures } from "../examples/dualrow"
import { GuidedLanesError, solveGuidedLanes } from "../src"
import { fixesFor } from "../src/issues"
import { threadLeads, type ThreadObstacle } from "../src/thread"
import { renderWithLanes } from "./fixtures/harness"
import { writePcbSnapshot } from "./fixtures/snapshot"

setDefaultTimeout(60_000)

const vias = (r: { circuitJson: any[] }) => r.circuitJson.filter((e) => e.type === "pcb_via").length
const routingErrors = (r: { errors: any[] }) => r.errors.filter((e) => /^[A-Z_]+ in bundle/.test(e.message ?? ""))

describe("two-row through-hole header: lanes thread between the near row's pads (src/thread.ts)", () => {
  test("ROW2-TH: path auto routes all six lines on one layer, no vias, DRC 0", async () => {
    const r = await renderWithLanes(headerBoard(), headerBundles())
    writePcbSnapshot(r.circuitJson, "snapshots/ROW2-TH.svg")
    expect(routingErrors(r).map((e) => e.message)).toEqual([])
    expect(r.drc.map((e: any) => e.message)).toEqual([])
    expect(r.traces.length).toBe(HEADER_N)
    expect(vias(r)).toBe(0)
    // Each lower-row lane crosses the upper row's line (y = -10 + 1.27) between two of its pads (1.5 mm, 2.54 mm apart).
    const upperY = -10 + 1.27
    const cols = [-3.81, -1.27, 1.27, 3.81]
    for (const t of r.traces) {
      const pts = t.route.filter((q: any) => q.route_type === "wire")
      for (let i = 1; i < pts.length; i++) {
        const [a, b] = [pts[i - 1], pts[i]]
        if ((a.y - upperY) * (b.y - upperY) >= 0 || Math.abs(a.y - b.y) < 1e-9) continue
        const x = a.x + ((upperY - a.y) / (b.y - a.y)) * (b.x - a.x)
        const near = Math.min(...cols.map((c) => Math.abs(c - x)))
        // Through a gap (≥ pad radius + clearance + half width off every column), or into its own upper pad.
        expect(near < 1e-6 || near >= 0.75 + 0.1 + 0.075 - 1e-6).toBe(true)
      }
    }
  })

  test("ROW2-TH-TIGHT: no lane fits between the pads; the refusal says which pad sits behind which, and offers no sub-buses", async () => {
    const r = await renderWithLanes(headerBoard({ pitch: 2.0, pad: 1.7 }), headerBundles())
    const srj = r.srj!
    let err: GuidedLanesError | undefined
    try {
      solveGuidedLanes(srj, { bundles: headerBundles() })
    } catch (e) {
      err = e as GuidedLanesError
    }
    expect(err).toBeInstanceOf(GuidedLanesError)
    // The pad in the way is the bus's own (an upper-row middle pin), so the code is ENTRY_PITCH_TOO_SMALL (README, "When nothing fits").
    expect(err!.code).toBe("ENTRY_PITCH_TOO_SMALL")
    expect(err!.refusal?.kind).toBe("pad-row")
    expect(err!.refusal?.kind === "pad-row" && err!.refusal.through).toBe(true)
    const fixes = fixesFor(err!, { bus: "BUS", path: "auto", maxUncoupled: "15mm" })
    // Through-hole pins: no layer passes under, so no farRow; sub-buses would meet the same row.
    expect(fixes.some((f) => f.kind === "mechanical")).toBe(false)
    const q = fixes.find((f) => f.kind === "design")!
    expect(q.kind === "design" && q.question).toMatch(/behind another row of pads/)
    expect(q.kind === "design" && q.options.map((o) => o.label)).toEqual(["Fan out first (breakout)", "Reassign pins to the near row", "Reach the part from the other side"])
  })

  test("a pad-row refusal at pads on one layer offers farRow first, as a whole guide", () => {
    const err = Object.assign(new GuidedLanesError("OBSTACLE_COLLISION", "BUS", "passes 0 mm from pad p9", "stub of D9"), {
      refusal: { kind: "pad-row" as const, pad: "p1", behind: "p9", through: false },
    })
    const fixes = fixesFor(err, { bus: "BUS", path: "auto" })
    expect(fixes[0]).toEqual({ kind: "mechanical", why: expect.stringContaining("farRow"), guide: { bus: "BUS", path: "auto", farRow: true } })
  })
})

describe("threadLeads", () => {
  // Two rows of round 1.5 mm pads, 2.54 mm apart, the path leaving up (+y); the near row is at y = 2.54.
  const circle = (x: number, y: number, own?: string, lane?: string): ThreadObstacle => ({
    shape: { center: { x, y }, width: 1.5, height: 1.5, circle: true },
    gap: 0.1,
    own: (k) => k === own,
    ...(lane ? { lane } : {}),
  })
  const opts = { u: { x: 0, y: 1 }, width: 0.15, pitch: 0.4, towards: { x: 10, y: 20 }, order: () => 0 as const }

  test("a pad behind another leaves through the gap on the side of the path, past the near row", () => {
    const obstacles = [circle(0, 0, "a"), circle(0, 2.54), circle(2.54, 2.54), circle(-2.54, 2.54)]
    const got = threadLeads([{ key: "a", pos: { x: 0, y: 0 }, e: { x: 0, y: 1 }, half: 0.75 }], obstacles, opts)!
    const lead = got.leads.get("a")!.pts
    const end = lead[lead.length - 1]!
    expect(end.x).toBeCloseTo(1.27, 9)
    expect(end.y).toBeGreaterThan(2.54 + 0.75)
  })

  test("past a pad of another lane, the side keeps the far end's order", () => {
    const obstacles = [circle(0, 0, "a"), circle(0, 2.54, "b", "b"), circle(2.54, 2.54), circle(-2.54, 2.54)]
    const got = threadLeads([{ key: "a", pos: { x: 0, y: 0 }, e: { x: 0, y: 1 }, half: 0.75 }], obstacles, { ...opts, order: () => 1 })!
    const lead = got.leads.get("a")!.pts
    // +1: lane a runs on the +m side of b (m = perpLeft(u) = -x).
    expect(lead[lead.length - 1]!.x).toBeCloseTo(-1.27, 9)
  })

  test("no gap wide enough: no leads (the usual stubs apply and stage 1 refuses)", () => {
    const tight = (x: number, y: number, own?: string): ThreadObstacle => ({ shape: { center: { x, y }, width: 1.8, height: 1.8, circle: true }, gap: 0.1, own: (k) => k === own })
    const obstacles = [tight(0, 0, "a"), tight(0, 2.0), tight(2.0, 2.0), tight(-2.0, 2.0)]
    expect(threadLeads([{ key: "a", pos: { x: 0, y: 0 }, e: { x: 0, y: 1 }, half: 0.9 }], obstacles, opts)).toBeUndefined()
  })
})

describe('farRow with path: "auto"', () => {
  test("ROW2-AUTO: the planner plans the guide, the far row dips on it; the returned guide is the planned path", async () => {
    const f = dualRowFixtures.find((x) => x.id === "ROW2-AUTO")!
    const r = await renderWithLanes(f.board, f.bundles)
    writePcbSnapshot(r.circuitJson, "snapshots/ROW2-AUTO.svg")
    expect(routingErrors(r).map((e) => e.message)).toEqual([])
    expect(r.drc.map((e: any) => e.message)).toEqual([])
    expect(r.traces.length).toBe(16)
    const g = r.report!.guides![0]!
    expect(g.farRow).toBe(true)
    expect(Array.isArray(g.path) && g.path.length).toBeGreaterThanOrEqual(2)
    // Passed back as drawn, it routes the same lines.
    const back = await renderWithLanes(f.board, [g])
    expect(routingErrors(back).map((e) => e.message)).toEqual([])
    expect(back.traces.length).toBe(16)
  })
})

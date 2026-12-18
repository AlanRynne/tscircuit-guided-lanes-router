import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { RootCircuit } from "@tscircuit/core"
import { autoPathBundles, autoPathRowsBoard } from "../examples/auto-path"
import { crossBundles, crossHoleEdgeFixture } from "../examples/cross"
import { allFixtures } from "../examples/fixtures"
import { errorIssue, fixesFor, issueTag, shiftStraight } from "../src/issues"
import { guideOf } from "../src/guide"
import { ERROR_CODES, GuidedLanesError } from "../src/errors"
import { solveGuidedLanes } from "../src"
import { renderWithLanes } from "./fixtures/harness"

setDefaultTimeout(120_000)

const fixture = (id: string) => allFixtures.find((f) => f.id === id)!
const TAG = /\[guided-lanes:v1 ([^\s\]]+) ([A-Z_]+)\]$/

describe("partial results: one bus that can't be routed doesn't blank the phase", () => {
  // H can't fit past the hole as drawn (around: false); V routes.
  const bundles = crossBundles.map((b) => (b.bus === "H" ? { ...b, around: false } : b))

  test("the other bus is routed; the failed one is in report.failed and report.issues", async () => {
    const r = await renderWithLanes(crossHoleEdgeFixture.board, bundles)
    expect(r.report!.failed).toEqual(["H"])
    expect(r.report!.bundles.map((b) => b.bundle)).toEqual(["V"])
    expect(new Set(r.traces.map((t) => t.source_trace_id)).size).toBe(16)
    const err = r.report!.issues!.find((i) => i.severity === "error")!
    expect(err).toMatchObject({ id: "H-1", code: "BUNDLE_DOES_NOT_FIT", bus: "H" })
    // The failed bus keeps its guide as written, so it can be fixed and passed back.
    expect(r.report!.guides![0]).toMatchObject({ bus: "H", around: false })
    // tscircuit marks H's traces missing.
    expect(r.errors.some((e) => e.type === "pcb_trace_missing_error")).toBe(true)
  })

  test("with circuit in the config, the left-out bus's error also reaches circuit JSON, tagged", async () => {
    const r = await renderWithLanes(crossHoleEdgeFixture.board, bundles, {}, true)
    const msgs = r.errors.filter((e) => e.type === "pcb_autorouting_error").map((e) => e.message as string)
    expect(msgs).toHaveLength(1)
    expect(msgs[0]!).toMatch(/^BUNDLE_DOES_NOT_FIT in bundle "H"/)
    expect(msgs[0]!.match(TAG)!.slice(1)).toEqual(["H-1", "BUNDLE_DOES_NOT_FIT"])
  })

  test("strict: all or nothing, as before", async () => {
    const r = await renderWithLanes(crossHoleEdgeFixture.board, bundles, { strict: true })
    expect(r.report).toBeUndefined()
    expect(r.traces).toHaveLength(0)
    const msg = r.errors.find((e) => e.type === "pcb_autorouting_error")!.message as string
    expect(msg.match(TAG)!.slice(1)).toEqual(["H-1", "BUNDLE_DOES_NOT_FIT"])
  })

  test("a phase where nothing routes fails with the first error, tagged", async () => {
    const f = fixture("FIT1")
    const r = await renderWithLanes(f.board, f.bundles)
    const msg = r.errors.find((e) => e.type === "pcb_autorouting_error")!.message as string
    expect(msg).toMatch(/^BUNDLE_DOES_NOT_FIT/)
    expect(msg).toMatch(TAG)
  })
})

describe("issues: each with its fixes", () => {
  test("BUNDLE_DOES_NOT_FIT: a mechanical fix is the whole guide with the stretch moved, and design options", async () => {
    const r = await renderWithLanes(crossHoleEdgeFixture.board, crossBundles.map((b) => (b.bus === "H" ? { ...b, around: false } : b)))
    const err = r.report!.issues!.find((i) => i.severity === "error")!
    const mech = err.fixes.filter((f) => f.kind === "mechanical")
    expect(mech.length).toBeGreaterThan(0)
    for (const m of mech) if (m.kind === "mechanical") expect(m.guide.bus).toBe("H")
    expect(mech.some((m) => m.kind === "mechanical" && m.guide.around === true)).toBe(true)
    expect(err.fixes.some((f) => f.kind === "design" && f.options.length >= 2)).toBe(true)
  })

  test("a mechanical fix routes: the around fix passed back routes H", async () => {
    const bundles = crossBundles.map((b) => (b.bus === "H" ? { ...b, around: false } : b))
    const first = await renderWithLanes(crossHoleEdgeFixture.board, bundles)
    const fix = first.report!.issues!.find((i) => i.bus === "H")!.fixes.find((f) => f.kind === "mechanical" && f.guide.around === true)!
    const again = await renderWithLanes(crossHoleEdgeFixture.board, first.report!.guides!.map((g) => (g.bus === "H" && fix.kind === "mechanical" ? fix.guide : g)))
    expect(again.report!.failed).toBeUndefined()
    expect(again.errors).toEqual([])
  })

  test("a bus that went round something is a warning whose mechanical fix is the guide it was routed on", async () => {
    const r = await renderWithLanes(crossHoleEdgeFixture.board, crossBundles)
    const w = r.report!.issues!.filter((i) => i.bus === "H" && i.code.startsWith("AROUND_"))
    expect(w).toHaveLength(1)
    expect(w[0]!.severity).toBe("warning")
    const fix = w[0]!.fixes[0]!
    expect(fix.kind).toBe("mechanical")
    if (fix.kind === "mechanical") expect(fix.guide).toEqual(r.report!.guides![0]!)
  })

  test("UNCOUPLED_TOO_LONG asks before allowing longer stubs, with the exact limit as a guide that routes", async () => {
    // Bus pins in two rows on J5: a direct bus over U3 needs the far row's stubs 7 mm long; the default is 5 mm.
    const guide = autoPathBundles({ path: "auto" })[0]!
    const r = await renderWithLanes(autoPathRowsBoard, [guide])
    let err: unknown
    try {
      solveGuidedLanes(r.srj!, { bundles: [guide], strict: true })
    } catch (e) {
      err = e
    }
    if (!(err instanceof GuidedLanesError)) throw err
    expect(err.code).toBe("UNCOUPLED_TOO_LONG")
    const d = fixesFor(err, guide).find((f) => f.kind === "design")!
    if (d.kind !== "design") throw new Error("no design fix")
    const allow = d.options[0]!
    expect(allow.label).toBe("Allow 7mm stubs")
    expect(allow.guide).toMatchObject({ bus: "BUS", path: "auto", maxUncoupled: "7mm" })
    const again = await renderWithLanes(autoPathRowsBoard, [allow.guide!])
    expect(again.report!.failed).toBeUndefined()
    expect(again.report!.bundles[0]!.lanes).toHaveLength(8)
  })

  test("AMBIGUOUS_PAD_EXIT asks about pin assignment first, then a breakout, then fanout entry", () => {
    const guide = { bus: "BUS", path: [{ x: 0, y: 0 }, { x: 9, y: 0 }] }
    const fixes = fixesFor(new GuidedLanesError("AMBIGUOUS_PAD_EXIT", "BUS", "pad J1.pin1 faces two ways"), guide)
    const d = fixes.find((f) => f.kind === "design")!
    if (d.kind !== "design") throw new Error("no design fix")
    expect(d.options.map((o) => o.label)).toEqual(["Reassign pins to one side", "Fan out first (breakout)", "Start from given points"])
    expect(d.options[2]!.guide).toEqual({ ...guide, entry: "fanout" })
  })

  test("AMBIGUOUS_PAD_EXIT on a planned guide offers no fanout-entry guide: the planner plans direct entries only", () => {
    const guide = { bus: "BUS", path: "auto" as const }
    const fixes = fixesFor(new GuidedLanesError("AMBIGUOUS_PAD_EXIT", "BUS", "pad J1.pin1 faces two ways"), guide as any)
    const d = fixes.find((f) => f.kind === "design")!
    if (d.kind !== "design") throw new Error("no design fix")
    expect(d.options[2]!.label).toBe("Start from given points")
    expect(d.options[2]!.guide).toBeUndefined()
  })

  test("AMBIGUOUS_PAD_EXIT at a BGA ball asks for a breakout first, and offers no sub-buses", () => {
    const err = Object.assign(new GuidedLanesError("AMBIGUOUS_PAD_EXIT", "BUS", "square or round pads in a cluster with no clear row direction"), { roundPad: true })
    const fixes = fixesFor(err, { bus: "BUS", path: "auto" } as any)
    expect(fixes.some((f) => f.kind === "mechanical")).toBe(false)
    const d = fixes.find((f) => f.kind === "design")!
    if (d.kind !== "design") throw new Error("no design fix")
    expect(d.options.map((o) => o.label)).toEqual(["Fan out first (breakout)", "Reassign pins to the outer rows"])
  })

  test("sub-buses are opt-in: a refusal they might fix asks whether to split, its option the guide with around: \"split\" (D-036)", () => {
    const guide = { bus: "BUS", path: [{ x: 0, y: 0 }, { x: 9, y: 0 }] }
    const split = (g: object, code: string) =>
      fixesFor(new GuidedLanesError(code as any, "BUS", "x"), g as any)
        .flatMap((f) => (f.kind === "design" ? f.options : []))
        .find((o) => o.label === "Split it into sub-buses")
    expect(split(guide, "BUNDLE_DOES_NOT_FIT")).toMatchObject({ label: "Split it into sub-buses", guide: { ...guide, around: "split" } })
    // Never a mechanical fix: a split changes the bus's shape, so the loop doesn't take it alone.
    for (const code of ["BUNDLE_DOES_NOT_FIT", "OBSTACLE_COLLISION", "SEGMENT_TOO_SHORT", "AMBIGUOUS_PAD_EXIT"])
      for (const g of [guide, { ...guide, path: "auto" }])
        expect(fixesFor(new GuidedLanesError(code as any, "BUS", "x"), g as any).some((f) => f.kind === "mechanical" && f.guide.around === "split"), code).toBe(false)
    // Where the error asks how to make room, the split is that question's first option, the autorouter its last.
    const room = fixesFor(new GuidedLanesError("BUNDLE_DOES_NOT_FIT", "BUS", "x"), guide as any).filter((f) => f.kind === "design")
    if (room[0]?.kind !== "design") throw new Error("no make-room question")
    expect(room[0].question).toMatch(/make room/)
    expect(room[0].options.map((o) => o.label)).toEqual(["Split it into sub-buses", "Draw the guide where there is room", "Narrow the bus", "Split it across two layers", "Move what's in the way", "Leave it to the autorouter"])
    expect(room.some((f) => f.kind === "design" && /Split it into sub-buses/.test(f.question))).toBe(false)
    // Elsewhere, a question of its own.
    const q = fixesFor(new GuidedLanesError("OBSTACLE_COLLISION", "BUS", "x"), guide as any).find((f) => f.kind === "design" && /Split it into sub-buses/.test(f.question))
    if (q?.kind !== "design") throw new Error("no split question")
    expect(q.options.map((o) => o.label)).toEqual(["Split it into sub-buses", "Keep it one bus", "Leave it to the autorouter"])
    // A drawn guide's short segment is in the guide itself: every sub-bus would inherit it (brief D-018).
    expect(split(guide, "SEGMENT_TOO_SHORT")).toBeUndefined()
    expect(split({ ...guide, path: "auto" }, "SEGMENT_TOO_SHORT")).toBeDefined()
    // Only "auto" guides split on a pad exit (one sub-bus per pad group).
    expect(split(guide, "AMBIGUOUS_PAD_EXIT")).toBeUndefined()
    expect(split({ ...guide, path: "auto" }, "AMBIGUOUS_PAD_EXIT")).toBeDefined()
    // Not where the user turned around off, already allows splits, or around doesn't apply.
    expect(split({ ...guide, around: false }, "BUNDLE_DOES_NOT_FIT")).toBeUndefined()
    expect(split({ ...guide, around: "split" }, "BUNDLE_DOES_NOT_FIT")).toBeUndefined()
    expect(split({ ...guide, tree: "auto" }, "BUNDLE_DOES_NOT_FIT")).toBeUndefined()
    expect(split(guide, "SKEW_EXCEEDED")).toBeUndefined()
  })

  test("split isn't offered to a 2-line bus, and a bus that sub-buses couldn't route asks the designer (D-030)", () => {
    const err = new GuidedLanesError("BUNDLE_DOES_NOT_FIT", "BUS", "x")
    const auto = { bus: "BUS", path: "auto" } as any
    const split = (fixes: ReturnType<typeof fixesFor>) => fixes.some((f) => f.kind === "design" && f.options.some((o) => o.label === "Split it into sub-buses"))
    expect(split(fixesFor(err, auto, { lines: 2 }))).toBe(false)
    expect(split(fixesFor(err, auto, { lines: 3 }))).toBe(true)
    const after = fixesFor(err, { ...auto, around: "split" }).filter((f) => f.kind === "design")
    const q = after.find((f) => f.kind === "design" && /sub-buses of 2 or more/.test(f.question))
    if (q?.kind !== "design") throw new Error("no question")
    expect(q.options.map((o) => o.label)).toEqual(["Draw a guide", "Leave it to the autorouter"])
  })

  test("boxed in by another bus: route together and first, or first (D-031)", () => {
    const err = new GuidedLanesError("BUNDLE_DOES_NOT_FIT", "S", 'path: "auto": no room for the bundle to leave the start end\'s pads')
    const guide = { bus: "S", path: "auto" } as any
    const saved = fixesFor(err, guide, { blockedBy: [{ bus: "W", saved: true }] })
    expect(saved[0]).toMatchObject({ kind: "mechanical", together: ["W"], guide: { bus: "S", path: "auto", before: ["W"] } })
    const inRun = fixesFor(err, guide, { blockedBy: [{ bus: "W", saved: false }] })
    expect(inRun[0]).toMatchObject({ kind: "mechanical", guide: { before: ["W"] } })
    expect((inRun[0] as any).together).toBeUndefined()
    // Already first: nothing new to offer.
    expect(fixesFor(err, { ...guide, before: ["W"] }, { blockedBy: [{ bus: "W", saved: false }] }).some((f) => f.kind === "mechanical" && /^route it before/.test(f.why))).toBe(false)
    expect(errorIssue(err, "S", guide, { blockedBy: [{ bus: "W", saved: true }] }).what).toMatch(/in its way: W's copper \(saved\)/)
  })

  test("the ladder: a planner refusal offers two layers (no corridor), then asks about split; a drawn guide's refusal offers the planner as a design option", () => {
    const err = (code: string) => new GuidedLanesError(code as any, "BUS", "x")
    const auto = fixesFor(err("BUNDLE_DOES_NOT_FIT"), { bus: "BUS", path: "auto", maxUncoupled: "15mm" } as any)
    // A corridor that doesn't hold the whole bus: two layers is mechanical (the bus kept whole, D-034); split is asked (D-036).
    expect(auto.filter((f) => f.kind === "mechanical").map((f: any) => f.guide.layers ?? f.guide.around)).toEqual([["top", "bottom"]])
    const q = auto.find((f) => f.kind === "design")
    if (q?.kind !== "design") throw new Error("no design question")
    expect(q.options[0]).toMatchObject({ label: "Split it into sub-buses", guide: { bus: "BUS", path: "auto", maxUncoupled: "15mm", around: "split" } })
    const other = fixesFor(err("OBSTACLE_COLLISION"), { bus: "BUS", path: "auto", maxUncoupled: "15mm" } as any)
    expect(other.some((f) => f.kind === "mechanical")).toBe(false)
    expect(other.find((f) => f.kind === "design" && /sub-buses/.test(f.question))).toMatchObject({ options: [{ guide: { bus: "BUS", path: "auto", around: "split" } }, {}, {}] })
    const drawn = { bus: "BUS", path: [{ x: 0, y: 0 }, { x: 9, y: 0 }] }
    for (const code of ["BUNDLE_DOES_NOT_FIT", "SEGMENT_TOO_SHORT", "OBSTACLE_COLLISION"]) {
      const fixes = fixesFor(err(code), drawn as any)
      const planner = fixes.flatMap((f) => (f.kind === "design" ? f.options : [])).find((o) => o.guide?.path === "auto")
      expect(planner?.guide, code).toEqual({ ...drawn, path: "auto" })
      // Never mechanical: a drawn guide is the user's intent (D-001).
      expect(fixes.some((f) => f.kind === "mechanical" && f.guide.path === "auto"), code).toBe(false)
    }
    // A planned guide isn't offered the planner again, and a tree isn't offered it at all.
    expect(auto.flatMap((f) => (f.kind === "design" ? f.options : [])).some((o) => o.guide?.path === "auto" && o.guide.around !== "split")).toBe(false)
    expect(fixesFor(err("BUNDLE_DOES_NOT_FIT"), { ...drawn, tree: "auto" } as any).flatMap((f) => (f.kind === "design" ? f.options : [])).some((o) => o.guide?.path === "auto")).toBe(false)
  })

  test("a planned bus that fails keeps path: \"auto\" in its returned guide, so it loops back to the same plan", () => {
    expect(guideOf({ bus: "BUS", autoPath: true, maxUncoupled: "15mm" } as any)).toEqual({ bus: "BUS", path: "auto", maxUncoupled: "15mm" })
  })

  test("every error has at least one fix", () => {
    for (const code of Object.keys(ERROR_CODES) as (keyof typeof ERROR_CODES)[])
      expect(fixesFor(new GuidedLanesError(code, "B", "x"), { bus: "B" }).length, code).toBeGreaterThan(0)
  })

  test("the tag is short: the issue's id and code", () => {
    expect(issueTag({ id: "DATA-1", code: "BUNDLE_DOES_NOT_FIT" })).toBe("[guided-lanes:v1 DATA-1 BUNDLE_DOES_NOT_FIT]")
  })

  test("RootCircuit has the db the left-out errors go into", () => {
    expect(typeof (new RootCircuit() as unknown as { db: { pcb_autorouting_error: { insert: unknown } } }).db.pcb_autorouting_error.insert).toBe("function")
  })
})

describe("shiftStraight", () => {
  test("an end straight moves with its end, so the next segment keeps its 45°", () => {
    const path = [{ x: 0, y: 0 }, { x: 0, y: -8 }, { x: 3, y: -11 }, { x: 3, y: -20 }]
    const out = shiftStraight(path, 0, 1.36)!
    expect(out[0]!.x).toBeCloseTo(1.36)
    expect(out[1]!.x).toBeCloseTo(1.36)
    // Segment 1 still runs at 45°.
    expect(Math.abs(out[2]!.x - out[1]!.x)).toBeCloseTo(Math.abs(out[2]!.y - out[1]!.y))
    expect(out[3]).toEqual(path[3])
  })
})

describe("ends wired in different orders (D-033)", () => {
  const order = (crossings: number) => ({ crossings, pairs: 6, parts: ["J7", "U1"] as [string, string], start: ["J7.1", "J7.2", "J7.3", "J7.4"], end: ["U1.4", "U1.3", "U1.2", "U1.1"], wireEnd: ["J7.1", "J7.2", "J7.3", "J7.4"] })
  const guide = { bus: "B", path: "auto" as const }

  test("any refusal of a bus whose lanes must cross asks the designer: rewire, flip (a mirror), or leave it", () => {
    const err = new GuidedLanesError("SWAP_NO_ROOM", "B", "no room")
    err.laneOrder = order(6)
    const q = errorIssue(err, "B", guide).fixes.find((f) => f.kind === "design" && f.question.startsWith("The two ends are wired in different orders"))! as any
    expect(q.question).toContain("every one of the 6 pairs of lanes crosses (one end is the mirror image of the other)")
    expect(q.options.map((o: any) => o.label)).toEqual(["Rewire U1", "Flip J7 to the other side", "Split it into sub-buses", "Leave it to the autorouter"])
    expect(q.options[0].consequence).toContain("U1.4, U1.3, U1.2, U1.1 (left to right as the lanes arrive) to J7.1, J7.2, J7.3, J7.4")
  })

  test("no flip when flipping wouldn't help; swaps offered where they are off; one question, not two", () => {
    const err = new GuidedLanesError("LANE_ORDER_MISMATCH", "B", "crossed")
    err.laneOrder = order(3)
    const qs = errorIssue(err, "B", { ...guide, swaps: "off" }).fixes.filter((f) => f.kind === "design")
    expect(qs.length).toBe(1)
    expect((qs[0] as any).options.map((o: any) => o.label)).toEqual(["Rewire U1", "Swap lanes on the way", "Split it into sub-buses", "Leave it to the autorouter"])
    // The split (by pad groups, on a planned bus) is one more option of that question, never mechanical (D-036).
    expect(errorIssue(err, "B", { ...guide, swaps: "off" }).fixes.some((f) => f.kind === "mechanical" && f.guide.around === "split")).toBe(false)
  })
})

describe("two layers for a planned bus (D-034)", () => {
  test("path auto with no corridor for the whole bus is offered `layers` first; not when the pads leave no room, nor for 3 lines", () => {
    const err = new GuidedLanesError("BUNDLE_DOES_NOT_FIT", "B", 'path: "auto" found no corridor 6.45 mm wide (plus 0.1 mm clearance each side) from (0, 0) to (9, 9) on top or bottom')
    const fix = errorIssue(err, "B", { bus: "B", path: "auto" }, { lines: 15 }).fixes.find((f) => f.kind === "mechanical")! as any
    expect(fix.guide).toEqual({ bus: "B", path: "auto", layers: ["top", "bottom"] })
    const pads = new GuidedLanesError("BUNDLE_DOES_NOT_FIT", "B", 'path: "auto": no room for the bundle to leave the start end\'s pads straight on any layer they are on')
    expect(errorIssue(pads, "B", { bus: "B", path: "auto" }, { lines: 15 }).fixes.some((f) => f.kind === "mechanical" && (f as any).guide.layers)).toBe(false)
    expect(errorIssue(err, "B", { bus: "B", path: "auto" }, { lines: 3 }).fixes.some((f) => f.kind === "mechanical" && (f as any).guide.layers)).toBe(false)
  })
})

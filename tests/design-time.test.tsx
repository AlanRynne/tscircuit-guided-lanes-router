import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { readFileSync } from "node:fs"
import Ajv from "ajv"
import { autoPathBoard, autoPathBundles, autoPathViasBoard } from "../examples/auto-path"
import { lanesPhase } from "../examples/lib"
import { splitBoard, splitPath } from "../examples/split"
import { guidedLanes, solveGuidedLanes, suggestPinOrder, type BundleInput } from "../src"
import { checkBoard, summary } from "../src/cli"
import { p7Board, P7_ALL } from "../mixer/p7"

const P7_LISTING = P7_ALL.map((l) => l.name)

setDefaultTimeout(240_000)

const validate = new Ajv({ allErrors: true, strict: false }).compile(JSON.parse(readFileSync("schema/lanes-file.schema.json", "utf8")))

/** A path: "auto" board with its lanes phase on these guides. */
const boardOf = (make: typeof autoPathBoard, bundles: BundleInput[]) => {
  const phase = guidedLanes({ bundles })
  return make(lanesPhase(phase))
}

describe("design time (D-025)", () => {
  for (const [id, make] of [
    ["AUTO-PATH", autoPathBoard],
    ["AUTO-PATH-VIAS", autoPathViasBoard],
  ] as const)
    test(`${id}: check writes the guide's grade and runners-up that route, each a different guide`, async () => {
      const file = await checkBoard(boardOf(make, autoPathBundles({ path: "auto" })))
      expect(validate(file)).toBe(true)
      const e = file.buses.BUS!
      expect(e.status).toBe("routed")
      expect(e.quality?.grade).toMatch(/[A-F]/)
      expect(e.candidates?.length).toBeGreaterThan(0)
      expect(e.candidates!.length).toBeLessThanOrEqual(2)
      const scores = e.candidates!.map((c) => c.quality.score)
      expect([...scores].sort((a, b) => b - a)).toEqual(scores)
      const paths = [e.guide, ...e.candidates!.map((c) => c.guide)].map((g) => JSON.stringify(g.path))
      expect(new Set(paths).size).toBe(paths.length)
      expect(summary(file).some((l) => l.startsWith("  candidate 1:"))).toBe(true)
      // Taking a runner-up: put its guide in the bus's entry. It routes, to the grade it was listed with.
      for (const c of e.candidates!) {
        expect(c.guide.path).not.toBe("auto")
        const again = await checkBoard(boardOf(make, [c.guide]), { candidates: 0 })
        expect(again.buses.BUS!.status).toBe("routed")
        expect(again.buses.BUS!.quality?.score).toBe(c.quality.score)
        expect(again.buses.BUS!.candidates).toBeUndefined()
      }
    })

  test("a build (no candidates asked) routes once and reports none", async () => {
    const file = await checkBoard(boardOf(autoPathBoard, autoPathBundles({ path: "auto" })), { candidates: 0 })
    expect(file.buses.BUS!.candidates).toBeUndefined()
    expect(file.buses.BUS!.quality).toBeDefined()
  })

  test("candidates leave the router's pick unchanged (srj12 sample 007)", () => {
    const srj = JSON.parse(readFileSync(new URL("./fixtures/srj12-sample007.json", import.meta.url), "utf8"))
    const bundles = [{ bus: srj.buses[0].busId, path: "auto" as const, maxUncoupled: "15mm" }]
    const a = solveGuidedLanes(srj, { bundles })
    const b = solveGuidedLanes(srj, { bundles, candidates: 2 })
    expect(b.report.guides).toEqual(a.report.guides)
    expect(a.report.bundles[0]!.candidates).toBeUndefined()
  })
})

describe("design time: a refused bus's options, tried (D-035)", () => {
  // A drawn guide straight between two holes that hold half the bus: refused as one layer, and nothing goes round.
  const refused = () => splitBoard()(lanesPhase(guidedLanes({ bundles: [{ bus: "DATA", path: splitPath, around: false }] })))

  test("check routes the bus's other ways against the rest of the phase and lists those that route, graded", async () => {
    const file = await checkBoard(refused())
    expect(validate(file)).toBe(true)
    const e = file.buses.DATA!
    expect(e.status).toBe("failed")
    expect(e.issues[0]!.severity).toBe("error")
    expect(e.candidates?.length).toBeGreaterThan(0)
    // Best first: grade, then score.
    const ranks = e.candidates!.map((c) => `${c.quality.grade}${String(999 - c.quality.score).padStart(3, "0")}`)
    expect([...ranks].sort()).toEqual(ranks)
    // Two layers, half the lanes on each, along the drawn guide: through the gap.
    const two = e.candidates!.find((c) => c.guide.layers)
    expect(two?.what).toMatch(/two layers/)
    expect(two!.guide.path).toEqual(splitPath)
    // Every way tried is either a candidate or in `tried` with its refusal; the summary prints both.
    for (const t of e.tried ?? []) expect(t.refused).toMatch(/^[A-Z_]+: /)
    // Sub-buses: every split plan is tried, each listed on its own (2 and 3 parts here).
    expect((e.tried ?? []).filter((t) => /^sub-buses .*: \d parts/.test(t.what)).length).toBe(2)
    expect(summary(file).some((l) => /^  candidate 1: [A-F] \d+, /.test(l))).toBe(true)
    // Taking one: its guide in the bus's entry routes, to the grade it was listed with.
    const again = await checkBoard(splitBoard()(lanesPhase(guidedLanes({ bundles: [two!.guide] }))), { candidates: 0 })
    expect(again.buses.DATA!.status).toBe("routed")
    expect(again.buses.DATA!.quality?.score).toBe(two!.quality.score)
  })

  test("a build (no candidates asked) tries nothing more", async () => {
    const file = await checkBoard(refused(), { candidates: 0 })
    expect(file.buses.DATA!.status).toBe("failed")
    expect(file.buses.DATA!.candidates).toBeUndefined()
    expect(file.buses.DATA!.tried).toBeUndefined()
  })
})

describe("design time: a bus split into sub-buses takes its best-graded split (D-039)", () => {
  // Six lines straight across, a block in their middle: planned, the bus routes as sub-buses either side.
  const pad = (name: string, y: number) => ({ name, pointsToConnect: [{ x: -10, y, layer: "top" }, { x: 10, y, layer: "top" }] })
  const srj: any = {
    layerCount: 2,
    minTraceWidth: 0.15,
    obstacles: [{ type: "rect", layers: ["top", "bottom"], center: { x: 0, y: 0 }, width: 2, height: 0.8, connectedTo: [] }],
    bounds: { minX: -20, maxX: 20, minY: -20, maxY: 20 },
    connections: Array.from({ length: 6 }, (_, i) => pad(`c${i}`, i - 2.5)),
    buses: [{ busId: "B", connectionNames: Array.from({ length: 6 }, (_, i) => `c${i}`), traceWidth: 0.2 }],
  }
  const bundles: BundleInput[] = [{ bus: "B", path: "auto", around: "split" }]
  const worst = (r: any) => Math.min(...r.bundles.map((b: any) => b.quality.score))

  test("no other split that routed grades better than the pick, and a build routes the same parts", () => {
    const design = solveGuidedLanes(srj, { bundles, candidates: 2 }).report
    expect(design.bundles.every((b) => b.around?.kind === "split")).toBe(true)
    const splits = (design.options?.B?.candidates ?? []).filter((c) => /^sub-buses/.test(c.what ?? ""))
    expect(splits.length).toBeGreaterThan(0)
    const rank = (q: { grade: string; score: number }) => `${q.grade}${String(999 - q.score).padStart(3, "0")}`
    const pick = design.bundles.map((b) => rank(b.quality!)).sort().at(-1)!
    for (const c of splits) expect(rank(c.quality) >= pick).toBe(true)
    // The guide check hands back replays at build time, no candidates asked.
    const build = solveGuidedLanes(srj, { bundles: [design.guides![0]!] }).report
    expect(build.bundles.map((b) => b.lanes.map((l) => l.connection).sort())).toEqual(design.bundles.map((b) => b.lanes.map((l) => l.connection).sort()))
    expect(worst(build)).toBe(worst(design))
  })
})

describe("a planned bus refused before it is planned", () => {
  // Planning it again without the buses near it (D-041's blame) is refused the same way; that refusal used to
  // escape the issue list, and the lanes file showed the bus as "skipped" with no issues.
  test("the lanes file has its error as the bus's issue", async () => {
    // A bus between two headers asked to tap: no part holds a row for a tap tree.
    const file = await checkBoard(boardOf(autoPathBoard, autoPathBundles({ path: "auto", entry: "taps" })), { candidates: 0 })
    const e = file.buses.BUS!
    expect(e.status).toBe("failed")
    expect(e.issues.map((i) => i.code)).toEqual(["AUTO_NO_ROW"])
  })

  test("issues name traces as the board does, not by trace id", async () => {
    const end = [{ x: -28.07, y: 30.5 }, { x: -28.07, y: 35.5 }]
    const file = await checkBoard(p7Board(<autoroutingphase name="lanes" phaseIndex={0} algorithmFn={guidedLanes({ bundles: [{ bus: "STRIPS", entry: "taps", tree: "auto", path: end }] })} />), { candidates: 0 })
    const i = file.buses.STRIPS!.issues[0]!
    expect(i.code).toBe("TREE_NO_ROUTE")
    expect(i.what).toContain("CH3_B")
    expect(i.what).not.toMatch(/source_trace_\d/)
  })
})

describe('path: "auto" guesses a tap tree (the mixer, from no drawn guide)', () => {
  // The mixer's bus as a designer sets it up, with no guide: the lane pitch of its breakout row, and its bend cost.
  const auto = { bus: "STRIPS", path: "auto", pcbTraceSpacing: "0.4mm", tree: { bendCost: "5mm" } } as BundleInput
  const phaseOf = (b: BundleInput) => <autoroutingphase name="lanes" phaseIndex={0} algorithmFn={guidedLanes({ bundles: [b] })} />

  test("the row wired in listing order: refused, with the guess and the rewiring it needs", async () => {
    const file = await checkBoard(p7Board(phaseOf(auto), P7_LISTING), { candidates: 0 })
    const e = file.buses.STRIPS!
    expect(e.status).toBe("failed")
    const fix = e.issues[0]!.fixes.find((f) => f.kind === "design" && f.options.some((o) => o.label === "Rewire the row"))
    expect(fix).toBeDefined()
    const guide = (fix as any).options[0].guide as BundleInput
    expect(guide.entry).toBe("taps")
    expect(guide.branches!.length).toBeGreaterThan(3)
  })

  test("rewired as the guess asks, it routes every line with no vias, and its guide routes the same", async () => {
    const first = await checkBoard(p7Board(phaseOf(auto), P7_LISTING), { candidates: 0 })
    const guide = (first.buses.STRIPS!.issues[0]!.fixes.find((f) => f.kind === "design") as any).options[0].guide as BundleInput
    const { order } = await suggestPinOrder(p7Board(phaseOf(guide), P7_LISTING), guide)
    const file = await checkBoard(p7Board(phaseOf(auto), order), { candidates: 0 })
    const e = file.buses.STRIPS!
    expect(e.status).toBe("routed")
    expect(e.issues.filter((i) => i.severity === "error")).toEqual([])
    expect(e.guide.path).not.toBe("auto")
    expect(e.guide.branches!.length).toBeGreaterThan(3)
    // Written back, the guess is a drawn tree: it routes as it did.
    const again = await checkBoard(p7Board(phaseOf({ ...e.guide, relax: false } as BundleInput), order), { candidates: 0 })
    expect(again.buses.STRIPS!.status).toBe("routed")
  })
})

import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { crossHoleFixture, crossHolePairFixture } from "../examples/cross"
import { allFixtures } from "../examples/fixtures"
import { bundleFromInput } from "../src/bundle"
import { guideOf, partsGuideOf } from "../src/guide"
import { renderWithLanes } from "./fixtures/harness"
import { roundTrip } from "./helpers/roundtrip"

setDefaultTimeout(120_000)

const fixture = (id: string) => allFixtures.find((f) => f.id === id)!

describe("report.guides: the guide each bundle was routed on, ready to pass back", () => {
  test("a fork round a hole comes back as the bus in parts, and the parts route the same copper", async () => {
    const { first, again, diff } = await roundTrip(crossHoleFixture)
    expect(first.errors).toEqual([])
    const [h, v] = first.report!.guides!
    expect(h!.parts!.map((p) => p.lines.length)).toEqual([8, 8])
    expect(v!.parts!.length).toBe(2)
    expect(h!.path).toBeUndefined()
    // Every part of a bus carries the whole bus's guide.
    const hParts = first.report!.bundles.filter((b) => b.around?.of === "H")
    expect(hParts.every((b) => JSON.stringify(b.guide) === JSON.stringify(h))).toBe(true)
    expect(again!.errors).toEqual([])
    expect(diff).toEqual([])
    // Given as parts, a bus is routed as drawn: no around plan of its own.
    expect(again!.report!.bundles.every((b) => b.around === undefined)).toBe(true)
  })

  test("a three-way fork round two holes round-trips too", async () => {
    const { first, again, diff } = await roundTrip(crossHolePairFixture)
    expect(first.report!.guides![0]!.parts!.length).toBe(3)
    expect(again!.errors).toEqual([])
    expect(diff).toEqual([])
  })

  test("a split into sub-buses (E11 with around: \"split\") round-trips", async () => {
    const e11 = fixture("E11")
    const { first, again, diff } = await roundTrip({ ...e11, bundles: e11.bundles.map((b) => ({ ...b, around: "split" as const })) })
    expect(first.report!.bundles[0]!.around!.kind).toBe("split")
    expect(first.report!.guides![0]!.parts!.flatMap((p) => p.lines).length).toBe(4)
    expect(again!.errors).toEqual([])
    expect(diff).toEqual([])
  })

  test("a relaxed guide comes back relaxed: the guide is what was routed, not what was drawn", async () => {
    const r = await renderWithLanes(fixture("G4").board, fixture("G4").bundles)
    const b = r.report!.bundles[0]!
    expect(b.relax?.kept).toBe("relaxed")
    expect(b.guide!.path).not.toEqual(fixture("G4").bundles[0]!.path)
  })

  test("a guide holds no rule read from the board: no width, pitch or clearance the config didn't give", () => {
    const g = guideOf(
      { bus: "D", path: [{ x: 0, y: 0 }, { x: 5, y: 0 }], declared: { kind: "bus", name: "D", pcbTraceSpacing: "3w" }, guardNetId: "n1", autoPath: true, resolvedStackup: {} as never },
      { bus: "D", path: [{ x: 0, y: 0 }, { x: 5, y: 1 }], layer: "top", plannedVias: { a: { x: 1, y: 1 } }, vias: [], lines: ["a"], part: "1" },
    )
    expect(g).toEqual({ bus: "D", path: [{ x: 0, y: 0 }, { x: 5, y: 1 }], layer: "top", vias: { a: { x: 1, y: 1 } } })
  })

  test("a planned tree comes back as its geometry, without the planner", () => {
    const g = guideOf(
      { bus: "M", entry: "taps", tree: "auto", path: [{ x: 0, y: 0 }, { x: 9, y: 0 }] },
      { bus: "M", entry: "taps", path: [{ x: 0, y: 0 }, { x: 9, y: 0 }], branches: [[{ x: 3, y: 4 }, { x: 3, y: 0 }]], tapPoints: { a: { x: 3, y: 2 } } },
    )
    expect(g.tree).toBeUndefined()
    expect(g.branches).toEqual([[{ x: 3, y: 4 }, { x: 3, y: 0 }]])
    expect(g.tapPoints).toEqual({ a: { x: 3, y: 2 } })
  })

  test("a single part carrying every lane (a detour) is just the bus on that guide", () => {
    const path = [{ x: 0, y: 0 }, { x: 2, y: 2 }]
    expect(partsGuideOf({ bus: "D" }, [{ lines: ["a", "b"], cfg: { bus: "D", path, lines: ["a", "b"] } }])).toEqual({ bus: "D", path })
  })

  test("vias by connection name become each line's planned via", () => {
    const cfg = bundleFromInput({ bus: "M", entry: "taps", vias: { a: { x: 1, y: 2 } } })
    expect(cfg.vias).toEqual([])
    expect(cfg.plannedVias).toEqual({ a: { x: 1, y: 2 } })
  })

  test("parts must split the bus's connections exactly", async () => {
    const [h, v] = crossHoleFixture.bundles
    const r = await renderWithLanes(crossHoleFixture.board, [{ ...h!, path: undefined, parts: [{ lines: ["nope"], path: h!.path as never }] }, v!], { strict: true })
    expect(r.errors.map((e) => e.message).some((m) => /^CONFIG_INVALID in bundle "H".*not in the bus: nope/.test(m))).toBe(true)
  })
})

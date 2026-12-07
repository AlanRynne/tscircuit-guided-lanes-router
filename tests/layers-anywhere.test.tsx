import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { layerTreeFixtures } from "../examples/layers-anywhere"
import { renderWithLanes, type RenderResult } from "./fixtures/harness"

setDefaultTimeout(120_000)

/** Layer changes anywhere in a tap tree: rows before taps, rows on branches, taps on their line's layer. */

const results = new Map<string, RenderResult>()
const fx = (id: string) => layerTreeFixtures.find((f) => f.id === id)!
beforeAll(async () => {
  for (const f of layerTreeFixtures) results.set(f.id, await renderWithLanes(f.board, f.bundles, f.options))
})
const get = (id: string) => results.get(id)!
/** A trace's wire layers in order, runs merged. */
const layersOf = (t: any) => t.route.filter((p: any) => p.route_type === "wire").map((p: any) => p.layer).filter((l: string, i: number, a: string[]) => i === 0 || a[i - 1] !== l)
const traceOf = (r: RenderResult, conn: string) => r.traces.filter((t: any) => t.connection_name === conn)

describe("layer changes in tap trees: LA fixtures", () => {
  for (const f of layerTreeFixtures)
    test(`${f.id} ${f.title}: routes, DRC 0`, () => {
      const r = get(f.id)
      expect(r.errors.map((e) => e.message)).toEqual([])
      expect(r.drc.filter((e: any) => !/not connected/.test(e.message)).map((e: any) => e.message)).toEqual([])
      expect(r.report!.bundles[0]!.viaRows?.length).toBe(1)
    })

  test("LA1: lanes on the trunk before the row take its via; later taps join on bottom, TP5 through a tap via", () => {
    const r = get("LA1")
    const b = r.report!.bundles[0]!
    const vias = new Map(b.lanes.map((l) => [l.connection, (l.vias ?? []).map((v) => `${v.from}>${v.to}`)]))
    // T1–T3 tap before x = -14 (top) and go through the row; T4 and T6 are bottom pads past it; T5 is a top pad past it.
    const names = r.srj!.connections.map((c) => c.name)
    expect(vias.get(names[0]!)).toEqual(["top>bottom"])
    expect(vias.get(names[1]!)).toEqual(["top>bottom"])
    expect(vias.get(names[2]!)).toEqual(["top>bottom"])
    expect(vias.get(names[3]!)).toEqual([])
    expect(vias.get(names[4]!)).toEqual(["top>bottom"])
    expect(vias.get(names[5]!)).toEqual([])
    for (const k of [3, 5]) expect(traceOf(r, names[k]!).flatMap(layersOf)).toEqual(["bottom"])
  })

  test("LA2: the branch's lanes run bottom then top; the trunk's own taps stay on top", () => {
    const r = get("LA2")
    const names = r.srj!.connections.map((c) => c.name)
    for (const k of [2, 3, 4]) expect(traceOf(r, names[k]!).flatMap(layersOf)).toEqual(["bottom", "top"])
    for (const k of [0, 1, 5]) expect(traceOf(r, names[k]!).flatMap(layersOf)).toEqual(["top"])
  })

  test("LA4: the swap block on the bottom branch crosses under on top", () => {
    const sw = get("LA4").report!.bundles[0]!.swaps!
    expect(sw.length).toBe(1)
    expect(sw[0]!.under).toBe("top")
    expect(sw[0]!.line).toBe(1)
  })
})

describe("layer changes in tap trees: refusals and warnings", () => {
  test("a branch that arrives on another layer than its parent is LAYER_MISMATCH", async () => {
    const f = fx("LA2")
    const branch = [{ x: -36, y: 11, layer: "bottom" }, { x: -4, y: 11 }, { x: -4, y: 0 }]
    const r = await renderWithLanes(f.board, [{ ...f.bundles[0]!, branches: [branch] }])
    expect(r.errors.map((e) => e.message).join("\n")).toMatch(/LAYER_MISMATCH.*branch 0 arrives on bottom, but its parent runs on top/)
  })

  test("a tap that joins inside a via row is SEGMENT_TOO_SHORT", async () => {
    const f = fx("LA1")
    // Move the change to x = -4, where TP4 (bottom, x = -4) joins.
    const path = [{ x: -34, y: 0 }, { x: -4, y: 0, layer: "bottom" }, { x: 26, y: 0 }]
    const r = await renderWithLanes(f.board, [{ ...f.bundles[0]!, path }])
    expect(r.errors.map((e) => e.message).join("\n")).toMatch(/SEGMENT_TOO_SHORT.*joins within the via row/)
  })

  test("a matched bus with uneven via counts gets a warning", async () => {
    const f = fx("LA1")
    const r = await renderWithLanes(f.board, [{ ...f.bundles[0]!, maxLengthSkew: "100mm" } as any])
    expect(r.errors.map((e) => e.message)).toEqual([])
    expect(r.report!.bundles[0]!.warnings?.join("\n")).toMatch(/lanes take 0 to 1 vias/)
  })
})

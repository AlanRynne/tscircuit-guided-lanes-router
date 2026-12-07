import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { dualRowFixtures, row2Board, row2Bundle } from "../examples/dualrow"
import { renderWithLanes, type RenderResult } from "./fixtures/harness"
import { expandFarRows } from "../src/dualrow"
import { GuidedLanesError } from "../src"

setDefaultTimeout(30_000)

const cache = new Map<string, Promise<RenderResult>>()
const render = (id: string) => {
  if (!cache.has(id)) {
    const f = dualRowFixtures.find((x) => x.id === id)!
    cache.set(id, renderWithLanes(f.board, f.bundles, f.options))
  }
  return cache.get(id)!
}
const routingErrors = (r: RenderResult) => r.errors.filter((e) => /^[A-Z_]+ in bundle/.test(e.message ?? ""))
const vias = (r: RenderResult) => r.circuitJson.filter((e) => e.type === "pcb_via")
/** A lane's bottom-layer copper length (its dip), from its trace's wire points. */
const dipLength = (t: any) => {
  let s = 0
  const pts = t.route.filter((q: any) => q.route_type === "wire")
  for (let i = 1; i < pts.length; i++) if (pts[i].layer === "bottom" && pts[i - 1].layer === "bottom") s += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
  return s
}
const ROW_A = -1.5 + 15
const ROW_B = 1.5 + 15

describe("farRow: a bus into a two-row connector", () => {
  for (const id of ["ROW2-IN", "ROW2-STAGGER", "ROW2-OUT"])
    test(`${id}: routes every line with DRC 0, one escape via per far-row line`, async () => {
      const r = await render(id)
      expect(routingErrors(r).map((e) => e.message)).toEqual([])
      expect(r.drc.map((e: any) => e.message)).toEqual([])
      expect(r.traces.length).toBe(16)
      // 8 vias in the dip's via row, 8 escape vias.
      expect(vias(r).length).toBe(16)
      expect(r.report!.bundles.map((b) => b.bundle).sort()).toEqual(["DATA~far", "DATA~near"])
    })

  test("ROW2-IN: the dip is short (it starts just before the connector), and escape vias sit between the rows", async () => {
    const r = await render("ROW2-IN")
    const far = r.traces.filter((t) => t.route.some((q: any) => q.layer === "bottom"))
    expect(far.length).toBe(8)
    for (const t of far) expect(dipLength(t)).toBeLessThan(10)
    const escapes = vias(r).filter((v) => v.x > ROW_A)
    expect(escapes.length).toBe(8)
    for (const v of escapes) expect(v.x).toBeLessThan(ROW_B)
    // As close to the far pad as the via-to-pad clearance allows: pad inner edge 16.0, via 0.3, gap 0.1.
    for (const v of escapes) expect(v.x).toBeCloseTo(16 - 0.1 - 0.15, 6)
    // The far row's lengths include the escape stub: every far lane is the same length.
    const fb = r.report!.bundles.find((b) => b.bundle === "DATA~far")!
    expect(fb.skew).toBeLessThan(1e-6)
  })

  test("ROW2-STAGGER: 0.6 mm escape vias stagger in two columns, nearest the pad first", async () => {
    const r = await render("ROW2-STAGGER")
    const xs = [...new Set(vias(r).filter((v) => v.x > ROW_A).map((v) => +v.x.toFixed(3)))].sort()
    expect(xs.length).toBe(2)
    expect(Math.max(...xs)).toBeCloseTo(16 - 0.1 - 0.3, 6)
    expect(r.report!.bundles.find((b) => b.bundle === "DATA~far")!.skew).toBeLessThan(1e-6)
  })

  test("ROW2-OUT: escape vias sit behind the far row", async () => {
    const r = await render("ROW2-OUT")
    const esc = vias(r).filter((v) => v.x > ROW_A)
    expect(esc.length).toBe(8)
    for (const v of esc) expect(v.x).toBeGreaterThan(ROW_B + 0.5)
  })

  test("ROW2-PLAIN: without farRow the router refuses the connector", async () => {
    const r = await render("ROW2-PLAIN")
    expect(routingErrors(r)[0]?.message).toStartWith("LANE_ORDER_MISMATCH")
  })

  test("ROW2-CLOSE: rows too close for the escape vias → ROWS_TOO_CLOSE; outside routes the same board", async () => {
    const r = await render("ROW2-CLOSE")
    expect(routingErrors(r)[0]?.message).toStartWith("ROWS_TOO_CLOSE")
    const out = await renderWithLanes(row2Board({ rowGap: 1.8 }), [row2Bundle({ escape: "outside", viaDiameter: 0.6, viaHoleDiameter: 0.3 })])
    expect(routingErrors(out).map((e) => e.message)).toEqual([])
    expect(out.drc).toEqual([])
  })

  test("farRow.viaToPad widens the via-to-pad gap", async () => {
    const r = await renderWithLanes(row2Board(), [row2Bundle({ viaToPad: 0.25 })])
    expect(routingErrors(r).map((e) => e.message)).toEqual([])
    for (const v of vias(r).filter((v) => v.x > ROW_A)) expect(v.x).toBeCloseTo(16 - 0.25 - 0.15, 6)
  })
})

describe("farRow: config", () => {
  const srjOf = async () => (await renderWithLanes(row2Board(), [row2Bundle(true)])).srj!
  const code = (fn: () => unknown) => {
    try {
      fn()
    } catch (e) {
      return (e as GuidedLanesError).code
    }
    return "none"
  }
  test("refuses what it doesn't combine with, and values under the board's rules", async () => {
    const srj = await srjOf()
    expect(code(() => expandFarRows(srj, [{ ...row2Bundle(true), layers: ["top", "bottom"] }]))).toBe("CONFIG_CONFLICT")
    expect(code(() => expandFarRows(srj, [{ ...row2Bundle(true), entry: "taps" }]))).toBe("CONFIG_CONFLICT")
    expect(code(() => expandFarRows(srj, [row2Bundle({ viaToPad: 0.01 })]))).toBe("CONFIG_CONFLICT")
    expect(code(() => expandFarRows(srj, [row2Bundle({ viaDiameter: 0.1 })]))).toBe("CONFIG_CONFLICT")
    expect(code(() => expandFarRows(srj, [row2Bundle({ layer: "top" })]))).toBe("CONFIG_CONFLICT")
    expect(code(() => expandFarRows(srj, [row2Bundle({ escape: "under" as any })]))).toBe("CONFIG_INVALID")
    expect(code(() => expandFarRows(srj, [{ ...row2Bundle(true), path: [{ x: 9, y: 0 }, { x: 12, y: 0 }] }]))).toBe("SEGMENT_TOO_SHORT")
  })

  test("a bundle without farRow passes through untouched", async () => {
    const srj = await srjOf()
    const b = [{ ...row2Bundle(), swaps: "off" as const }]
    const x = expandFarRows(srj, b)
    expect(x.srj).toBe(srj)
    expect(x.bundles).toBe(b)
  })
})

import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { layerFixtures } from "../examples/layers"
import { checkFit, GuidedLanesError, laneOffset, solveGuidedLanes, type BundleConfig, type SimpleRouteJsonInput } from "../src"
import { dist, type Pt } from "../src/geometry"
import { renderWithLanes, type RenderResult } from "./fixtures/harness"
import { writePcbSnapshot } from "./fixtures/snapshot"

setDefaultTimeout(60_000)

/** Phase 3 brief H: via rows where a bundle changes layer (src/viarow.ts, stage 1 in src/router.ts). */

const results = new Map<string, RenderResult>()
beforeAll(async () => {
  for (const f of layerFixtures) {
    const r = await renderWithLanes(f.board, f.bundles, f.options)
    writePcbSnapshot(r.circuitJson, `snapshots/${f.id}.svg`)
    results.set(f.id, r)
  }
})
const get = (id: string) => results.get(id)!

/** Each trace's wires, by layer, as polylines (a via splits them). */
const runs = (t: any) => {
  const out: { layer: string; pts: Pt[] }[] = []
  for (const p of t.route) {
    if (p.route_type !== "wire") continue
    const last = out[out.length - 1]
    if (last && last.layer === p.layer) last.pts.push({ x: p.x, y: p.y })
    else out.push({ layer: p.layer, pts: [{ x: p.x, y: p.y }] })
  }
  return out
}

/** Where the lanes on `layer` cross the vertical line x = x0, sorted by y, with their connection names. */
const crossings = (r: RenderResult, x0: number, layer: string) => {
  const hits: { y: number; name: string }[] = []
  for (const t of r.traces)
    for (const run of runs(t)) {
      if (run.layer !== layer) continue
      for (let i = 0; i < run.pts.length - 1; i++) {
        const a = run.pts[i]!
        const b = run.pts[i + 1]!
        if ((a.x - x0) * (b.x - x0) <= 0 && a.x !== b.x) hits.push({ y: a.y + ((x0 - a.x) * (b.y - a.y)) / (b.x - a.x), name: t.connection_name })
      }
    }
  return hits.sort((p, q) => p.y - q.y)
}

describe("via rows: fixtures L1–L4", () => {
  for (const f of layerFixtures)
    test(`${f.id} ${f.title}: routes, DRC 0, one via per lane top → bottom, pitch exact and order kept either side`, () => {
      const r = get(f.id)
      expect(r.errors.map((e) => e.message)).toEqual([])
      expect(r.drc.map((e: any) => e.message)).toEqual([])
      const b = r.report!.bundles[0]!
      expect(b.viaRows?.length).toBe(1)
      for (const l of b.lanes) expect(l.vias?.map((v) => [v.from, v.to])).toEqual([["top", "bottom"]])
      // Each trace: one via, the run before it on top and the run after it on bottom.
      for (const t of r.traces) {
        expect(t.route.filter((p: any) => p.route_type === "via").length).toBe(1)
        expect(runs(t).map((x) => x.layer)).toEqual(["top", "bottom"])
      }
      const at = b.viaRows![0]!.at
      const reach = b.viaRows![0]!.length / 2 + 1
      const before = crossings(r, at.x - reach, "top")
      const after = crossings(r, at.x + reach, "bottom")
      expect(before.length).toBe(b.lanes.length)
      expect(after.length).toBe(b.lanes.length)
      for (const side of [before, after]) side.slice(1).forEach((h, i) => expect(h.y - side[i]!.y).toBeCloseTo(b.pitch, 9))
      expect(after.map((h) => h.name)).toEqual(before.map((h) => h.name))
    })

  test("L1: wide pitch, one row of vias on the lane lines at the change", () => {
    const b = get("L1").report!.bundles[0]!
    expect(b.viaRows![0]).toMatchObject({ rows: 1, rowPitch: b.pitch, from: "top", to: "bottom" })
    const vias = b.lanes.map((l) => l.vias![0]!.at).sort((p, q) => p.y - q.y)
    vias.forEach((v, i) => {
      expect(v.x).toBeCloseTo(0, 9)
      expect(v.y).toBeCloseTo(laneOffset(i, 4, b.pitch), 9)
    })
  })

  test("L2: a pitch tighter than the via staggers two rows, spread wider than the bus, vias kept apart by the board's rules", () => {
    const r = get("L2")
    const b = r.report!.bundles[0]!
    const row = b.viaRows![0]!
    expect(row.rows).toBe(2)
    expect(row.rowPitch).toBeGreaterThan(b.pitch)
    const vias = b.lanes.map((l) => l.vias![0]!.at)
    for (let i = 0; i < vias.length; i++)
      for (let k = i + 1; k < vias.length; k++) expect(dist(vias[i]!, vias[k]!) - 0.7).toBeGreaterThanOrEqual((r.srj!.minPadEdgeToPadEdgeClearance ?? 0.1) - 1e-9)
    expect(new Set(vias.map((v) => v.x.toFixed(6))).size).toBe(2)
  })

  test("L3: the pair keeps its gap and zero skew; the skew report includes the via barrels", () => {
    const r = get("L3")
    const b = r.report!.bundles[0]!
    expect(b.kind).toBe("pair")
    expect(b.skew).toBeLessThan(1e-9)
    for (const l of b.lanes) expect(l.viaLength).toBeCloseTo(1.53 + 2 * 0.035, 9)
    expect(b.skewWithVias).toBeCloseTo(b.skew, 9)
  })

  test("L4: relaxing keeps the layer change where it was and routes the row again", () => {
    const b = get("L4").report!.bundles[0]!
    expect(b.relax?.kept).toBe("relaxed")
    expect(b.relax!.lengthAfter).toBeLessThan(b.relax!.lengthBefore)
    expect(b.viaRows![0]!.at).toEqual({ x: 0, y: 6 })
  })
})

describe("via rows: refusals and the fit check", () => {
  const srj = () => get("L1").srj!
  const L1 = layerFixtures.find((f) => f.id === "L1")!.bundles[0]!
  const route = (bundle: BundleConfig, data: SimpleRouteJsonInput = srj(), checkFit = true) => {
    try {
      solveGuidedLanes(data, { bundles: [bundle], relax: false, checkFit })
      return "ok"
    } catch (e) {
      return e instanceof GuidedLanesError ? e.code : String(e)
    }
  }
  const across = (layer: string, at = 0) => [{ x: -25, y: 0 }, { x: at, y: 0, layer }, { x: 25, y: 0 }]

  test("a layer the board doesn't have is UNKNOWN_LAYER; a one-layer board refuses any change", () => {
    expect(route({ ...L1, path: across("inner1") })).toBe("UNKNOWN_LAYER")
    expect(route({ ...L1, path: across("bottom") }, { ...srj(), layerCount: 1 })).toBe("UNKNOWN_LAYER")
  })

  test("a change at a corner, or at the last point, is UNSUPPORTED_ANGLE", () => {
    expect(route({ ...L1, path: [{ x: -25, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 5, layer: "bottom" }, { x: 25, y: 5 }] })).toBe("UNSUPPORTED_ANGLE")
    expect(route({ ...L1, path: [{ x: -25, y: 0 }, { x: 25, y: 0, layer: "bottom" }] })).toBe("UNSUPPORTED_ANGLE")
  })

  test("a row with no room on its straight is SEGMENT_TOO_SHORT", () => {
    const dogleg = [{ x: -25, y: 0 }, { x: -5, y: 0 }, { x: -4.8, y: 0.2, layer: "bottom" }, { x: 0, y: 5 }, { x: 20, y: 5 }, { x: 25, y: 0 }]
    expect(route({ ...L1, path: dogleg })).toBe("SEGMENT_TOO_SHORT")
  })

  test("pads on the wrong layer for their end are LAYER_MISMATCH", () => {
    // Without the change, the far pads (on bottom) don't match a top bundle.
    expect(route({ ...L1, path: [{ x: -25, y: 0 }, { x: 25, y: 0 }] })).toBe("LAYER_MISMATCH")
  })

  test("a path layer that disagrees with the bundle's layer is CONFIG_CONFLICT", () => {
    expect(route({ ...L1, layer: "bottom", path: [{ x: -25, y: 0, layer: "top" }, { x: 25, y: 0 }] })).toBe("CONFIG_CONFLICT")
  })

  test("fit check: each stretch is checked on its own layer, the via row on both", () => {
    const blocker = (x: number, y: number, layer: string) => ({ type: "rect" as const, layers: [layer], center: { x, y }, width: 0.4, height: 0.4, connectedTo: [] })
    const fit = (extra: ReturnType<typeof blocker>) => checkFit({ ...srj(), obstacles: [...srj().obstacles, extra] }, L1, 0)
    expect(fit(blocker(-10, 0.5, "top")).misfits.length).toBe(1)
    // Bottom copper beside the top stretch, and top copper beside the bottom one, are no obstacle.
    expect(fit(blocker(-10, 0.5, "bottom")).misfits.length).toBe(0)
    expect(fit(blocker(10, 0.5, "top")).misfits.length).toBe(0)
    expect(fit(blocker(10, 0.5, "bottom")).misfits.length).toBe(1)
    // At the row, either layer blocks a via, and stage 1 agrees.
    for (const layer of ["top", "bottom"]) {
      const o = blocker(0, 0.9, layer)
      expect(fit(o).misfits.length).toBe(1)
      expect(route(L1, { ...srj(), obstacles: [...srj().obstacles, o] }, false)).toBe("OBSTACLE_COLLISION")
    }
  })
})

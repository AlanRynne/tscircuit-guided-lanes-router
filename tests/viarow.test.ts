import { describe, expect, test } from "bun:test"
import { laneOffset, layerChanges, placeViaRow, type ViaRowInput } from "../src"
import { dist, pointSegDist, segSegDist } from "../src/geometry"

const row = (N: number, pitch: number, extra: Partial<ViaRowInput> = {}) =>
  placeViaRow({
    at: { x: 10, y: 5 },
    dir: { x: 1, y: 0 },
    lanes: Array.from({ length: N }, (_, i) => ({ name: `L${i}`, offset: laneOffset(i, N, pitch) })),
    pitch,
    via: { pad: 0.3, hole: 0.2 },
    clearance: { viaToVia: 0.1, holeToHole: 0.1, viaToTrace: 0.1 },
    from: "top",
    to: "bottom",
    width: 0.15,
    ...extra,
  })

/** Every rule inside the row, checked from its output. */
function checkRow(r: ReturnType<typeof row>, inp: { pad: number; w: number; gap: number }) {
  const vias = r.lanes.map((l) => l.pts[l.via]!)
  for (let i = 0; i < vias.length; i++)
    for (let k = i + 1; k < vias.length; k++) expect(dist(vias[i]!, vias[k]!)).toBeGreaterThanOrEqual(inp.pad + inp.gap - 1e-6)
  r.lanes.forEach((a, i) =>
    r.lanes.forEach((b, k) => {
      if (i === k) return
      for (let j = 0; j < b.pts.length - 1; j++) expect(pointSegDist(vias[i]!, b.pts[j]!, b.pts[j + 1]!)).toBeGreaterThanOrEqual(inp.pad / 2 + inp.w / 2 + inp.gap - 1e-6)
      if (k < i) return
      for (let j = 0; j < a.pts.length - 1; j++)
        for (let q = 0; q < b.pts.length - 1; q++) {
          if ((j < a.via) !== (q < b.via)) continue
          expect(segSegDist(a.pts[j]!, a.pts[j + 1]!, b.pts[q]!, b.pts[q + 1]!)).toBeGreaterThanOrEqual(inp.w + inp.gap - 1e-6)
        }
    }),
  )
}

describe("placeViaRow", () => {
  test("one row at a wide pitch, vias on the lanes, centred on the vertex", () => {
    const r = row(4, 0.5)
    expect(r.rows).toBe(1)
    expect(r.rowPitch).toBe(0.5)
    r.vias.forEach((v, i) => {
      expect(v.at.x).toBeCloseTo(10)
      expect(v.at.y).toBeCloseTo(5 + laneOffset(i, 4, 0.5))
    })
    expect(r.halfWidth).toBeCloseTo(0.75 + 0.15)
    // The row's ends sit on each lane's own line, length/2 either side.
    for (const l of r.lanes) {
      expect(l.pts[0]!.x).toBeCloseTo(10 - r.length / 2)
      expect(l.pts[l.pts.length - 1]!.x).toBeCloseTo(10 + r.length / 2)
    }
    checkRow(r, { pad: 0.3, w: 0.15, gap: 0.1 })
  })

  test("a pitch tighter than the via spreads the lanes; one row once the spread holds the vias side by side", () => {
    const r = row(8, 0.3)
    expect(r.rows).toBe(1)
    expect(r.rowPitch).toBeGreaterThanOrEqual(0.4)
    checkRow(r, { pad: 0.3, w: 0.15, gap: 0.1 })
  })

  test("a via wider than the spread staggers, keeping lane order", () => {
    const r = row(8, 0.3, { via: { pad: 0.8, hole: 0.4 } })
    expect(r.rows).toBe(2)
    expect(r.rowPitch).toBeGreaterThan(0.3)
    const ys = r.vias.map((v) => v.at.y)
    expect([...ys].sort((a, b) => a - b)).toEqual(ys)
    // The lanes return to their exact offsets at both ends.
    r.lanes.forEach((l, i) => {
      expect(l.pts[0]!.y).toBeCloseTo(5 + laneOffset(i, 8, 0.3))
      expect(l.pts[l.pts.length - 1]!.y).toBeCloseTo(5 + laneOffset(i, 8, 0.3))
    })
    checkRow(r, { pad: 0.8, w: 0.15, gap: 0.1 })
  })

  test("a big via at a tight pitch takes two rows; a wide via-to-via gap three", () => {
    const r = row(6, 0.3, { via: { pad: 0.8, hole: 0.4 } })
    expect(r.rows).toBe(2)
    checkRow(r, { pad: 0.8, w: 0.15, gap: 0.1 })
    const r3 = row(6, 0.3, { clearance: { viaToVia: 0.6, holeToHole: 0.1, viaToTrace: 0.1 } })
    expect(r3.rows).toBe(3)
    const vias = r3.vias.map((v) => v.at)
    for (let i = 0; i < vias.length; i++) for (let k = i + 1; k < vias.length; k++) expect(dist(vias[i]!, vias[k]!)).toBeGreaterThanOrEqual(0.9 - 1e-6)
  })

  test("a pair keeps symmetric offsets through a staggered row", () => {
    const r = row(2, 0.25, { via: { pad: 0.8, hole: 0.4 } })
    expect(r.rows).toBe(2)
    const len = r.lanes.map((l) => l.pts.slice(1).reduce((s, q, i) => s + dist(l.pts[i]!, q), 0))
    expect(Math.abs(len[0]! - len[1]!)).toBeLessThan(1e-9)
    checkRow(r, { pad: 0.8, w: 0.15, gap: 0.1 })
  })

  test("any direction", () => {
    const r = row(4, 0.3, { dir: { x: 1, y: 1 } })
    checkRow(r, { pad: 0.3, w: 0.15, gap: 0.1 })
  })
})

describe("layerChanges", () => {
  test("a vertex's layer holds until the next that names another", () => {
    const { layers, changes } = layerChanges([{ x: 0, y: 0 }, { x: 1, y: 0, layer: "bottom" }, { x: 2, y: 0 }, { x: 3, y: 0, layer: "bottom" }, { x: 4, y: 0, layer: "top" }], "top")
    expect(layers).toEqual(["top", "bottom", "bottom", "bottom", "top"])
    expect(changes.map((c) => [c.index, c.from, c.to])).toEqual([[1, "top", "bottom"], [4, "bottom", "top"]])
  })
})

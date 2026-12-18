import { describe, expect, test } from "bun:test"
import { solveGuidedLanes } from "../src"
import { minSegmentLength } from "../src/bundle"

// Eight lines from 0.5 mm pads (pin rows at both ends) along a straight guide, at the bus pitch given.
const n = 8
const pad = (name: string, y: number) => ({ name, pointsToConnect: [{ x: -10, y, layer: "top" }, { x: 10, y, layer: "top" }] })
const padRect = (x: number, y: number, name: string) => ({ type: "rect", layers: ["top"], center: { x, y }, width: 1.2, height: 0.25, connectedTo: [name] })
const srj: any = {
  layerCount: 2,
  minTraceWidth: 0.15,
  obstacles: Array.from({ length: n }, (_, i) => [padRect(-10.6, (i - 3.5) * 0.5, `c${i}`), padRect(10.6, (i - 3.5) * 0.5, `c${i}`)]).flat(),
  bounds: { minX: -20, maxX: 20, minY: -20, maxY: 20 },
  connections: Array.from({ length: n }, (_, i) => pad(`c${i}`, (i - 3.5) * 0.5)),
  buses: [{ busId: "B", connectionNames: Array.from({ length: n }, (_, i) => `c${i}`), traceWidth: 0.15 }],
}
const path = [{ x: -8, y: 0 }, { x: 8, y: 0 }]
const solve = (pcbTraceSpacing: string, guide: any = { bus: "B", path, pcbTraceSpacing }) => solveGuidedLanes(srj, { bundles: [guide] })
const segments = (s: any) => (s.traces as any[]).flatMap((t) => t.route.slice(1).map((p: any, k: number) => [t.route[k], p]).filter(([a, b]: any) => a.route_type === "wire" && b.route_type === "wire"))

describe("short jogs off 45° where the bus's pitch differs from its pads' (D-040)", () => {
  test("0.4 mm lanes from 0.5 mm pads: the jogs too short for 45° join at a shallower angle, the minimum long", () => {
    const s = solve("0.4mm")
    const r = s.report
    expect(r.failed ?? []).toEqual([])
    expect(r.bundles[0]!.shallowJogs?.length).toBeGreaterThan(0)
    expect(r.issues!.map((i) => i.code)).toContain("SHALLOW_JOGS")
    const lmin = minSegmentLength(0.15)
    const segs = segments(s)
    const len = ([a, b]: any) => Math.hypot(b.x - a.x, b.y - a.y)
    const off45 = segs.filter(([a, b]: any) => {
      const deg = ((Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI + 360) % 45
      return len([a, b]) > 1e-6 && Math.min(deg, 45 - deg) > 0.5
    })
    // Every jog off 45° is the minimum long, so no segment outside the pads is under it.
    expect(off45.length).toBeGreaterThan(0)
    for (const g of off45) expect(len(g)).toBeCloseTo(lmin, 6)
    // The guide it hands back routes the same copper.
    const again = solveGuidedLanes(srj, { bundles: [{ ...r.guides![0]!, relax: false }] })
    expect(segments(again)).toEqual(segs)
  })

  test("only as a last try: at the pads' pitch, or where snapping clears the jogs, every jog stays at 45°", () => {
    expect(solve("0.5mm").report.bundles[0]!.shallowJogs).toBeUndefined()
    const snapped = solve("0.3mm").report.bundles[0]!
    expect(snapped.snapped).toBeDefined()
    expect(snapped.shallowJogs).toBeUndefined()
  })
})

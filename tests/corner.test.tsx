import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { cornerFixtures, CORNER_PINS, PEEL_PINS, WRAP_PINS } from "../examples/corner"
import { cornerLeads, leadEnd } from "../src/corner"
import { padCrowd } from "../src/router"
import { dir, isMultipleOf45, segSegDist, turnDeg, type Pt } from "../src/geometry"
import { renderWithLanes } from "./fixtures/harness"

setDefaultTimeout(60_000)

const render = (id: string) => {
  const f = cornerFixtures.find((x) => x.id === id)!
  return renderWithLanes(f.board, f.bundles, f.options)
}
const wires = (t: any): Pt[] => t.route.filter((p: any) => p.route_type === "wire").map((p: any) => ({ x: p.x, y: p.y }))

/** No two lines come closer than the clearance (here 0.5 mm pitch less a 0.15 mm width: well above 0.1). */
const minGap = (traces: any[]) => {
  let gap = Infinity
  const lines = traces.map(wires)
  for (let i = 0; i < lines.length; i++)
    for (let j = i + 1; j < lines.length; j++)
      for (let a = 1; a < lines[i]!.length; a++)
        for (let b = 1; b < lines[j]!.length; b++) gap = Math.min(gap, segSegDist(lines[i]![a - 1]!, lines[i]![a]!, lines[j]![b - 1]!, lines[j]![b]!))
  return gap
}

describe("corner ends (examples/corner.tsx)", () => {
  for (const [id, n] of [
    ["CORNER", CORNER_PINS.length],
    ["CORNER-WRAP", WRAP_PINS.length],
    ["CORNER-PEEL", PEEL_PINS.length],
  ] as const)
    test(`${id}: every line routes, DRC clean, no swap block, every turn 45° or 90°`, async () => {
      const r = await render(id)
      expect(r.errors).toEqual([])
      expect(r.drc).toEqual([])
      expect(r.traces.length).toBe(n)
      const b = r.report!.bundles[0]!
      expect(b.swaps ?? []).toEqual([])
      for (const t of r.traces) {
        const l = wires(t)
        for (let i = 1; i < l.length; i++) expect(isMultipleOf45(dir(l[i - 1]!, l[i]!))).toBe(true)
        for (let i = 1; i < l.length - 1; i++) expect(Math.abs(turnDeg(dir(l[i - 1]!, l[i]!), dir(l[i]!, l[i + 1]!)))).toBeLessThanOrEqual(90 + 1e-6)
      }
      expect(minGap(r.traces)).toBeGreaterThan(0.15 + 0.1 - 1e-6)
    })

  test('CORNER: path: "auto" routes the first plan (no retries)', async () => {
    const r = await render("CORNER")
    expect(r.report!.bundles[0]!.autoPath!.tries).toBeUndefined()
  })
})

describe("cornerLeads", () => {
  // Two pins facing up (front), two facing right (side) and one facing down (back), leaving upwards.
  const pads = [
    { key: "t1", pos: { x: 0, y: 2 }, e: { x: 0, y: 1 }, half: 0.4 },
    { key: "t2", pos: { x: 0.5, y: 2 }, e: { x: 0, y: 1 }, half: 0.4 },
    { key: "r1", pos: { x: 2, y: 1 }, e: { x: 1, y: 0 }, half: 0.4 },
    { key: "r2", pos: { x: 2, y: 0.5 }, e: { x: 1, y: 0 }, half: 0.4 },
    { key: "b1", pos: { x: 1.8, y: -1 }, e: { x: 0, y: -1 }, half: 0.4 },
  ]
  const u = { x: 0, y: 1 }

  test("undefined when every pad faces one way", () => {
    expect(cornerLeads(pads.slice(0, 2), u, 0.5, 0.2)).toBeUndefined()
  })

  test("front pads get none; side pads nest outwards, the one nearest the front innermost; back pads wrap outside them", () => {
    const leads = cornerLeads(pads, u, 0.5, 0.2)!
    expect(leads.has("t1")).toBe(false)
    const x = (k: string) => leadEnd(leads.get(k)!).x
    expect(x("r2") - x("r1")).toBeCloseTo(0.5, 9)
    expect(x("b1") - x("r2")).toBeCloseTo(0.5, 9)
    // The back pad's lead goes down past its pad, right past the chip, then up.
    const b = leads.get("b1")!.pts
    expect(Math.min(...b.map((q) => q.y))).toBeLessThan(-1 - 0.4)
    expect(dir(b[b.length - 2]!, b[b.length - 1]!).y).toBeGreaterThan(0)
  })

  test("a pad facing 135° off the path is refused (undefined)", () => {
    expect(cornerLeads([...pads.slice(0, 2), { key: "d", pos: { x: 0, y: 0 }, e: { x: Math.SQRT1_2, y: -Math.SQRT1_2 }, half: 0.4 }], u, 0.5, 0.2)).toBeUndefined()
  })
})

describe("padCrowd: which end of a QFP side pin faces its own chip", () => {
  // A 4-sided chip: 6 pins a side at 0.5 mm, 2.1 mm from the centre (examples/corner.tsx's U1).
  const along = (k: number) => (k - 2.5) * 0.5
  const rect = (x: number, y: number, w: number, h: number) => ({ type: "rect" as const, layers: ["top"], center: { x, y }, width: w, height: h, connectedTo: [] })
  const obstacles = [
    ...Array.from({ length: 6 }, (_, k) => rect(-2.1, along(k), 0.8, 0.28)),
    ...Array.from({ length: 6 }, (_, k) => rect(2.1, along(k), 0.8, 0.28)),
    ...Array.from({ length: 6 }, (_, k) => rect(along(k), -2.1, 0.28, 0.8)),
    ...Array.from({ length: 6 }, (_, k) => rect(along(k), 2.1, 0.28, 0.8)),
  ]
  const crowd = padCrowd({ obstacles, connections: [], layerCount: 2, minTraceWidth: 0.15, bounds: { minX: -9, maxX: 9, minY: -9, maxY: 9 } } as any)
  const pad = { point: {} as any, pos: { x: -2.1, y: 0.25 }, shape: { width: 0.8, height: 0.28 } as any, layers: ["top"], label: "p" }

  test("towards the chip: its neighbouring sides' pins; away from it: none", () => {
    expect(crowd(pad, { x: 1, y: 0 }, 0.4)).toBeGreaterThanOrEqual(2)
    expect(crowd(pad, { x: -1, y: 0 }, 0.4)).toBe(0)
  })
})

import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { allFixtures } from "../examples/fixtures"
import { autoPathBoard, autoPathBundles, AUTO_N } from "../examples/auto-path"
import { renderWithLanes } from "./fixtures/harness"
import { dir, isMultipleOf45, type Pt } from "../src/geometry"
import { readFileSync } from "fs"
import { formatGuides, solveGuidedLanes, suggestGuides } from "../src"
import { splitEnds } from "../src/autopath"
import { Pads } from "../examples/lib"
import type { ReactElement } from "react"

setDefaultTimeout(30_000)

const render = (id: string) => {
  const f = allFixtures.find((x) => x.id === id)!
  return renderWithLanes(f.board, f.bundles, f.options)
}

describe('planned guides (path: "auto", examples/auto-path.tsx)', () => {
  test("without a path the straight line runs into the part between the headers", async () => {
    const r = await render("AUTO-PATH-OFF")
    expect(r.errors[0]?.message ?? "").toMatch(/^OBSTACLE_COLLISION/)
  })

  test('path: "auto" plans an octilinear guide around U3 and routes on it cleanly', async () => {
    const r = await render("AUTO-PATH")
    expect(r.errors).toEqual([])
    expect(r.drc).toEqual([])
    expect(r.traces.length).toBe(AUTO_N)
    const planned = r.report!.bundles[0]!.autoPath!
    expect(planned).toBeDefined()
    const path = planned.path as Pt[]
    expect(path.length).toBeGreaterThan(2)
    // Every straight is a multiple of 45°.
    for (let i = 1; i < path.length; i++) expect(isMultipleOf45(dir(path[i - 1]!, path[i]!))).toBe(true)
    // It leaves J1 to the right and enters J2 from the left, square to both headers.
    expect(dir(path[0]!, path[1]!)).toEqual({ x: 1, y: 0 })
    expect(dir(path[path.length - 2]!, path[path.length - 1]!)).toEqual({ x: 1, y: 0 })
    // It keeps clear of U3's pads (the 4×4 grid spans ±5.1 mm around the origin).
    const crosses = path.some((q, i) => i > 0 && Math.max(Math.abs(q.y), Math.abs(path[i - 1]!.y)) < 5.1 && Math.min(q.x, path[i - 1]!.x) < 5 && Math.max(q.x, path[i - 1]!.x) > -5)
    expect(crosses).toBe(false)
  })

  test("the planned guide, passed back as a drawn path, routes the same", async () => {
    const auto = await render("AUTO-PATH")
    const path = auto.report!.bundles[0]!.autoPath!.path
    const drawn = await renderWithLanes(autoPathBoard, autoPathBundles({ path }))
    expect(drawn.errors).toEqual([])
    expect(drawn.traces.map((t: any) => t.route)).toEqual(auto.traces.map((t: any) => t.route))
  })

  test('path: "auto" refuses a taps bundle with no row end (both ends are rows: nothing to tap)', async () => {
    const r = await renderWithLanes(autoPathBoard, autoPathBundles({ path: "auto", entry: "taps" }))
    expect(r.errors[0]?.message ?? "").toMatch(/^AUTO_NO_ROW .*no part holds one pad of every line/)
  })
})

describe('planned guides with layer changes (path: "auto")', () => {
  test("a wall of top-side pads: the guide drops to bottom through a via row and comes back up", async () => {
    const r = await render("AUTO-PATH-VIAS")
    expect(r.errors).toEqual([])
    expect(r.drc).toEqual([])
    expect(r.traces.length).toBe(AUTO_N)
    const path = r.report!.bundles[0]!.autoPath!.path
    expect(path.filter((q) => q.layer).map((q) => q.layer)).toEqual(["bottom", "top"])
    expect(r.traces.reduce((k, t: any) => k + t.route.filter((p: any) => p.route_type === "via").length, 0)).toBe(2 * AUTO_N)
  })

  // tscircuit-autorouter's srj12 bus-routing samples (MIT): a 19-line HDMI bus to a 2.54 mm header with top-side
  // parts between them. Each needed a hand-drawn guide that drops to bottom by the HDMI connector.
  for (const n of ["007", "008", "009", "010"])
    test(`srj12 sample ${n}: planned with one via row, all 19 lines routed`, () => {
      const srj = JSON.parse(readFileSync(new URL(`./fixtures/srj12-sample${n}.json`, import.meta.url), "utf8"))
      const { traces, report } = solveGuidedLanes(srj, { bundles: [{ bus: srj.buses[0].busId, path: "auto", maxUncoupled: "15mm" }] })
      expect(new Set(traces.map((t) => t.connection_name)).size).toBe(19)
      const planned = report.bundles[0]!.autoPath!
      expect(planned.path.filter((q) => q.layer).map((q) => q.layer)).toEqual(["bottom"])
      expect(traces.reduce((k, t) => k + t.route.filter((p) => p.route_type === "via").length, 0)).toBe(19)
    })

  // Pins on two sides of a QFP corner: the guide leaves along the average exit (the diagonal between them) and
  // each pin gets its own lead onto it (src/corner.ts), so the first plan routes.
  test("QFP corner pins: per-pin leads, all lines routed on the first plan", () => {
    const { traces, report } = solveGuidedLanes(cornerSrj() as any, { bundles: [{ bus: "B0", path: "auto", maxUncoupled: "15mm" }] })
    expect(traces.length).toBe(5)
    const planned = report.bundles[0]!.autoPath!
    expect(planned.tries).toBeUndefined()
    const d = { x: planned.path[1]!.x - planned.path[0]!.x, y: planned.path[1]!.y - planned.path[0]!.y }
    expect(d.x).toBeCloseTo(d.y, 6)
  })

  test("suggestGuides on a direct-entry bus returns the planned guide, layer vertex included", () => {
    const srj = JSON.parse(readFileSync(new URL("./fixtures/srj12-sample007.json", import.meta.url), "utf8"))
    const g = suggestGuides(srj, { bus: srj.buses[0].busId, maxUncoupled: "15mm" })
    expect(g.branches).toEqual([])
    expect(g.plan).toBeUndefined()
    expect(g.path.filter((q: any) => q.layer).map((q: any) => q.layer)).toEqual(["bottom"])
    expect(formatGuides(g)).toContain('layer: "bottom"')
  })
})

/** A 5-line bus from a QFP's corner (3 pins on its top side, 2 on its right) to a header above and to the right. */
function cornerSrj() {
  const qfp = [
    { x: 2.5, y: 4, w: 0.3, h: 1.5 },
    { x: 3.0, y: 4, w: 0.3, h: 1.5 },
    { x: 3.5, y: 4, w: 0.3, h: 1.5 },
    { x: 4, y: 3.0, w: 1.5, h: 0.3 },
    { x: 4, y: 2.5, w: 1.5, h: 0.3 },
  ]
  const obstacles: unknown[] = []
  const connections: unknown[] = []
  qfp.forEach((q, i) => {
    const h = { x: 10 + i * 2.54, y: 25, w: 1.0, h: 1.8 }
    const name = `L${i}`
    for (const [p, id] of [[q, `U1_${i}`], [h, `J1_${i}`]] as const)
      obstacles.push({ type: "rect", layers: ["top"], center: { x: p.x, y: p.y }, width: p.w, height: p.h, connectedTo: [name, id] })
    connections.push({ name, pointsToConnect: [{ x: q.x, y: q.y, layer: "top", pcb_port_id: `U1_${i}` }, { x: h.x, y: h.y, layer: "top", pcb_port_id: `J1_${i}` }] })
  })
  // The rest of the QFP's two sides.
  for (let k = 0; k < 6; k++) obstacles.push({ type: "rect", layers: ["top"], center: { x: -1.5 + k * 0.5, y: 4 }, width: 0.3, height: 1.5, connectedTo: [`nc_t${k}`] })
  for (let k = 0; k < 6; k++) obstacles.push({ type: "rect", layers: ["top"], center: { x: 4, y: 2.0 - k * 0.5 }, width: 1.5, height: 0.3, connectedTo: [`nc_r${k}`] })
  return { layerCount: 2, minTraceWidth: 0.15, bounds: { minX: -10, maxX: 30, minY: -10, maxY: 30 }, obstacles, connections, buses: [{ busId: "B0", connectionNames: connections.map((c: any) => c.name) }] }
}

describe("splitting a bundle's pads into its two ends", () => {
  // A long column (x = 0, y = 0..15) wired to a short row beside its bottom: the column's top pads are nearer the
  // row's pads than the column's own first pad, which nearest-pad splitting got wrong.
  const pad = (x: number, y: number) => ({ pos: { x, y } }) as any
  const pairs = Array.from({ length: 6 }, (_, k) => [pad(0, 15 - 3 * k), pad(3 + 0.5 * k, 1)])
  test("one pad of each lane at each end, whatever the order the pads are listed in", () => {
    const listed = pairs.map((p, k) => (k % 2 ? [p[1], p[0]] : p))
    const [A, B] = splitEnds(listed)
    expect(A.every((q) => q.pos.x === 0)).toBe(true)
    expect(B.every((q) => q.pos.y === 1)).toBe(true)
  })

  // A chip's 0.5 mm pin column beside a 2.54 mm header column (srj05 breakout): both ends run the same way, so a
  // 2-means split cut across them and put half chip, half header at each end.
  test("a fine-pitch column beside a long header column: each end is one column", () => {
    const side = Array.from({ length: 17 }, (_, k) => [pad(0, -4 + 0.5 * k), pad(6, -20.32 + 2.54 * k)])
    const listed = side.map((p, k) => (k % 3 ? p : [p[1], p[0]]))
    const [A, B] = splitEnds(listed)
    expect(A.map((q) => q.pos.x)).toEqual(Array(17).fill(A[0]!.pos.x))
    expect(B.map((q) => q.pos.x)).toEqual(Array(17).fill(B[0]!.pos.x))
    expect(A[0]).toBe(listed[0]![0])
  })
})

describe('lane order (path: "auto", brief D-033)', () => {
  // J1's pin k wired to J2's pin N+1-k: one end the mirror image of the other, so every pair of lanes crosses.
  const mirrorBoard = (phase: ReactElement) => (
    <board width="60mm" height="36mm">
      {phase}
      <Pads name="J1" x={-24} y={1} pads={mirrorHeader} />
      <Pads name="J2" x={24} y={1} pads={mirrorHeader} />
      {Array.from({ length: AUTO_N }, (_, i) => (
        <trace key={i} name={`A${i + 1}`} from={`.J1 > .pin${i + 1}`} to={`.J2 > .pin${AUTO_N - i}`} routingPhaseIndex={1} />
      ))}
      <bus name="BUS" routingPhaseIndex={1} pcbTraceWidth="0.15mm" connections={Array.from({ length: AUTO_N }, (_, i) => `A${i + 1}`)} />
    </board>
  )
  const mirrorHeader = Array.from({ length: AUTO_N }, (_, k) => ({ x: 0, y: (AUTO_N - 1) / 2 - k, w: 1.5, h: 0.6 }))

  test("with lane swaps off, a mirrored pin order is refused before any search", async () => {
    const r = await renderWithLanes(mirrorBoard, autoPathBundles({ path: "auto", swaps: "off" }))
    expect(r.errors[0]?.message ?? "").toMatch(/^LANE_ORDER_MISMATCH .*every one of the 28 pairs of lanes crosses .*lane swaps are off/)
    // The order: J1's pins leave top to bottom, J2's are reached the other way round.
    expect(r.errors[0]?.message ?? "").toMatch(/leave the start's pin1, pin2, .* and reach the far end's pin1, pin2/)
  })

  test("pins in the same order at both ends cross nothing, and the bus routes with swaps off", async () => {
    const r = await renderWithLanes(autoPathBoard, autoPathBundles({ path: "auto", swaps: "off" }))
    expect(r.errors).toEqual([])
  })
})

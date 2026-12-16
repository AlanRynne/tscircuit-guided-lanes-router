import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { allFixtures } from "../examples/fixtures"
import { autoPathBoard, autoPathBundles, AUTO_N } from "../examples/auto-path"
import { renderWithLanes } from "./fixtures/harness"
import { dir, isMultipleOf45, type Pt } from "../src/geometry"
import { readFileSync } from "fs"
import { solveGuidedLanes } from "../src"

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

  test('path: "auto" refuses a taps bundle', async () => {
    const r = await renderWithLanes(autoPathBoard, autoPathBundles({ path: "auto", entry: "taps" }))
    expect(r.errors[0]?.message ?? "").toMatch(/^CONFIG_INVALID .*path: "auto" plans direct-entry bundles only/)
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
})

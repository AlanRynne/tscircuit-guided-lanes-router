import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { allFixtures } from "../examples/fixtures"
import { farViasBoard, farViasBundles, FAR_N } from "../examples/far-vias"
import { renderWithLanes, type RenderResult } from "./fixtures/harness"

setDefaultTimeout(30_000)

const render = (id: string) => {
  const f = allFixtures.find((x) => x.id === id)!
  return renderWithLanes(f.board, f.bundles, f.options)
}
const viaCount = (r: RenderResult) => r.traces.reduce((k, t: any) => k + t.route.filter((p: any) => p.route_type === "via").length, 0)

describe('tap vias across the bundle (vias: "far", examples/far-vias.tsx)', () => {
  test('vias: "auto": the lanes reach J1 reversed, so they swap in a block', async () => {
    const r = await render("FAR-VIAS-OFF")
    expect(r.errors).toEqual([])
    expect(r.drc).toEqual([])
    expect(r.report!.bundles[0]!.swaps?.length).toBe(1)
    expect(viaCount(r)).toBeGreaterThan(2 * FAR_N)
  })

  test('vias: "far": every pin crosses over to the far side, the lanes arrive in order, one tap via and one row via per line', async () => {
    const r = await render("FAR-VIAS")
    expect(r.errors).toEqual([])
    expect(r.drc).toEqual([])
    expect(r.traces.length).toBe(FAR_N)
    expect(r.report!.bundles[0]!.swaps ?? []).toEqual([])
    expect(viaCount(r)).toBe(2 * FAR_N)
  })

  test("a pad with no straight of the path square to it is refused", async () => {
    // Only a horizontal straight: the right-side pins (long axis along x) have no straight to cross.
    const path = [{ x: 15, y: -4 }, { x: -14, y: -4, layer: "top" }, { x: -19, y: -4 }]
    const r = await renderWithLanes(farViasBoard((k) => k), farViasBundles({ vias: "far", path }))
    expect(r.errors[0]?.message ?? "").toMatch(/^TAP_OFF_PATH .*vias: "far" has no side to cross to/)
  })
})

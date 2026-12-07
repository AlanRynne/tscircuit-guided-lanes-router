import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { showcaseFixture as f } from "../examples/showcase"
import { renderWithLanes, type RenderResult } from "./fixtures/harness"

setDefaultTimeout(60_000)

let result: Promise<RenderResult> | undefined
const render = () => (result ??= renderWithLanes(f.board, f.bundles, f.options, f.withCircuit))
const bundle = async (name: string) => (await render()).report!.bundles.find((b) => b.bundle === name)!

describe("MIXED-4L, the mixed-signal showcase board", () => {
  test("routes every net with no routing error and DRC 0", async () => {
    const r = await render()
    expect(r.errors.map((e) => e.message)).toEqual([])
    expect(r.drc.filter((e: any) => e.type !== "pcb_trace_style_warning").map((e: any) => e.message)).toEqual([])
  })

  test("QSPI: from the fanout exits, matched by delay, with a tuning zone on its long straight", async () => {
    const b = await bundle("QSPI")
    expect(b.lanes.length).toBe(6)
    expect(b.tuning?.zone?.lanes.length).toBeGreaterThan(0)
    expect(b.skew).toBeLessThanOrEqual(0.1)
    expect(b.delaySkew!).toBeLessThan(1)
    const g = (await render()).report!.matchGroups!.find((m) => m.bundle === "QSPI")!
    expect(g.pass).toBe(true)
  })

  test("USB: a 90 Ω pair at the connector's 0.65 mm pitch, width solved from the stackup", async () => {
    const b = await bundle("pair USB")
    const top = b.impedance!.layers.find((l) => l.layer === "top")!
    expect(b.impedance!.target).toBe(90)
    expect(Math.abs(top.zdiff! - 90)).toBeLessThan(9)
    expect(top.width + top.gap!).toBeCloseTo(0.65, 2)
    expect(b.skew).toBeLessThanOrEqual(0.15)
  })

  test("ADC inputs: three GND guards (edges and between every two inputs), stitched into the inner1 plane", async () => {
    const b = await bundle("ANALOG")
    expect(b.guards!.length).toBe(3)
    for (const g of b.guards!) expect(g.vias.length).toBeGreaterThan(0)
    expect(b.referencePlane!.checked).toBe(true)
    expect(b.referencePlane!.gaps).toEqual([])
  })

  test("3V3: one 0.4 mm lane with the other 3V3 pads tapped on; the rest handed to the default router", async () => {
    const b = await bundle("P3V3")
    expect(b.width).toBe(0.4)
    const u = (await render()).report!.unguided!
    expect(u.error).toBeUndefined()
    expect(u.connections.length).toBeGreaterThan(20)
  })
})

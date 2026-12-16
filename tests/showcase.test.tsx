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

  test("USB: a 90 Ω pair, width and gap solved from the stackup, necking in from the connector's 0.65 mm pads", async () => {
    const b = await bundle("pair USB")
    const top = b.impedance!.layers.find((l) => l.layer === "top")!
    expect(b.impedance!.target).toBe(90)
    expect(Math.abs(top.zdiff! - 90)).toBeLessThan(9)
    // No gap is written: the solve couples it at gap = width, well inside the connector's pitch.
    expect(top.gap!).toBeCloseTo(top.width, 3)
    expect(top.width + top.gap!).toBeLessThan(0.45)
    expect(b.skew).toBeLessThanOrEqual(0.15)
  })

  test("USB: the length rule counts the fanout trace from the MCU's pin, as tscircuit's DRC does", async () => {
    const b = await bundle("pair USB")
    for (const l of b.lanes) expect(l.fanoutLength!).toBeGreaterThan(0)
    const total = b.lanes.map((l) => l.length)
    expect(Math.max(...total) - Math.min(...total)).toBeLessThanOrEqual(0.15 + 1e-6)
  })

  test("QSPI under match \"delay\": tuning.window is in ps, the zone's own window in mm", async () => {
    const t = (await bundle("QSPI")).tuning!
    expect(t.unit).toBe("ps")
    const lens = (await bundle("QSPI")).lanes.map((l) => l.length)
    const delays = (await bundle("QSPI")).lanes.map((l) => l.delay!)
    // Each window is in its own unit: ps near the lanes' delays, mm near their lengths.
    const near = (w: [number, number], xs: number[]) => Math.abs((w[0] + w[1]) / 2 - xs.reduce((a, b) => a + b) / xs.length) / xs[0]!
    expect(near(t.window!, delays)).toBeLessThan(0.15)
    expect(near(t.zone!.window!, lens)).toBeLessThan(0.15)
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

  // Core 0.0.2536 credits a trace with no source_trace_id to the source trace whose pads it touches, which gave
  // the lane's pieces between tap pads to the taps and left V3V3_LANE with no pcb_trace. The lanes name it.
  test("3V3: the lane's copper is credited to its own connection, every guided connection has a pcb_trace", async () => {
    const r = await render()
    const lane = (await bundle("P3V3")).lanes[0]!.connection
    const owned = new Set(r.circuitJson.filter((e) => e.type === "pcb_trace").map((e) => e.source_trace_id))
    expect(owned.has(lane)).toBe(true)
    const guided = r.report!.bundles.flatMap((b) => b.lanes.map((l) => l.connection))
    expect(guided.filter((c) => c.startsWith("source_trace_") && !owned.has(c))).toEqual([])
  })
})

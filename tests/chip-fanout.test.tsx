import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { chipFanoutFixtures, chipFanoutOff, FOUR_SIDE_PINS, TWO_SIDE_PINS } from "../examples/chip-fanout"
import { renderWithLanes } from "./fixtures/harness"

setDefaultTimeout(90_000)

const render = (id: string) => {
  const f = [chipFanoutOff, ...chipFanoutFixtures].find((x) => x.id === id)!
  return renderWithLanes(f.board, f.bundles, f.options)
}

describe('fanout step (fanout: "auto", examples/chip-fanout.tsx)', () => {
  test('path: "auto" alone refuses pins on all four sides of a QFN', async () => {
    const r = await render("CHIP-FANOUT-OFF")
    expect(r.errors[0]?.message ?? "").toMatch(/^UNCOUPLED_TOO_LONG/)
  })

  test("CHIP-FANOUT: the chip end is fanned out, every line routes, DRC is clean", async () => {
    const r = await render("CHIP-FANOUT")
    expect(r.errors.map((e: any) => e.message)).toEqual([])
    expect(r.drc.map((e: any) => e.message)).toEqual([])
    const f = r.report!.bundles[0]!.fanout!
    expect(f.ends.length).toBe(1)
    expect(f.ends[0]!.end).toBe(0)
    expect(f.tries[0]).toMatch(/^not fanned: UNCOUPLED_TOO_LONG/)
    // Each connection gets escape copper and a lane.
    const names = new Set(r.traces.map((t: any) => t.source_trace_id))
    expect(names.size).toBe(FOUR_SIDE_PINS.length)
  })

  test('CHIP-FANOUT-CORNER: fanout: "auto" keeps the route that needs no fanout', async () => {
    const r = await render("CHIP-FANOUT-CORNER")
    expect(r.errors.map((e: any) => e.message)).toEqual([])
    expect(r.drc.map((e: any) => e.message)).toEqual([])
    expect(r.report!.bundles[0]!.fanout!.ends).toEqual([])
    expect(r.traces.some((t: any) => String(t.pcb_trace_id).startsWith("fanout:"))).toBe(false)
    expect(new Set(r.traces.map((t: any) => t.source_trace_id)).size).toBe(TWO_SIDE_PINS.length)
  })
})

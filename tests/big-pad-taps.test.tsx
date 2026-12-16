import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { bigPadBoard, bigPadBundles, BIG_PAD_N, J1X } from "../examples/big-pad-taps"
import { renderWithLanes } from "./fixtures/harness"
import { writePcbSnapshot } from "./fixtures/snapshot"

setDefaultTimeout(30_000)

const wires = (t: any) => t.route.filter((p: any) => p.route_type === "wire")

describe("taps at big through-hole pads (examples/big-pad-taps.tsx)", () => {
  test("lanes 1.22 mm from 1.7 mm pads: taps too close for a square exit and a jog leave the pad at 45°", async () => {
    const r = await renderWithLanes(bigPadBoard, bigPadBundles())
    writePcbSnapshot(r.circuitJson, "snapshots/BIG-PAD-TAPS.svg")
    expect(r.errors.map((e) => e.message)).toEqual([])
    expect(r.drc.map((e: any) => e.message)).toEqual([])
    expect(r.traces.length).toBe(BIG_PAD_N)
    // Every trace leaves J1 (pads at x = J1X); the ones whose lane is too close leave it at 45° in one segment.
    let diagonal = 0
    for (const t of r.traces) {
      const w = wires(t)
      const a = w[0]
      const b = w[1]
      expect(Math.abs(a.x - J1X)).toBeLessThan(1e-6)
      if (Math.abs(Math.abs(b.x - a.x) - Math.abs(b.y - a.y)) < 1e-6 && Math.abs(b.x - a.x) > 0.5) diagonal++
    }
    expect(diagonal).toBeGreaterThan(0)
  })

  test("a lane closer to the pad than a 45° exit can leave it is still refused", async () => {
    const r = await renderWithLanes(bigPadBoard, bigPadBundles({}, 1.95))
    expect(r.errors[0]?.message ?? "").toMatch(/^SEGMENT_TOO_SHORT .*too close for a square exit and a 45° jog, or a 45° exit/)
  })
})

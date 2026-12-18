import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { padExitDirection } from "../src/router"
import { tiltBoard, tiltBundles, tiltPins, TILT_N } from "../examples/tilted-row"
import { renderWithLanes } from "./fixtures/harness"
import { writePcbSnapshot } from "./fixtures/snapshot"

setDefaultTimeout(30_000)

const square = (pos: { x: number; y: number }) => ({ pos, point: pos, label: "p", shape: { center: pos, width: 1.5, height: 1.5, rotation: 0, circle: false } }) as any

describe("round pads in a row off the 45° grid (examples/tilted-row.tsx)", () => {
  test("the exit snaps to the 45° direction nearest the row's normal", () => {
    const group = tiltPins.map(square)
    const e = padExitDirection(group[0], group, { x: 0, y: 1 }, { x: 0, y: 20 }, { label: "BUS" })
    expect(e.x).toBeCloseTo(0, 9)
    expect(e.y).toBeCloseTo(1, 9)
  })

  test("the bus routes instead of being refused with AMBIGUOUS_PAD_EXIT", async () => {
    const r = await renderWithLanes(tiltBoard, tiltBundles())
    writePcbSnapshot(r.circuitJson, "snapshots/TILTED-ROW.svg")
    expect(r.errors.map((e) => e.message)).toEqual([])
    expect(r.drc.map((e: any) => e.message)).toEqual([])
    expect(r.traces.length).toBe(TILT_N)
  })
})

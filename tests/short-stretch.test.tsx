import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { splitBoard } from "../examples/split"
import { renderWithLanes } from "./fixtures/harness"

setDefaultTimeout(120_000)

describe("SEGMENT_TOO_SHORT on a lane names the guide's stretch", () => {
  test("a stretch too short for the lanes inside its bends: where it is, and how long it must be", async () => {
    // Two 45° bends 2.5 mm apart: 16 lanes at 0.45 mm pitch lose 1.4 mm of it at each bend on the inside.
    const path = [{ x: -26, y: 0 }, { x: -10, y: 0 }, { x: -9.5, y: 0.5 }, { x: -7, y: 0.5 }, { x: -6.5, y: 0 }, { x: 26, y: 0 }]
    const r = await renderWithLanes(splitBoard({ holes: false }), [{ bus: "DATA", path, around: false, relax: false }])
    const msg = String(r.errors[0]?.message)
    expect(msg).toMatch(/^SEGMENT_TOO_SHORT in bundle "DATA" at lane \S+, segment \d+ \([-\d.]+, [-\d.]+\)–\([-\d.]+, [-\d.]+\): /)
    expect(msg).toContain("the guide's stretch (-9.500, 0.500)–(-7.000, 0.500) is 2.500 mm, too short for the lanes inside its bends")
    const need = Number(msg.match(/make the stretch at least ([\d.]+) mm/)![1])
    // Drawn that long, the same bends route.
    const longer = [{ x: -26, y: 0 }, { x: -10, y: 0 }, { x: -9.5, y: 0.5 }, { x: -9.5 + need + 0.05, y: 0.5 }, { x: -9 + need + 0.05, y: 0 }, { x: 26, y: 0 }]
    const ok = await renderWithLanes(splitBoard({ holes: false }), [{ bus: "DATA", path: longer, around: false, relax: false }])
    expect(ok.errors.map((e: any) => e.message)).toEqual([])
  })
})

import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { fanoutTracePath } from "@tscircuit/props"
import { crossBundles, crossHoleEdgeFixture } from "../examples/cross"
import { solveGuidedLanes, type BundleInput, type SimpleRouteJsonInput } from "../src"
import { lanesFileOf } from "../src/lanes-file"
import { renderWithLanes } from "./fixtures/harness"
import { copperDiff } from "./helpers/roundtrip"

setDefaultTimeout(240_000)

const board = crossHoleEdgeFixture.board
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v))

describe("saved routes: a keyed route cache", () => {
  test("every routed bus comes back with its routes in tscircuit's saved-path shape and a three-part key", async () => {
    // With the circuit at hand, routes name their ports as tscircuit's selectors.
    const r = await renderWithLanes(board, crossBundles, {}, true)
    const saved = r.report!.saved!
    expect(Object.keys(saved).sort()).toEqual(["H", "V"])
    for (const s of Object.values(saved)) {
      expect(s.key).toMatch(/^[0-9a-f]{14}\.[0-9a-f]{14}\.[0-9a-f]{14}$/)
      for (const route of s.routes) {
        // Core's own schema for <autoroutingphase pcbTracePaths> parses it.
        expect(() => fanoutTracePath.parse(route)).not.toThrow()
        // Anchored at a port, as tscircuit saves them.
        expect(route.connection).toMatch(/^\.[A-Z0-9]+ > port\./)
      }
    }
    // The lanes file carries them per bus.
    const file = lanesFileOf([{ report: r.report! }])
    expect(file.buses.H!.key).toBe(saved.H!.key)
    expect(file.buses.H!.routes).toEqual(saved.H!.routes)
  })

  test("passed back, every bus replays unchanged: from the routed guides, or from the entries as written", async () => {
    const first = await renderWithLanes(board, crossBundles)
    const saved = first.report!.saved!
    for (const bundles of [first.report!.guides!, crossBundles]) {
      const again = await renderWithLanes(board, bundles, { saved })
      expect(again.report!.bundles.map((b) => b.replayed)).toEqual([true, true])
      expect(copperDiff(first, again)).toEqual([])
      expect(again.errors).toEqual([])
      expect(again.report!.issues!.filter((i) => i.code.startsWith("SAVED_"))).toEqual([])
    }
  })

  test("a lanes file's buses can be passed back as they are", async () => {
    const first = await renderWithLanes(board, crossBundles)
    const file = lanesFileOf([{ report: first.report! }])
    const again = await renderWithLanes(board, Object.values(file.buses).map((e) => e.guide), { saved: file.buses as never })
    expect(again.report!.bundles.every((b) => b.replayed)).toBe(true)
  })

  test("a changed guide: that bus is routed again from it, with a note; the other still replays", async () => {
    const first = await renderWithLanes(board, crossBundles)
    const changed: BundleInput[] = crossBundles.map((b) => (b.bus === "V" ? { ...b, relax: false } : b))
    const again = await renderWithLanes(board, changed, { saved: first.report!.saved! })
    const by = Object.fromEntries(again.report!.bundles.map((b) => [b.bundle, b]))
    expect(by.H!.replayed).toBe(true)
    expect(by.V!.replayed).toBeUndefined()
    const note = again.report!.issues!.find((i) => i.code === "SAVED_STALE")!
    expect(note).toMatchObject({ severity: "info", bus: "V" })
    expect(note.what).toMatch(/the guide/)
    // The new key is what comes back, ready to save again.
    expect(again.report!.saved!.V!.key).not.toBe(first.report!.saved!.V!.key)
  })

  test("a moved pad: routed again, the note names the pads", async () => {
    const first = await renderWithLanes(board, crossBundles)
    const srj = clone(first.srj!) as SimpleRouteJsonInput
    const conn = srj.connections.find((c) => first.report!.bundles.find((b) => b.bundle === "V")!.lanes.some((l) => l.connection === c.name))!
    const p = conn.pointsToConnect[0]!
    const pad = srj.obstacles.find((o) => Math.hypot(o.center.x - p.x, o.center.y - p.y) < 1e-6)!
    pad.center = { x: pad.center.x + 0.01, y: pad.center.y }
    p.x += 0.01
    const { report } = solveGuidedLanes(srj, { bundles: crossBundles, saved: first.report!.saved! })
    const note = report.issues!.find((i) => i.code === "SAVED_STALE")!
    expect(note.bus).toBe("V")
    expect(note.what).toMatch(/a pad of the bus/)
    expect(report.bundles.find((b) => b.bundle === "H")!.replayed).toBe(true)
  })

  test("something new on the saved copper: the replay is refused and the bus routed again (SAVED_CLASH)", async () => {
    const first = await renderWithLanes(board, crossBundles)
    const srj = clone(first.srj!) as SimpleRouteJsonInput
    // A small keep-out on one of H's lanes, far from its pads.
    const w = first.report!.saved!.H!.routes[0]!.route.filter((q) => q.route_type === "wire") as { x: number; y: number }[]
    const k = w.slice(0, -1).reduce((best, _, i) => (Math.hypot(w[i + 1]!.x - w[i]!.x, w[i + 1]!.y - w[i]!.y) > Math.hypot(w[best + 1]!.x - w[best]!.x, w[best + 1]!.y - w[best]!.y) ? i : best), 0)
    const mid = { x: (w[k]!.x + w[k + 1]!.x) / 2, y: (w[k]!.y + w[k + 1]!.y) / 2 }
    srj.obstacles.push({ type: "rect", layers: ["top", "bottom"], center: { x: mid.x, y: mid.y }, width: 0.05, height: 0.05, connectedTo: [] })
    const { report } = solveGuidedLanes(srj, { bundles: crossBundles, saved: first.report!.saved! })
    const note = report.issues!.find((i) => i.code === "SAVED_CLASH")
    expect(note?.bus).toBe("H")
    expect(report.bundles.find((b) => b.bundle === "H")?.replayed).toBeUndefined()
  })
})

import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { GuidedLanesError, solveGuidedLanes, type BundleConfig, type LockedBundle, type SimpleRouteJsonInput } from "../src"
import { allFixtures } from "../examples/fixtures"
import { busBoard } from "../examples/lib"
import { renderWithLanes } from "./fixtures/harness"
import { renderBoard, type Spec } from "./helpers/plan"

setDefaultTimeout(60_000)

/**
 * Locked routes (Phase 4 S): every routed bundle's report carries `locked`, and passing it back as the
 * bundle's `lock` replays the route unchanged while its pads stay put.
 */

const errorOf = (fn: () => unknown): GuidedLanesError => {
  try {
    fn()
  } catch (e) {
    if (e instanceof GuidedLanesError) return e
    throw e
  }
  throw new Error("no error")
}
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v))

/** A tapped bus planned by the search planner: the slowest kind of bundle to route, and the one a lock saves most on. */
const trunk = [{ x: -24, y: 0 }, { x: 25, y: 0 }]
const spec: Spec = { starts: [{ name: "a", at: [-20, -12] }, { name: "b", at: [-10, -12] }, { name: "c", at: [0, -12] }] }
const tree: BundleConfig = { bus: "BUS", path: trunk, entry: "taps", maxUncoupled: "20mm", tree: { planner: "search" } }

describe("lock: store and replay", () => {
  test("the report stores every routed bundle as plain JSON", () => {
    const srj = renderBoard(spec)
    const { report } = solveGuidedLanes(srj, { bundles: [tree] })
    const locked = report.bundles[0]!.locked!
    expect(locked.version).toBe(1)
    expect(locked.bundle).toBe("BUS")
    expect(clone(locked)).toEqual(locked)
    expect(locked.connections.map((c) => c.name)).toEqual(["a", "b", "c"])
    // The pads the route ends on: two per line.
    expect(locked.pads.map((p) => p.id).sort()).toEqual(["a_a", "a_b", "b_a", "b_b", "c_a", "c_b"])
  })

  test("a lock (object or JSON text) replays byte-identical traces, skipping planning, relax and tune", () => {
    const srj = renderBoard(spec)
    const first = solveGuidedLanes(srj, { bundles: [tree] })
    const blob = first.report.bundles[0]!.locked!
    for (const lock of [clone(blob), JSON.stringify(blob)]) {
      const again = solveGuidedLanes(renderBoard(spec), { bundles: [{ ...tree, lock }] })
      expect(JSON.stringify(again.traces)).toBe(JSON.stringify(first.traces))
      const r = again.report.bundles[0]!
      expect(r.fromLock).toBe(true)
      expect(r.relax).toBeUndefined()
      expect(r.totalLength).toBe(first.report.bundles[0]!.totalLength)
      // Stored again, so it can be passed on.
      expect(r.locked).toEqual(blob)
    }
  })

  test("a lock replays even when the config that made it would route differently now", () => {
    const srj = renderBoard(spec)
    const first = solveGuidedLanes(srj, { bundles: [tree] })
    // A different guide: unlocked it routes elsewhere; locked, the stored route stands.
    const moved: BundleConfig = { ...tree, path: [{ x: -24, y: 4 }, { x: 25, y: 4 }] }
    const fresh = solveGuidedLanes(renderBoard(spec), { bundles: [moved] })
    expect(JSON.stringify(fresh.traces)).not.toBe(JSON.stringify(first.traces))
    const locked = solveGuidedLanes(renderBoard(spec), { bundles: [{ ...moved, lock: first.report.bundles[0]!.locked }] })
    expect(JSON.stringify(locked.traces)).toBe(JSON.stringify(first.traces))
  })

  test("a moved pad is LOCK_PAD_MOVED, naming the pad", () => {
    const { report } = solveGuidedLanes(renderBoard(spec), { bundles: [tree] })
    const moved: Spec = { starts: spec.starts.map((s) => (s.name === "b" ? { ...s, at: [-9, -12] } : s)) }
    const e = errorOf(() => solveGuidedLanes(renderBoard(moved), { bundles: [{ ...tree, lock: report.bundles[0]!.locked }] }))
    expect(e.code).toBe("LOCK_PAD_MOVED")
    expect(e.message).toContain("of b moved from (-10.000, -12.000)")
  })

  test("a pad the route touches that changes size or goes is LOCK_PAD_MOVED", () => {
    const { report } = solveGuidedLanes(renderBoard(spec), { bundles: [tree] })
    const lock = report.bundles[0]!.locked
    const resized = renderBoard(spec)
    const pad = resized.obstacles.find((o) => o.circuitJsonMetadata?.pcb_port_id === "c_b")!
    pad.width = 2
    const e = errorOf(() => solveGuidedLanes(resized, { bundles: [{ ...tree, lock }] }))
    expect(e.code).toBe("LOCK_PAD_MOVED")
    expect(e.message).toContain("pad c_b changed size")
    const gone = renderBoard(spec)
    gone.obstacles = gone.obstacles.filter((o) => o.circuitJsonMetadata?.pcb_port_id !== "a_a")
    expect(errorOf(() => solveGuidedLanes(gone, { bundles: [{ ...tree, lock }] })).message).toContain("pad a_a at (-20.000, -12.000) is gone")
  })

  test("the replayed route is rechecked: a part placed on it since fails as stage 1 would", () => {
    const { report, traces } = solveGuidedLanes(renderBoard(spec), { bundles: [tree] })
    const wire = (traces[0]!.route as any[]).filter((r) => r.route_type === "wire")
    const k = wire.findIndex((p, i) => i > 0 && Math.hypot(p.x - wire[i - 1].x, p.y - wire[i - 1].y) > 3)
    const mid = { x: (wire[k].x + wire[k - 1].x) / 2, y: (wire[k].y + wire[k - 1].y) / 2 }
    const srj: SimpleRouteJsonInput = renderBoard(spec)
    srj.obstacles.push({ type: "rect", layers: ["top"], center: mid, width: 1, height: 1, connectedTo: [] })
    const e = errorOf(() => solveGuidedLanes(srj, { bundles: [{ ...tree, lock: report.bundles[0]!.locked }] }))
    expect(e.code).toBe("OBSTACLE_COLLISION")
    expect(e.message).toContain("the locked route no longer fits the board")
  })

  test("a lock for another bundle, of another shape, or with other connections is LOCK_STALE", () => {
    const { report } = solveGuidedLanes(renderBoard(spec), { bundles: [tree] })
    const lock = report.bundles[0]!.locked!
    const two: Spec = { starts: [...spec.starts, { name: "d", at: [10, -12], bus: "OTHER" }], endY: { OTHER: 10 } }
    expect(errorOf(() => solveGuidedLanes(renderBoard(two), { bundles: [{ ...tree, lock }, { bus: "OTHER", lock }], strict: true })).code).toBe("LOCK_STALE")
    expect(errorOf(() => solveGuidedLanes(renderBoard(spec), { bundles: [{ ...tree, lock: "{not json" }] })).code).toBe("LOCK_STALE")
    expect(errorOf(() => solveGuidedLanes(renderBoard(spec), { bundles: [{ ...tree, lock: { ...lock, version: 2 } as unknown as LockedBundle }] })).code).toBe("LOCK_STALE")
    const fewer: Spec = { starts: spec.starts.slice(0, 2) }
    const e = errorOf(() => solveGuidedLanes(renderBoard(fewer), { bundles: [{ ...tree, lock }] }))
    expect(e.code).toBe("LOCK_STALE")
    expect(e.message).toContain("gone: c")
  })

  test("one bundle locked, the other routed fresh around it", () => {
    const two: Spec = { starts: [...spec.starts, { name: "d", at: [10, 12], bus: "OTHER" }, { name: "e", at: [14, 12], bus: "OTHER" }], endY: { OTHER: 10 } }
    const other: BundleConfig = { bus: "OTHER", path: [{ x: 5, y: 10 }, { x: 25, y: 10 }], entry: "taps", maxUncoupled: "20mm", tree: { planner: "search" } }
    const first = solveGuidedLanes(renderBoard(two), { bundles: [tree, other] })
    const again = solveGuidedLanes(renderBoard(two), { bundles: [{ ...tree, lock: first.report.bundles[0]!.locked }, other] })
    expect(JSON.stringify(again.traces)).toBe(JSON.stringify(first.traces))
    expect(again.report.bundles.map((b) => !!b.fromLock)).toEqual([true, false])
  })
})

describe("lock through tscircuit", () => {
  const byId = (id: string) => allFixtures.find((f) => f.id === id)!
  for (const id of ["G4", "D1", "L1", "SPLIT1", "MATRIX"]) {
    test(`${id}: replayed from its lock, the board is byte-identical and DRC-clean`, async () => {
      const f = byId(id)
      const first = await renderWithLanes(f.board, f.bundles, f.options)
      expect(first.errors.map((e) => e.message)).toEqual([])
      const locks = first.report!.bundles.map((b) => JSON.stringify(b.locked))
      const again = await renderWithLanes(f.board, f.bundles.map((b, i) => ({ ...b, lock: locks[i] })), f.options)
      expect(again.errors.map((e) => e.message)).toEqual([])
      expect(again.drc.map((e: any) => e.message)).toEqual([])
      expect(JSON.stringify(again.traces)).toBe(JSON.stringify(first.traces))
      expect(again.report!.bundles.every((b) => b.fromLock)).toBe(true)
    })
  }

  test("a part moved on the board: LOCK_PAD_MOVED names it", async () => {
    const path = [{ x: -25, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 12 }]
    const board = (y1: number) => busBoard({ n: 4, xB: 10, y1, rotB: 90, h: 50 })
    const first = await renderWithLanes(board(17), [{ bus: "BUS", path }])
    const lock = first.report!.bundles[0]!.locked
    const moved = await renderWithLanes(board(18), [{ bus: "BUS", path, lock }])
    const msg = moved.errors.map((e) => e.message).find((m) => m.startsWith("LOCK_PAD_MOVED"))
    expect(msg).toBeDefined()
    expect(msg).toContain("moved from")
  })
})

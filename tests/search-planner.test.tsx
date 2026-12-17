import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { GuidedLanesError, planBundle, solveGuidedLanes, type BundleConfig } from "../src"
import { TREE_SEEDS, TREE_SEEDS_FIXED, seedOrder } from "../src/tree"
import { allFixtures } from "../examples/fixtures"
import { checkPlan, renderBoard, type Spec } from "./helpers/plan"
import { renderWithLanes, type RenderResult } from "./fixtures/harness"
import { slowDescribe } from "./helpers/slow"

setDefaultTimeout(60_000)

/**
 * Phase 2 (E): the search planner's 45° runs (M6), branch rip-up (M4.2) and several starting orders
 * (M4.3). Small boards in the quick suite; the staggered keyboard and the baselines with SLOW=1.
 */
const trunk = [{ x: -24, y: 0 }, { x: 25, y: 0 }]
const cfg = (tree: object = {}): BundleConfig => ({ bus: "BUS", path: trunk, entry: "taps", maxUncoupled: "20mm", tree: { planner: "search", comb: false, ...tree } as any })
/** Three pads in a row well below and left of the trunk: square runs climb, 45° runs cut across. */
const stair: Spec = { starts: [{ name: "a", at: [-30, -26] }, { name: "b", at: [-24, -26] }, { name: "c", at: [-18, -26] }] }
const wired = (s: Spec, c: BundleConfig): Spec => ({ ...s, endOrder: { BUS: [...planBundle(renderBoard(s), { ...c, tree: { ...(c.tree as object), pins: "free" } as any }).order].reverse() } })
const segments = (lines: { x: number; y: number }[][]) => lines.flatMap((l) => l.slice(1).map((b, i) => [l[i]!, b] as const))
const angleOK = ([a, b]: readonly [{ x: number; y: number }, { x: number; y: number }]) => {
  const deg = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI
  return Math.abs(deg / 45 - Math.round(deg / 45)) < 1e-6
}
const copperLength = (traces: any[]) => traces.reduce((s, t) => s + t.route.slice(1).reduce((u: number, q: any, i: number) => u + Math.hypot(q.x - t.route[i].x, q.y - t.route[i].y), 0), 0)

describe("45° runs", () => {
  test("a run cuts across diagonally: every angle a multiple of 45°, stage 1 routes it clear, less copper than square", () => {
    const sq = cfg({ runs: "square" })
    const dg = cfg({ runs: "45" })
    const a = checkPlan(renderBoard(wired(stair, sq)), sq)
    const b = checkPlan(renderBoard(wired(stair, dg)), dg)
    const tree = [b.plan.path, ...b.plan.branches]
    expect(segments(tree).every(angleOK)).toBe(true)
    // At least one run is diagonal, and the routed lanes keep to 45° multiples too.
    expect(segments(tree).some(([p, q]) => Math.abs(p.x - q.x) > 1e-6 && Math.abs(p.y - q.y) > 1e-6)).toBe(true)
    expect(segments(b.traces.map((t: any) => t.route)).every(angleOK)).toBe(true)
    expect(copperLength(b.traces)).toBeLessThan(copperLength(a.traces) * 0.9)
  })

  test("planning twice gives the same plan", () => {
    const c = cfg({ runs: "45" })
    const srj = renderBoard(wired(stair, c))
    expect(planBundle(srj, c)).toEqual(planBundle(srj, c))
  })

  test("square runs stay square", () => {
    const c = cfg({ runs: "square" })
    const { plan } = checkPlan(renderBoard(wired(stair, c)), c)
    expect(segments([plan.path, ...plan.branches]).every(([p, q]) => Math.abs(p.x - q.x) < 1e-6 || Math.abs(p.y - q.y) < 1e-6)).toBe(true)
  })

  test("tree.runs takes \"square\" or \"45\" only", () => {
    let code = ""
    try {
      solveGuidedLanes(renderBoard(stair), { bundles: [cfg({ runs: "30" })] })
    } catch (e) {
      if (e instanceof GuidedLanesError) code = e.code
      else throw e
    }
    expect(code).not.toBe("")
  })
})

describe("starting orders", () => {
  const starts = [{ x: -20, y: -3 }, { x: 5, y: -12 }, { x: -2, y: 4 }, { x: 10, y: 1 }].map((pos, i) => ({ key: `k${i}`, pos }))
  const P = { starts, end: { x: 30, y: 0 }, guides: [trunk] } as any
  test("farthest first, nearest first, nearest a guide first; shuffles are fixed by their seed", () => {
    expect(seedOrder({ ...P, seed: "farthest" })).toEqual([0, 1, 2, 3])
    expect(seedOrder({ ...P, seed: "nearest" })).toEqual([3, 2, 1, 0])
    expect(seedOrder({ ...P, seed: "guide" })).toEqual([3, 0, 2, 1])
    expect(seedOrder({ ...P, seed: 1 })).toEqual(seedOrder({ ...P, seed: 1 }))
    expect([...seedOrder({ ...P, seed: 2 })].sort()).toEqual([0, 1, 2, 3])
    expect(TREE_SEEDS).toEqual(["farthest", "nearest", "guide", 1, 2])
    // Fixed pins: the guide seed most often wins, so it goes first and bounds the others.
    expect(TREE_SEEDS_FIXED).toEqual(["guide", "farthest", "nearest"])
  })

  test("a thorough plan is never dearer than the farthest-first plan alone", () => {
    const base: Spec = { starts: [["x", [-13, -12]], ["y", [5, -5]], ["a", [-7, -8]], ["b", [-18, 6]], ["c", [12, 6]], ["d", [-13, -16]]].map(([name, at]) => ({ name: name as string, at: at as [number, number] })) }
    const srj = renderBoard(base)
    const one = planBundle(srj, cfg({ pins: "free", thorough: false }))
    const all = planBundle(srj, cfg({ pins: "free" }))
    expect(all.cost).toBeLessThanOrEqual(one.cost + 1e-9)
  })
})

describe("branch rip-up", () => {
  test("with branchRounds the plan is still a valid tree that stage 1 routes, and deterministic", () => {
    const c = cfg({ branchRounds: 2, thorough: false })
    const spec: Spec = { starts: [["a", [-14, -20]], ["b", [-6, -20]], ["c", [-12, 12]], ["d", [-20, -14]], ["e", [-2, 10]]].map(([name, at]) => ({ name: name as string, at: at as [number, number] })) }
    const s = wired(spec, c)
    const { plan } = checkPlan(renderBoard(s), c)
    expect(planBundle(renderBoard(s), c)).toEqual(plan)
  })
})

// The fixtures: tscircuit renders, so SLOW=1 only.
slowDescribe("staggered keyboard and the search-planner baselines", () => {
  const cache = new Map<string, Promise<RenderResult>>()
  const render = (id: string) => {
    if (!cache.has(id)) {
      const f = allFixtures.find((x) => x.id === id)!
      cache.set(id, renderWithLanes(f.board, f.bundles))
    }
    return cache.get(id)!
  }
  const bundle = async (id: string) => {
    const r = await render(id)
    expect(r.errors).toEqual([])
    expect(r.drc).toEqual([])
    return r.report!.bundles[0]!
  }

  test("STAGGER-45: 45° runs give fewer bends and less copper than square runs, every angle a multiple of 45°", async () => {
    const dg = await bundle("STAGGER-45")
    const sq = await bundle("STAGGER-SQUARE")
    expect(dg.bends).toBeLessThan(sq.bends)
    expect(dg.totalLength).toBeLessThan(sq.totalLength)
    expect(Math.max(...dg.lanes.map((l) => l.detour))).toBeLessThan(Math.max(...sq.lanes.map((l) => l.detour)))
    const r = await render("STAGGER-45")
    expect(segments(r.traces.map((t: any) => t.route.filter((q: any) => q.route_type === "wire"))).every(angleOK)).toBe(true)
  }, 240_000)

  test("STAGGER-AUTO: a comb, as drawn by hand: a trunk of 45° steps, one straight branch per column side, square to the trunk", async () => {
    const b = await bundle("STAGGER-AUTO")
    const t = b.tree!
    expect(t.attempts!.map((a) => a.planner)).toEqual(["comb"])
    expect(segments([t.path]).every(angleOK)).toBe(true)
    // Every branch is one straight, square to the trunk straight it ends on.
    for (const br of t.branches) {
      expect(br.length).toBe(2)
      const end = br[1]!
      const k = t.path.findIndex((c, i) => {
        const a = t.path[i - 1]
        return !!a && Math.abs((c.x - a.x) * (end.y - a.y) - (c.y - a.y) * (end.x - a.x)) < 1e-6 && Math.min(a.x, c.x) - 1e-6 <= end.x && end.x <= Math.max(a.x, c.x) + 1e-6
      })
      expect(k).toBeGreaterThan(0)
      const a = t.path[k - 1]!
      const c = t.path[k]!
      expect(Math.abs((c.x - a.x) * (br[1]!.x - br[0]!.x) + (c.y - a.y) * (br[1]!.y - br[0]!.y))).toBeLessThan(1e-6)
    }
    // At most one branch per column and side (5 columns).
    expect(t.branches.length).toBeLessThanOrEqual(10)
    // No dearer than the grid search's 45° tree by more than a tenth.
    expect(b.totalLength).toBeLessThan((await bundle("STAGGER-45")).totalLength * 1.1)
  }, 240_000)

  // Measured on main before this change (1c3c814): length and worst detour must not get worse.
  const BASELINE: Record<string, { totalLength: number; maxDetour: number }> = {
    "DIRECT-AUTO": { totalLength: 1694.1, maxDetour: 1.685 },
    "MATRIX-AUTO": { totalLength: 572.3, maxDetour: 1.507 },
  }
  for (const [id, base] of Object.entries(BASELINE))
    test(`${id}: total length and worst detour no worse than before`, async () => {
      const b = await bundle(id)
      expect(b.totalLength).toBeLessThanOrEqual(base.totalLength + 0.05)
      expect(Math.max(...b.lanes.map((l) => l.detour))).toBeLessThanOrEqual(base.maxDetour + 0.0005)
    }, 120_000)
})

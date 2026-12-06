import { expect, test } from "bun:test"
import { GuidedLanesError, planBundle, solveGuidedLanes, type BundleConfig } from "../src"
import { pointSegDist } from "../src/geometry"
import { slowDescribe } from "./helpers/slow"
import { framePath, gapToRect, minGap, mirrorY, renderBoard, rotate90, same, type Frame, type P, type Spec } from "./helpers/plan"

/**
 * Fuzz for the guides planner: random boards with obstacles beside the guides, mirrored boards, and the
 * end row on each side. Every board routes with clear copper, or fails with TREE_NO_ROUTE or
 * LANE_ORDER_MISMATCH (naming a real pad); anything else is a bug.
 */
const SCALE = Number(process.env.FUZZ_SCALE ?? 1)
// These run with SLOW=1 only. FUZZ_SCALE, FUZZ_SEED and FUZZ_HARSH=1 (pads 1.2 mm from the guides, up to 11 of them) are for stress runs by hand;
// the mirror test passes for harsh seeds 1-6 at FUZZ_SCALE=2 (stage 1 reports every refused lane, so the planner's
// blame doesn't depend on lane order), but harsh boards are slow, so they are not part of the suite.
const HARSH = process.env.FUZZ_HARSH === "1"
const SEED = Number(process.env.FUZZ_SEED ?? 0)
const rng = (seed: number) => () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32)
const trunk = [{ x: -24, y: 0 }, { x: 25, y: 0 }]
const branch = [{ x: -10, y: -20 }, { x: -10, y: 0 }]
const up = [{ x: 8, y: 20 }, { x: 8, y: 0 }]
const guides = [trunk, branch, up]
const baseCfg: BundleConfig = { bus: "BUS", path: trunk, branches: [branch, up], entry: "taps", maxUncoupled: "25mm", tree: { planner: "guides", pins: "free" } as any }
const inFrame = (c: BundleConfig, f: Frame): BundleConfig => ({ ...c, path: framePath(c.path!, f), branches: c.branches?.map((b) => framePath(b, f)) })
const rotate270: Frame = { pt: ([x, y]) => [y, -x], swap: true }
const snap = (v: number) => Math.round(v * 2) / 2

/** Pads on a 0.5 mm grid, 3 mm apart, 3 mm off every guide, left of the end row. */
const randomStarts = (rand: () => number, n: number, keep: (at: P) => boolean = () => true): Spec["starts"] => {
  const starts: Spec["starts"] = []
  while (starts.length < n) {
    const at: P = [snap(-30 + rand() * 48), snap(-22 + rand() * 44)]
    const off = guides.every((g) => pointSegDist({ x: at[0], y: at[1] }, g[0]!, g[1]!) >= (HARSH ? 1.2 : 3))
    if (off && keep(at) && starts.every((s) => Math.hypot(s.at[0] - at[0], s.at[1] - at[1]) >= 3)) starts.push({ name: `p${starts.length}`, at })
  }
  return starts
}
/** Plan with free pins, wire the end row in that order, and route; throws what the library throws. */
const planAndRoute = (spec: Spec, c: BundleConfig, f: Frame = same) => {
  const free = planBundle(renderBoard(spec, f), inFrame(c, f))
  const wired: Spec = { ...spec, endOrder: { BUS: [...free.order].reverse() } }
  const fixed = { ...inFrame(c, f), tree: { planner: "guides" } as any }
  return { free, wired, routed: solveGuidedLanes(renderBoard(wired, f), { bundles: [fixed] }) }
}
const outcomeOf = (spec: Spec, run: () => unknown): string => {
  try {
    run()
    return "routed"
  } catch (e) {
    if (!(e instanceof GuidedLanesError)) throw e
    if (!["TREE_NO_ROUTE", "LANE_ORDER_MISMATCH"].includes(e.code)) throw new Error(`unexpected ${e.code}: ${e.message}`)
    if (e.code === "TREE_NO_ROUTE") expect(spec.starts.map((s) => s.name)).toContain(e.at!)
    return e.code
  }
}
const report = (label: string, counts: Record<string, number>) => console.log(`guides fuzz ${label}:`, JSON.stringify(counts))

slowDescribe("guides planner: fuzz", () => {
  test("random rectangular obstacles near the guides", () => {
    const rand = rng(11 + SEED)
    const counts: Record<string, number> = {}
    for (let trial = 0; trial < 100 * SCALE; trial++) {
      const obstacles: NonNullable<Spec["obstacles"]> = []
      const n = 1 + Math.floor(rand() * 3)
      while (obstacles.length < n) {
        const g = guides[Math.floor(rand() * 3)]!
        const t = rand()
        const [w, h] = [snap(0.5 + rand() * 3.5), snap(0.5 + rand() * 3.5)]
        // Beside a guide: 1-6 mm off its line, clear of the line itself.
        const side = rand() < 0.5 ? -1 : 1
        const along: P = [g[0]!.x + (g[1]!.x - g[0]!.x) * t, g[0]!.y + (g[1]!.y - g[0]!.y) * t]
        const horizontal = g[0]!.y === g[1]!.y
        const off = Math.max(w, h) / 2 + 1 + rand() * 5
        const at: P = horizontal ? [snap(along[0]), snap(along[1] + side * off)] : [snap(along[0] + side * off), snap(along[1])]
        if (guides.every((q) => pointSegDist({ x: at[0], y: at[1] }, q[0]!, q[1]!) > Math.max(w, h) / 2 + 0.8) && at[0] < 22) obstacles.push({ at, w, h })
      }
      const starts = randomStarts(rand, 3 + Math.floor(rand() * (HARSH ? 9 : 5)), (at) => obstacles.every((o) => Math.hypot(at[0] - o.at[0], at[1] - o.at[1]) > Math.hypot(o.w, o.h) / 2 + 2.5))
      const spec: Spec = { starts, obstacles }
      const outcome = outcomeOf(spec, () => {
        const { routed } = planAndRoute(spec, baseCfg)
        expect(routed.traces.length).toBe(starts.length)
        expect(minGap(routed.traces)).toBeGreaterThan(0.15 - 1e-6)
        for (const o of obstacles) expect(gapToRect(routed.traces, o.at, o.w, o.h)).toBeGreaterThan(0.15 - 1e-6)
      })
      counts[outcome] = (counts[outcome] ?? 0) + 1
    }
    report("obstacles", counts)
    expect(counts.routed).toBeGreaterThan(50)
  }, 40_000 * SCALE)

  test("a mirrored board gives a mirrored plan: same cost, mirrored taps, reversed order", () => {
    const rand = rng(23 + SEED)
    const counts: Record<string, number> = {}
    const close = (a: number) => expect.closeTo(a, 6)
    for (let trial = 0; trial < 120 * SCALE; trial++) {
      const starts = randomStarts(rand, 3 + Math.floor(rand() * 6))
      const spec: Spec = { starts }
      const mirrored: Spec = { starts, endOrder: { BUS: starts.map((s) => s.name).reverse() } }
      const plain = () => planBundle(renderBoard(spec), baseCfg)
      const flipped = () => planBundle(renderBoard(mirrored, mirrorY), inFrame(baseCfg, mirrorY))
      const [a, b] = [plain, flipped].map((run) => {
        try {
          return { plan: run() }
        } catch (e) {
          if (!(e instanceof GuidedLanesError)) throw e
          return { err: e }
        }
      })
      if (a!.err || b!.err) {
        // Both fail the same way, about the same pad.
        expect(b!.err?.code).toBe(a!.err?.code)
        expect(b!.err?.at).toBe(a!.err?.at)
        counts[a!.err!.code] = (counts[a!.err!.code] ?? 0) + 1
        continue
      }
      const [ref, plan] = [a!.plan!, b!.plan!]
      expect(plan.cost).toBeCloseTo(ref.cost, 6)
      expect(plan.order).toEqual([...ref.order].reverse())
      for (const [name, tap] of Object.entries(ref.tapPoints)) expect(plan.tapPoints[name]).toEqual({ x: close(tap.x), y: close(-tap.y) })
      counts.routed = (counts.routed ?? 0) + 1
    }
    report("mirror", counts)
    expect(counts.routed).toBeGreaterThan(80)
  }, 40_000 * SCALE)

  test("the end row at the east, north or south: routes, or fails the allowed ways", () => {
    const rand = rng(41 + SEED)
    const counts: Record<string, number> = {}
    const frames: [string, Frame][] = [["east", same], ["north", rotate90], ["south", rotate270]]
    for (const [side, f] of frames) {
      for (let trial = 0; trial < 30 * SCALE; trial++) {
        const spec: Spec = { starts: randomStarts(rand, 3 + Math.floor(rand() * (HARSH ? 9 : 5))) }
        const outcome = outcomeOf(spec, () => {
          const { routed } = planAndRoute(spec, baseCfg, f)
          expect(routed.traces.length).toBe(spec.starts.length)
          expect(minGap(routed.traces)).toBeGreaterThan(0.15 - 1e-6)
        })
        counts[`${side}:${outcome}`] = (counts[`${side}:${outcome}`] ?? 0) + 1
      }
    }
    report("sides", counts)
    for (const [side] of frames) expect(counts[`${side}:routed`]).toBeGreaterThan(20)
  }, 40_000 * SCALE)
})

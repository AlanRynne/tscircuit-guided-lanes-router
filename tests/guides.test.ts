import { describe, expect, test } from "bun:test"
import { GuidedLanesError, planBundle, solveGuidedLanes, type BundleConfig, type SimpleRouteJsonInput } from "../src"
import { pointSegDist, segSegDist } from "../src/geometry"
import { checkTree } from "./helpers/plan"

/**
 * The guides planner (`tree: { planner: "guides" }`): the drawn path and branches are the tree.
 * Boards here: start pads anywhere, end pads in a row at x = 30 (top first), a trunk running east
 * along y = 0, and one branch climbing to it at x = -10.
 */
type P = [number, number]
type Start = { name: string; at: P }
const pad = (name: string | undefined, at: P, id?: string) => ({
  type: "rect", layers: ["top"], center: { x: at[0], y: at[1] }, width: 1.5, height: 0.6,
  connectedTo: name ? [name] : [], ...(id ? { circuitJsonMetadata: { pcb_port_id: id } } : {}),
})
const board = (starts: Start[], endOrder = starts.map((s) => s.name), extra: P[] = []): SimpleRouteJsonInput => {
  const obstacles: any[] = extra.map((at) => pad(undefined, at))
  const connections = starts.map((s) => {
    const end: P = [30, ((endOrder.length - 1) / 2 - endOrder.indexOf(s.name)) * 1.27]
    obstacles.push(pad(s.name, s.at, `${s.name}_a`), pad(s.name, end, `${s.name}_b`))
    return { name: s.name, pointsToConnect: [{ x: s.at[0], y: s.at[1], layer: "top", pcb_port_id: `${s.name}_a` }, { x: end[0], y: end[1], layer: "top", pcb_port_id: `${s.name}_b` }] }
  })
  const buses = [{ busId: "BUS", name: "BUS", connectionNames: starts.map((s) => s.name), traceWidth: 0.2 }]
  return { layerCount: 2, minTraceWidth: 0.15, obstacles, connections, bounds: { minX: -40, maxX: 40, minY: -30, maxY: 30 }, buses } as SimpleRouteJsonInput
}
const trunk = [{ x: -24, y: 0 }, { x: 25, y: 0 }]
const branch = [{ x: -10, y: -20 }, { x: -10, y: 0 }]
const cfg = (extra: Partial<BundleConfig> = {}, tree: object = {}): BundleConfig => ({
  bus: "BUS", path: trunk, branches: [branch], entry: "taps", maxUncoupled: "10mm", ...extra, tree: { planner: "guides", ...tree } as any,
})
const plan = (p: SimpleRouteJsonInput, c = cfg()) => planBundle(p, c)
const solve = (p: SimpleRouteJsonInput, c = cfg()) => solveGuidedLanes(p, { bundles: [c] })
const errorOf = (fn: () => unknown) => {
  try {
    fn()
  } catch (e) {
    return e as GuidedLanesError
  }
  return undefined
}
/** Plan with free pins, wire the end row in the planned order, and route it. */
const planAndRoute = (starts: Start[], c = cfg(), extra: P[] = []) => {
  const free = plan(board(starts, undefined, extra), { ...c, tree: { ...(c.tree as object), pins: "free" } as any })
  const wired = board(starts, [...free.order].reverse(), extra)
  checkTree(free)
  expect(free.slots!.length).toBe(starts.length)
  return { free, wired, routed: solve(wired, c) }
}
/** The closest two different lines' copper comes, edge to edge. */
const minGap = (traces: any[]) => {
  let best = Infinity
  const segs = traces.flatMap((t) => (t.route as any[]).slice(1).map((b, i) => ({ n: t.connection_name, a: t.route[i], b, w: b.width ?? 0.2 })))
  for (const s of segs) for (const o of segs) if (s.n < o.n) best = Math.min(best, segSegDist(s.a, s.b, o.a, o.b) - (s.w + o.w) / 2)
  return best
}
const X: Start = { name: "x", at: [-13, -12] } // 3 mm beside the branch, 12 mm under the trunk
const Y: Start = { name: "y", at: [5, -5] } // under the trunk, far from the branch
const freePins = (c = cfg()) => ({ ...c, tree: { ...(c.tree as object), pins: "free" } as any })

describe("guides planner: connecting", () => {
  test("each line taps the nearest straight, square", () => {
    const t = plan(board([X, Y]), freePins())
    expect(t.tapPoints).toEqual({ x: { x: -10, y: -12 }, y: { x: 5, y: 0 } })
    expect(t.approach).toEqual({})
  })

  test("an arm nothing taps is dropped, and an arm's straights before its first tap are trimmed", () => {
    expect(plan(board([Y]), freePins()).branches).toEqual([])
    const dogleg = [{ x: -20, y: -20 }, { x: -10, y: -20 }, { x: -10, y: 0 }]
    expect(plan(board([X, Y]), freePins(cfg({ branches: [dogleg] }))).branches).toEqual([dogleg.slice(1)])
  })

  test("a pad with something between it and the guide takes one bend: out along the guide, then square", () => {
    const { free, routed } = planAndRoute([{ name: "x", at: [-15, -12] }, Y], cfg(), [[-12.6, -12]])
    expect(free.approach).toEqual({ x: [{ x: -15, y: -11 }] })
    expect(free.tapPoints.x).toEqual({ x: -10, y: -11 })
    expect(routed.traces.length).toBe(2)
  })

  test("each bend stays with its own line, even when it sits nearer another line's pad", () => {
    // z's bend at (-15, -13) is nearer x's pad than z's own.
    const { free, routed } = planAndRoute([{ name: "x", at: [-15, -12] }, { name: "z", at: [-15, -14] }, Y], cfg(), [[-12.6, -12], [-12.6, -14]])
    expect(free.approach).toEqual({ x: [{ x: -15, y: -11 }], z: [{ x: -15, y: -13 }] })
    expect(routed.traces.length).toBe(3)
  })

  test("stubs keep clear of each other: a second line doesn't run along the first one's stub", () => {
    // x bends up to y = -11 to pass its blocker; z sits at y = -11 and would run straight along that leg.
    const { free, routed } = planAndRoute([{ name: "x", at: [-15, -12] }, { name: "z", at: [-18, -11] }, Y], cfg(), [[-12.6, -12]])
    expect(free.tapPoints.x!.y).toBe(-11)
    expect(free.tapPoints.z!.y).not.toBe(-11)
    expect(minGap(routed.traces)).toBeGreaterThan(0.15)
  })

  test("a pad out of reach of every straight → TREE_NO_ROUTE naming it", () => {
    const err = errorOf(() => plan(board([{ name: "far", at: [-35, -25] }, Y]), freePins()))
    expect(err?.code).toBe("TREE_NO_ROUTE")
    expect(err?.at).toBe("far")
  })
})

describe("guides planner: order", () => {
  const six: Start[] = [X, Y, { name: "a", at: [-7, -8] }, { name: "b", at: [-18, 6] }, { name: "c", at: [12, 6] }, { name: "d", at: [-13, -16] }]

  test("free pins give an order; wired that way, fixed pins give the same tree and it routes", () => {
    const { free, wired, routed } = planAndRoute(six)
    expect([...free.order].sort()).toEqual(["a", "b", "c", "d", "x", "y"])
    const fixed = plan(wired)
    expect(fixed.tapPoints).toEqual(free.tapPoints)
    expect(fixed.order).toEqual(fixed.slots!)
    expect(routed.traces.length).toBe(6)
    expect(minGap(routed.traces)).toBeGreaterThan(0.15)
  })

  test("the order is leaves-up: a branch's lines stay together as one block", () => {
    const order = plan(board(six), freePins()).order
    const onBranch = ["x", "a", "d"].map((n) => order.indexOf(n)).sort((m, n) => m - n)
    expect(onBranch[2]! - onBranch[0]!).toBe(2)
  })

  test("the plan doesn't depend on how the connections are listed", () => {
    const p = board(six)
    const shuffled = { ...p, connections: [...p.connections].reverse() }
    const a = plan(p, freePins())
    const b = plan(shuffled, freePins())
    expect(b.tapPoints).toEqual(a.tapPoints)
    expect(b.order).toEqual(a.order)
  })

  test("pins wired in an order the tree can't deliver → LANE_ORDER_MISMATCH", () => {
    const { free } = planAndRoute(six)
    const swapped = [...free.order].reverse()
    ;[swapped[0], swapped[5]] = [swapped[5]!, swapped[0]!]
    expect(errorOf(() => solve(board(six, swapped)))?.code).toBe("LANE_ORDER_MISMATCH")
  })
})

describe("guides planner: checked by stage 1", () => {
  test("a tap stage 1 refuses moves to another straight", () => {
    // Five lines tap the trunk from below, so its lanes spread down to within 1 mm of `near`: no room
    // for its tap there. It joins the branch beside it instead, with a bend to clear the merge.
    const five = [-20, -16, -12, -4, 0].map((x, i) => ({ name: `l${i}`, at: [x, -6] as P }))
    const side = [{ x: 12, y: -20 }, { x: 12, y: 0 }]
    const { free, routed } = planAndRoute([...five, { name: "near", at: [8, -2.4] }], cfg({ branches: [side] }))
    expect(free.tapPoints.near!.x).toBe(12)
    expect(free.approach!.near).toHaveLength(1)
    expect(routed.traces.length).toBe(6)
  })
})

describe("stage 1 cases the guides planner relies on", () => {
  test("two branches merge into the trunk at the same point, one from each side", () => {
    const up = [{ x: -10, y: 20 }, { x: -10, y: 0 }]
    const four: Start[] = [X, { name: "b", at: [-13, 12] }, { name: "c", at: [-7, -8] }, { name: "d", at: [-7, 8] }]
    const { free, routed } = planAndRoute(four, cfg({ branches: [branch, up] }))
    expect(free.branches.length).toBe(2)
    expect(routed.traces.length).toBe(4)
    expect(minGap(routed.traces)).toBeGreaterThan(0.15)
  })

  test("a tap exactly beside the path's first point", () => {
    const { free, routed } = planAndRoute([{ name: "s", at: [-24, -5] }, Y])
    expect(free.tapPoints.s).toEqual({ x: -24, y: 0 })
    expect(routed.traces.length).toBe(2)
  })

  test("approach waypoints can be given by connection name", () => {
    const p = board([{ name: "x", at: [-15, -12] }, Y], ["x", "y"], [[-12.6, -12]])
    const byName: BundleConfig = { bus: "BUS", path: trunk, branches: [branch], entry: "taps", maxUncoupled: "10mm", tapPoints: { x: { x: -10, y: -11 } }, approach: { x: [{ x: -15, y: -11 }] } }
    expect(solveGuidedLanes(p, { bundles: [byName] }).traces.length).toBe(2)
  })
})

describe("guides planner: random boards", () => {
  /** Small seeded PRNG so failures reproduce. */
  const rng = (seed: number) => () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32)

  test("every board routes with clear copper, or fails naming a line or the order", () => {
    const rand = rng(7)
    const up = [{ x: 8, y: 20 }, { x: 8, y: 0 }]
    const c = cfg({ branches: [branch, up], maxUncoupled: "25mm" })
    const counts: Record<string, number> = {}
    for (let trial = 0; trial < 300; trial++) {
      // 3–8 pads on a 0.5 mm grid, at least 3 mm apart and 4 mm off every guide, left of the end row.
      const starts: Start[] = []
      const n = 3 + Math.floor(rand() * 6)
      while (starts.length < n) {
        const at: P = [Math.round((-30 + rand() * 48) * 2) / 2, Math.round((-22 + rand() * 44) * 2) / 2]
        const offGuides = [trunk, branch, up].every((g) => pointSegDist({ x: at[0], y: at[1] }, g[0]!, g[1]!) >= 4)
        if (offGuides && starts.every((s) => Math.hypot(s.at[0] - at[0], s.at[1] - at[1]) >= 3)) starts.push({ name: `p${starts.length}`, at })
      }
      let outcome = "routed"
      try {
        const { routed } = planAndRoute(starts, c)
        expect(routed.traces.length).toBe(n)
        expect(minGap(routed.traces)).toBeGreaterThan(0.15)
      } catch (e) {
        if (!(e instanceof GuidedLanesError)) throw e
        outcome = e.code
        if (e.code === "TREE_NO_ROUTE") expect(starts.map((s) => s.name)).toContain(e.at!)
      }
      counts[outcome] = (counts[outcome] ?? 0) + 1
    }
    console.log("guides fuzz:", JSON.stringify(counts))
    expect(Object.keys(counts).every((k) => ["routed", "TREE_NO_ROUTE"].includes(k))).toBe(true)
    expect(counts.routed).toBeGreaterThan(250)
  }, 60_000)
})

describe("guides planner: determinism and metrics", () => {
  test("planning the same board twice gives the same plan", () => {
    const starts: Start[] = [X, Y, { name: "z", at: [-20, 8] }]
    const a = plan(board(starts), freePins())
    const b = plan(board(starts), freePins())
    expect(JSON.stringify(b)).toBe(JSON.stringify(a))
  })
  test("routed lines report detour, grouped, and bundle totals", () => {
    const r = solve(board([X, Y]))
    const b = r.report.bundles[0]!
    for (const l of b.lanes) {
      expect(l.detour).toBeGreaterThan(0.9)
      expect(l.detour).toBeLessThan(2)
      expect(l.grouped).toBeGreaterThanOrEqual(0)
      expect(l.grouped).toBeLessThanOrEqual(1)
    }
    expect(b.totalLength).toBeCloseTo(b.lanes.reduce((a, l) => a + l.length, 0), 9)
    expect(b.longestLine).toBeCloseTo(Math.max(...b.lanes.map((l) => l.length)), 9)
  })
})

describe("guides planner: a net with several pads is one lane", () => {
  /** The ordinary board plus a net "GND" with pads at `pads` (and its end pad in the row). */
  const withGnd = (pads: P[], lines: Start[], gndEnd = 0) => {
    const p = board(lines)
    const n = lines.length + 1
    const rowY = (i: number) => ((n - 1) / 2 - i) * 1.27
    // Re-wire the end row: the lines in order, GND at index gndEnd.
    const names = lines.map((l) => l.name)
    names.splice(gndEnd, 0, "GND")
    const obstacles: any[] = []
    const connections: any[] = []
    const mk = (name: string, at: P[]) => {
      const end: P = [30, rowY(names.indexOf(name))]
      at.forEach((a, i) => obstacles.push(pad(name, a, `${name}_${i}`)))
      obstacles.push(pad(name, end, `${name}_e`))
      connections.push({ name, pointsToConnect: [...at.map((a, i) => ({ x: a[0], y: a[1], layer: "top", pcb_port_id: `${name}_${i}` })), { x: end[0], y: end[1], layer: "top", pcb_port_id: `${name}_e` }] })
    }
    for (const l of lines) mk(l.name, [l.at])
    mk("GND", pads)
    return { ...p, obstacles, connections, buses: [{ busId: "BUS", name: "BUS", connectionNames: names, traceWidth: 0.2 }] } as SimpleRouteJsonInput
  }
  const lines: Start[] = [X, Y, { name: "a", at: [-7, -8] }, { name: "c", at: [12, 6] }]
  const gnd: P[] = [[-4, 7], [2, 9], [-1, 14]]

  test("three GND pads: one lane taps the nearest, the others are joined by stubs; all copper clear", () => {
    const free = plan(withGnd(gnd, lines), freePins())
    expect(Object.keys(free.joins!)).toEqual(["GND"])
    expect(free.joins!.GND!.length).toBe(2)
    expect(Object.keys(free.tapPoints).sort()).toEqual(["GND", "a", "c", "x", "y"])
    // Wire the end row in the planned order.
    const p2 = withGnd(gnd, lines)
    const rowY = (n: string) => ((free.order.length - 1) / 2 - [...free.order].reverse().indexOf(n)) * 1.27
    p2.obstacles.forEach((o: any) => { if (o.center.x === 30 && o.connectedTo[0]) o.center.y = rowY(o.connectedTo[0]) })
    p2.connections.forEach((c: any) => { c.pointsToConnect[c.pointsToConnect.length - 1].y = rowY(c.name) })
    const routed = solve(p2)
    const gndTraces = routed.traces.filter((t: any) => t.connection_name === "GND")
    expect(gndTraces.length).toBe(3) // lane + two stubs
    expect(routed.traces.filter((t: any) => t.connection_name !== "GND").length).toBe(4)
    expect(minGap(routed.traces)).toBeGreaterThan(0.15)
    // every GND pad is touched by GND copper
    for (const [x, y] of gnd) expect(gndTraces.some((t: any) => t.route.some((r: any) => Math.hypot(r.x - x, r.y - y) < 1e-6))).toBe(true)
  })

  test("a pad boxed in by another net's pads → TREE_NO_ROUTE naming the net", () => {
    const boxed = withGnd([...gnd, [20, 15]], lines)
    // a foreign pad ring around [20, 15]
    for (const d of [[-1.4, 0], [1.4, 0], [0, -1.2], [0, 1.2]]) boxed.obstacles.push(pad("other", [20 + d[0]!, 15 + d[1]!]) as any)
    const err = errorOf(() => plan(boxed, freePins()))
    expect(err?.code).toBe("TREE_NO_ROUTE")
    expect(err?.at).toBe("GND")
  })
})

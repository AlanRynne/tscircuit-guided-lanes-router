import { describe, expect, test } from "bun:test"
import { GuidedLanesError, planBundle, solveGuidedLanes, type BundleConfig, type SimpleRouteJsonInput } from "../src"
import { pointSegDist, segSegDist } from "../src/geometry"
import { MAX_UNCOUPLED_LADDER } from "../src/router"
import { checkTree, minGap } from "./helpers/plan"
import { slowDescribe } from "./helpers/slow"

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
  return { layerCount: 2, minTraceWidth: 0.15, minTraceToPadEdgeClearance: 0.15, obstacles, connections, bounds: { minX: -40, maxX: 40, minY: -30, maxY: 30 }, buses } as SimpleRouteJsonInput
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

describe("guides planner: TREE_NO_ROUTE says why and what to do", () => {
  const old = "draw a guide nearer the pad, give the bundle more room, or raise maxuncoupled"
  const fails = (starts: Start[], c = cfg(), extra: P[] = []) => {
    const t0 = performance.now()
    const err = errorOf(() => plan(board(starts, undefined, extra), freePins(c)))
    expect(performance.now() - t0).toBeLessThan(3000)
    expect(err).toBeInstanceOf(GuidedLanesError)
    expect(err!.code).toBe("TREE_NO_ROUTE")
    expect(err!.message.toLowerCase()).toContain(old)
    return err!
  }

  test("too far: the nearest straight, its distance, and the maxUncoupled that would allow it", () => {
    const err = fails([{ name: "far", at: [-35, -25] }, Y])
    expect(err.at).toBe("far")
    expect(err.message).toContain("the nearest straight (branch 0, (-10.000, -20.000) to (-10.000, 0.000)) is 25.50 mm away")
    expect(err.message).toContain("over maxUncoupled 10 mm (the way in is 30.00 mm); raise maxUncoupled to at least 31 mm")
  })

  test("raising maxUncoupled as told lets the pad through", () => {
    expect(() => plan(board([{ name: "far", at: [-35, -25] }, Y]), freePins(cfg({ maxUncoupled: "31mm" })))).not.toThrow()
  })

  test("too near: the distance it has and the distance the exit and jog need", () => {
    // slide: false: by default the trunk slides so the pad joins end-on (tests/slide.test.ts).
    const err = fails([{ name: "c", at: [5, -0.8] }], cfg({ branches: [], slide: false }))
    expect(err.at).toBe("c")
    expect(err.message).toContain("is only 0.80 mm from the straight, which needs 1.20 mm for its exit and jog; draw the guide at least 1.3 mm from the pad")
  })

  test("blocked by a pad: it names where the pad is", () => {
    // A column of foreign pads between the pad and the branch; the trunk is out of maxUncoupled.
    const column: P[] = Array.from({ length: 18 }, (_, j) => [-11.5, -20 + j])
    const err = fails([{ name: "x", at: [-15, -12] }], cfg(), column)
    expect(err.at).toBe("x")
    expect(err.message).toContain("its tap is blocked by the pad/obstacle at (-11.500, -12.000)")
  })

  test("blocked by another line's stub", () => {
    const err = fails([1, 2, 3, 4, 5, 6].map((i) => ({ name: `s${i}`, at: [-13, -3 - i * 1.5] as P })), cfg({ branches: [[{ x: -10, y: -9 }, { x: -10, y: 0 }]] }))
    expect(err.message).toMatch(/its tap is blocked by the stub of line s\d near \(/)
  })

  test("no room for N lanes on that straight: the usable stretch against where the pad's foot falls", () => {
    // The trunk is 5 mm long and the pads are 33 mm off its end: no foot, with 5 lanes' corners.
    const five = [1, 2, 3, 4, 5].map((i) => ({ name: `s${i}`, at: [-13, -1 - i * 1.2] as P }))
    const err = fails(five, cfg({ path: [{ x: 20, y: 0 }, { x: 25, y: 0 }], branches: [], maxUncoupled: "40mm" }))
    expect(err.message).toContain("no room for 5 lanes on that straight")
    expect(err.message).toContain("its usable stretch (after the corner cuts) is 0.00 to 5.00 mm along it of 5.00, and the pad's foot is at -33.00 mm")
  })

  test("a straight stage 1 keeps refusing: its last words are in the message", () => {
    // `near` is 2 mm under a trunk that five other lines have spread to within 0.6 mm of it (too close even to leave the pad at 45°), and no other guide is there.
    const five = [-20, -16, -12, -4, 0].map((x, i) => ({ name: `l${i}`, at: [x, -6] as P }))
    // Untapered: tapered lanes would hug the five pads and leave `near` room on the trunk.
    const err = fails([...five, { name: "near", at: [8, -2] }], cfg({ branches: [], taper: false }))
    expect(err.at).toBe("near")
    expect(err.message).toContain("stage 1 refused every straight it tried (last: SEGMENT_TOO_SHORT")
  })
})

describe("guides planner: it gives up promptly, with a GuidedLanesError", () => {
  test("every straight too short for any tap: one prompt TREE_NO_ROUTE naming a pad", () => {
    const starts: Start[] = [X, Y, { name: "a", at: [-7, -8] }, { name: "b", at: [-18, 6] }, { name: "c", at: [12, 6] }]
    const t0 = performance.now()
    const err = errorOf(() => solve(board(starts), cfg({ path: [{ x: 20, y: 0 }, { x: 25, y: 0 }], branches: [], maxUncoupled: "80mm" })))
    expect(performance.now() - t0).toBeLessThan(3000)
    expect(err).toBeInstanceOf(GuidedLanesError)
    expect(err!.code).toBe("TREE_NO_ROUTE")
    expect(starts.map((s) => s.name)).toContain(err!.at!)
    expect(err!.message).toContain("no room for 5 lanes on that straight")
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

  test('pins wired in an order the tree can\'t deliver, with swaps: "off" → LANE_ORDER_MISMATCH', () => {
    const { free } = planAndRoute(six)
    const swapped = [...free.order].reverse()
    ;[swapped[0], swapped[5]] = [swapped[5]!, swapped[0]!]
    expect(errorOf(() => solve(board(six, swapped), cfg({ swaps: "off" })))?.code).toBe("LANE_ORDER_MISMATCH")
  })

  test("the same pins with lane swaps (the default): the lanes swap into the pins' order, on the bottom layer", () => {
    const { free } = planAndRoute(six)
    const swapped = [...free.order].reverse()
    ;[swapped[0], swapped[5]] = [swapped[5]!, swapped[0]!]
    const { traces, report } = solve(board(six, swapped))
    expect(traces.length).toBe(6)
    const swaps = report.bundles[0]!.swaps!
    expect(swaps.length).toBeGreaterThan(0)
    expect(swaps.every((x) => x.under === "bottom" && x.vias > 0)).toBe(true)
    expect(minGap(traces)).toBeGreaterThan(0.15 - 1e-6)
  })
})

describe("guides planner: checked by stage 1", () => {
  test("a tap stage 1 refuses moves to another straight", () => {
    // Five lines tap the trunk from below, so its lanes spread down to within 0.6 mm of `near`: no room
    // for its tap there, even leaving the pad at 45°. It joins the branch beside it instead, with a bend to clear the merge.
    const five = [-20, -16, -12, -4, 0].map((x, i) => ({ name: `l${i}`, at: [x, -6] as P }))
    const side = [{ x: 12, y: -20 }, { x: 12, y: 0 }]
    // Untapered (taper: false): tapered, the lanes hug the five pads and `near` has room on the trunk.
    const { free, routed } = planAndRoute([...five, { name: "near", at: [8, -2] }], cfg({ branches: [side], taper: false }))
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

slowDescribe("guides planner: random boards", () => {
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

  test("eight GND pads on both sides of the guides, six other lines: one connected net, all copper clear", () => {
    const six: Start[] = [X, Y, { name: "a", at: [-7, -8] }, { name: "c", at: [12, 6] }, { name: "d", at: [-18, 10] }, { name: "e", at: [8, -9] }]
    // above and below the trunk, either side of the branch, and one inside the notch between them
    const pads8: P[] = [[-20, 7], [-4, 12], [9, 9], [19, 11], [-20, -9], [2, -13], [17, -8], [-14, -16]]
    const free = plan(withGnd(pads8, six, 2), freePins())
    expect(free.joins!.GND!.length).toBe(7)
    const p2 = withGnd(pads8, six, 2)
    const rowY = (n: string) => ((free.order.length - 1) / 2 - [...free.order].reverse().indexOf(n)) * 1.27
    p2.obstacles.forEach((o: any) => { if (o.center.x === 30 && o.connectedTo[0]) o.center.y = rowY(o.connectedTo[0]) })
    p2.connections.forEach((c: any) => { c.pointsToConnect[c.pointsToConnect.length - 1].y = rowY(c.name) })
    const routed = solve(p2)
    const gnd = routed.traces.filter((t: any) => t.connection_name === "GND")
    expect(gnd.length).toBe(8) // the lane and seven joins
    expect(routed.traces.filter((t: any) => t.connection_name !== "GND").length).toBe(6)
    expect(minGap(routed.traces)).toBeGreaterThan(0.15)
    // every GND pad is touched, and the net is one piece: traces touch each other (within a width) or a common GND pad
    for (const [x, y] of pads8) expect(gnd.some((t: any) => t.route.some((r: any) => Math.hypot(r.x - x, r.y - y) < 1e-6))).toBe(true)
    const parent = gnd.map((_: any, i: number) => i)
    const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)))
    const segs = gnd.map((t: any) => (t.route as any[]).slice(1).map((b, i) => [t.route[i], b]))
    gnd.forEach((_: any, i: number) => gnd.forEach((__: any, k: number) => {
      if (i < k && segs[i].some(([a, b]: any) => segs[k].some(([c, d]: any) => segSegDist(a, b, c, d) <= 0.2 + 1e-6))) parent[find(i)] = find(k)
    }))
    for (const [x, y] of pads8) {
      const on = gnd.map((_: any, i: number) => i).filter((i: number) => gnd[i].route.some((r: any) => Math.abs(r.x - x) <= 0.75 && Math.abs(r.y - y) <= 0.3))
      for (const i of on) parent[find(i)] = find(on[0]!)
    }
    expect(new Set(gnd.map((_: any, i: number) => find(i))).size).toBe(1)
  })

  test("a pad boxed in by another net's pads → TREE_NO_ROUTE naming the net", () => {
    const boxed = withGnd([...gnd, [20, 15]], lines)
    // a closed frame of foreign pads around [20, 15] (no way out between them at the clearance)
    for (const [dx, dy, w, h] of [[-1.4, 0, 0.6, 2.2], [1.4, 0, 0.6, 2.2], [0, -1, 3.4, 0.6], [0, 1, 3.4, 0.6]] as const) boxed.obstacles.push({ ...pad("other", [20 + dx, 15 + dy]), width: w, height: h } as any)
    const err = errorOf(() => plan(boxed, freePins()))
    expect(err?.code).toBe("TREE_NO_ROUTE")
    expect(err?.at).toBe("GND")
  })
})

describe("guides planner: widening an unset maxUncoupled", () => {
  // One pad 12 mm under the trunk: out of reach at the default 5 mm, in reach at 14 mm.
  const Z: Start = { name: "z", at: [5, -12] }
  const auto = (extra: Partial<BundleConfig> = {}): BundleConfig => ({ bus: "BUS", path: trunk, entry: "taps", tree: { pins: "free" } as any, ...extra })

  test("unset: guides retries wider and is still the planner used", () => {
    const t = plan(board([Z]), auto())
    expect(t.maxUncoupledUsed).toBe(14)
    expect(t.tapPoints.z).toEqual({ x: 5, y: 0 })
  })

  test("unset: the routed bundle reports the widened value", () => {
    const r = solveGuidedLanes(board([Z]), { bundles: [auto({ tree: "auto" })] })
    expect(r.report.bundles[0]!.tree?.maxUncoupledUsed).toBe(14)
  })

  test("explicit maxUncoupled is never widened", () => {
    const c = auto({ maxUncoupled: "5mm" })
    expect(errorOf(() => plan(board([Z]), { ...c, tree: { planner: "guides", pins: "free" } as any }))?.code).toBe("TREE_NO_ROUTE")
    // Default planner: falls back to search as before, never to a widened guides plan.
    let used: number | undefined = -1
    const err = errorOf(() => (used = plan(board([Z]), c).maxUncoupledUsed))
    expect(err !== undefined || used === undefined).toBe(true)
  })

  test("the ladder is short and ascending", () => {
    expect(MAX_UNCOUPLED_LADDER.length).toBeLessThanOrEqual(3)
    expect([...MAX_UNCOUPLED_LADDER].sort((a, b) => a - b)).toEqual(MAX_UNCOUPLED_LADDER)
    expect(MAX_UNCOUPLED_LADDER[0]).toBeGreaterThan(5)
  })
})

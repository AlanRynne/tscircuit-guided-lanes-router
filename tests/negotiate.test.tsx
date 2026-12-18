import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { allFixtures } from "../examples/fixtures"
import { neg1Bundles } from "../examples/negotiate"
import { GuidedLanesError, canonicalOrder, negotiate, shiftStraights, shoveAwayFromCopper, type BundleConfig, type RoutedBundle, type SimpleRouteJsonInput } from "../src"
import type { CopperSeg } from "../src/router"
import { dir, dist, dot, segSegDist } from "../src/geometry"
import { renderWithLanes, type RenderResult } from "./fixtures/harness"
import { SLOW_FIXTURES, SLOW_FIXTURE_TIMEOUT, slowTest } from "./helpers/slow"

setDefaultTimeout(60_000)

/** Two hand-built 4-lane buses, A at y = +5 and B at y = −1, pads at x = ±30. */
function twoBuses(): SimpleRouteJsonInput {
  const obstacles: any[] = []
  const connections: any[] = []
  const buses: any[] = []
  for (const [bus, y0, n] of [["A", 5, 4], ["B", -1, 6]] as const) {
    const names: string[] = []
    for (let k = 0; k < n; k++) {
      const name = `${bus}${k}`
      names.push(name)
      const y = y0 + (k - (n - 1) / 2) * 1.27
      const pts = [-30, 30].map((x, e) => {
        const id = `${name}_${e}`
        obstacles.push({ type: "rect", layers: ["top"], center: { x, y }, width: 1.5, height: 0.6, connectedTo: [name], circuitJsonMetadata: { pcb_port_id: id } })
        return { x, y, layer: "top", pcb_port_id: id }
      })
      connections.push({ name, pointsToConnect: pts })
    }
    buses.push({ busId: bus, name: bus, connectionNames: names, traceWidth: 0.2 })
  }
  return { layerCount: 2, minTraceWidth: 0.15, minTraceToPadEdgeClearance: 0.15, obstacles, connections, bounds: { minX: -40, maxX: 40, minY: -20, maxY: 20 }, buses } as SimpleRouteJsonInput
}

/** A stand-in route: the bundle's copper is one segment tagged with what it was routed against. */
const fake = (bundle: string, tag: string): RoutedBundle =>
  ({ traces: [], copper: [{ a: { x: 0, y: 0 }, b: { x: 1, y: 0 }, width: 0.2, layer: "top", connection: tag, bundle, role: "lane" }], report: {} as any, centerline: [] }) as RoutedBundle
const collision = (bundle: string, at = "lane of A0 near (0, 0)–(1, 0)") => new GuidedLanesError("OBSTACLE_COLLISION", bundle, "runs into something", at)

describe("canonical order", () => {
  test("costliest first (lanes × pad-to-pad length), whatever order the bundles are listed in", () => {
    const srj = twoBuses()
    const a: BundleConfig = { bus: "A" }
    const b: BundleConfig = { bus: "B" }
    // B has 6 lines, A 4, over the same length.
    expect(canonicalOrder(srj, [a, b])).toEqual([1, 0])
    expect(canonicalOrder(srj, [b, a])).toEqual([0, 1])
  })

  test("saved routes replay first, and `before` moves a bus ahead of the bus it names (D-031)", () => {
    const srj = twoBuses()
    const a: BundleConfig = { bus: "A" }
    const b: BundleConfig = { bus: "B" }
    expect(canonicalOrder(srj, [{ ...a, replay: {} as any }, b])).toEqual([0, 1])
    expect(canonicalOrder(srj, [{ ...a, before: ["B"] }, b])).toEqual([0, 1])
    // A part of B counts as B; a replay can't be jumped.
    expect(canonicalOrder(srj, [{ ...a, before: ["B"] }, { ...b, lines: ["B0"], part: "1" }])).toEqual([0, 1])
    expect(canonicalOrder(srj, [{ ...a, before: ["B"] }, { ...b, replay: {} as any }])).toEqual([1, 0])
  })

  test("a bus routed first by `before` isn't ripped up by the bus it names", () => {
    const srj = twoBuses()
    const calls: string[] = []
    // B (costlier) would normally go first; A asks to go before it. B can't route beside A's copper: with A held,
    // B's refusal stands (no rip-up of A) instead of A being moved out of the way.
    const res = (() => {
      try {
        return negotiate({
          srj,
          bundles: [{ bus: "A", before: ["B"] }, { bus: "B" }],
          route: (cfg, _i, copper) => {
            calls.push(`${cfg.bus}:${copper.length}`)
            if (cfg.bus === "B" && copper.some((c) => c.bundle === "A")) throw collision("B")
            return fake(cfg.bus!, String(copper.length))
          },
        })
      } catch (e) {
        return e
      }
    })()
    expect(res).toBeInstanceOf(GuidedLanesError)
    expect(calls[0]).toBe("A:0")
    expect(calls.filter((c) => c.startsWith("A:")).length).toBe(1)
  })
})

describe("shove geometry", () => {
  test("shiftStraights moves a straight square to itself; its neighbours keep their directions; ends stay", () => {
    const path = [{ x: -25, y: 5 }, { x: -12, y: 5 }, { x: -8, y: 1 }, { x: 8, y: 1 }, { x: 12, y: 5 }, { x: 25, y: 5 }]
    // Straight 2 runs left to right: left is +y.
    const out = shiftStraights(path, new Map([[2, 1.5]]))!
    expect(out[0]).toEqual(path[0]!)
    expect(out[5]).toEqual(path[5]!)
    expect(out[2]!.y).toBeCloseTo(2.5, 9)
    expect(out[3]!.y).toBeCloseTo(2.5, 9)
    for (let k = 0; k < path.length - 1; k++) expect(dot(dir(out[k]!, out[k + 1]!), dir(path[k]!, path[k + 1]!))).toBeCloseTo(1, 9)
  })

  test("a shove that would turn a straight round is refused", () => {
    const path = [{ x: -25, y: 5 }, { x: -12, y: 5 }, { x: -8, y: 1 }, { x: 8, y: 1 }, { x: 12, y: 5 }, { x: 25, y: 5 }]
    expect(shiftStraights(path, new Map([[2, 10]]))).toBeUndefined()
  })

  test("shoveAwayFromCopper moves only the straights too near the copper, away from it, by at least the shortfall", () => {
    const srj = twoBuses()
    const cfg = neg1Bundles[0]!
    const copper: CopperSeg[] = [{ a: { x: -25, y: 0 }, b: { x: 25, y: 0 }, width: 0.2, layer: "top", connection: "B0", bundle: "B", role: "lane" }]
    const [first] = shoveAwayFromCopper(srj, cfg, 0, copper)
    expect(first).toBeDefined()
    const p = first!.path!
    expect(p[0]).toEqual(cfg.path![0]!)
    expect(p[p.length - 1]).toEqual(cfg.path![cfg.path!.length - 1]!)
    // The dip's straight moved up (away from the copper below it), and now keeps the lanes' half width plus clearance.
    expect(p[2]!.y).toBeGreaterThan(1)
    expect(segSegDist(p[2]!, p[3]!, copper[0]!.a, copper[0]!.b)).toBeGreaterThan(1)
    // A path with no inner straight can't be shoved.
    expect(shoveAwayFromCopper(srj, { bus: "A", path: [{ x: -25, y: 5 }, { x: 25, y: 5 }] }, 0, copper)).toEqual([])
  })
})

describe("negotiate (injected router)", () => {
  const srj = twoBuses()
  const A: BundleConfig = { bus: "A", path: neg1Bundles[0]!.path }
  const B: BundleConfig = { bus: "B" }

  test("no conflict: each bundle routes once, in the canonical order, and nothing is counted", () => {
    const calls: string[] = []
    const res = negotiate({ srj, bundles: [A, B], route: (cfg) => (calls.push(cfg.bus!), fake(cfg.bus!, "x")) })
    expect(calls).toEqual(["B", "A"])
    expect(res.order).toEqual([1, 0])
    expect(res.stats.map((s) => [s.shoves, s.ripUps, s.tapShoves])).toEqual([[0, 0, 0], [0, 0, 0]])
  })

  test("shove: A runs into B, so A's guide is shoved off B's lanes", () => {
    // A fails unless its guide was moved.
    const route = (cfg: BundleConfig, _i: number, copper: CopperSeg[]) => {
      if (cfg.bus === "A" && copper.some((c) => c.bundle === "B") && cfg.path === A.path) throw collision("A")
      return fake(cfg.bus!, "x")
    }
    const res = negotiate({ srj, bundles: [A, B], route })
    expect(res.stats[0]).toMatchObject({ shoves: 1, ripUps: 0 })
    expect(res.stats[1]).toMatchObject({ shoves: 0, ripUps: 0 })
    expect(res.cfgs[0]!.path).not.toBe(A.path)
  })

  test("rip-up: a bundle that can't be shoved is routed first, and the blocker routes again around it", () => {
    // Neither has an inner straight to shove; A routes only where B isn't yet; B adapts to whatever is there.
    const A2: BundleConfig = { bus: "A" }
    const route = (cfg: BundleConfig, _i: number, copper: CopperSeg[]) => {
      if (cfg.bus === "A" && copper.some((c) => c.bundle === "B" && c.connection === "first")) throw collision("A")
      return fake(cfg.bus!, cfg.bus === "B" && !copper.length ? "first" : "around")
    }
    const res = negotiate({ srj, bundles: [A2, B], route })
    expect(res.stats[1]).toMatchObject({ ripUps: 1 })
    expect(res.routed[1]!.copper[0]!.connection).toBe("around")
  })

  test("bounded: two bundles that can never both route end in the first error", () => {
    const A2: BundleConfig = { bus: "A" }
    let calls = 0
    const route = (cfg: BundleConfig, _i: number, copper: CopperSeg[]) => {
      calls++
      if (copper.length) throw collision(cfg.bus!)
      return fake(cfg.bus!, "x")
    }
    expect(() => negotiate({ srj, bundles: [A2, B], route })).toThrow(/OBSTACLE_COLLISION/)
    expect(calls).toBeLessThan(40)
  })

  test("saved routes: a replayed bus routes first and is never shoved or ripped up (no one asks it to move)", () => {
    // B (6 lines) would route first; A is replayed from saved routes, so A goes first. B can't route beside A.
    const saved = { key: "k", routes: [] }
    const A2: BundleConfig = { bus: "A", replay: saved }
    const B2: BundleConfig = { bus: "B" }
    const calls: string[] = []
    const route = (cfg: BundleConfig, _i: number, copper: CopperSeg[]) => {
      calls.push(`${cfg.bus}${copper.length ? "+" : ""}`)
      if (cfg.bus === "B" && copper.some((c) => c.bundle === "A")) throw collision("B")
      return fake(cfg.bus!, "x")
    }
    expect(() => negotiate({ srj, bundles: [A2, B2], route })).toThrow(/OBSTACLE_COLLISION/)
    // A once, B once against it: no "would B route without A?" retry, no rip-up of A.
    expect(calls).toEqual(["A", "B+"])
    expect(canonicalOrder(srj, [A2, B2])).toEqual([0, 1])
  })

  test("a failure no other bundle causes is not negotiated", () => {
    const route = (cfg: BundleConfig) => {
      if (cfg.bus === "A") throw new GuidedLanesError("LANE_ORDER_MISMATCH", "A", "crossed")
      return fake(cfg.bus!, "x")
    }
    expect(() => negotiate({ srj, bundles: [A, B], route })).toThrow(/LANE_ORDER_MISMATCH/)
  })

  test("local shove: a tap line whose lane runs into a pad taps another straight before any bundle is shoved", () => {
    const T: BundleConfig = { bus: "A", entry: "taps", path: [{ x: -25, y: 0 }, { x: -10, y: 0 }, { x: -10, y: 10 }, { x: 25, y: 10 }] }
    const route = (cfg: BundleConfig) => {
      if (cfg.bus === "A" && !cfg.tapPoints?.A1) throw collision("A", "lane of A1 near (0, 0)–(1, 0)")
      return fake(cfg.bus!, "x")
    }
    const res = negotiate({ srj, bundles: [T], route })
    expect(res.stats[0]).toMatchObject({ tapShoves: 1, shoves: 0, ripUps: 0 })
    expect(res.cfgs[0]!.tapPoints?.A1).toBeDefined()
    expect(res.stats[0]!.notes[0]).toContain("A1 taps the straight")
  })
})

/* ---- Boards ---- */

const sig = (r: RenderResult) =>
  JSON.stringify(r.traces.map((t: any) => [t.connection_name ?? t.pcb_trace_id, t.route.map((p: any) => [p.route_type, +(p.x ?? 0).toFixed(6), +(p.y ?? 0).toFixed(6), p.layer ?? p.from_layer])]).sort())
const clean = (r: RenderResult) => {
  expect(r.errors.map((e) => e.message)).toEqual([])
  expect(r.drc.filter((e: any) => e.type !== "pcb_trace_style_warning").map((e: any) => e.message)).toEqual([])
}
const byId = (id: string) => allFixtures.find((f) => f.id === id)!
/** Every fixture with two bundles or more; slow ones (CROSS-2L takes ~25 s a render) run with SLOW=1 only, with a long timeout. */
const MULTI = allFixtures.filter((f) => f.bundles.length > 1).map((f) => f.id)

describe("order-insensitivity: every fixture with two bundles or more routes the same with its bundles reversed", () => {
  test("the list covers the two-bundle fixtures", () => {
    for (const id of ["I2", "R1", "MATRIX-TR", "CROSS-2L", "NEG1", "NEG2"]) expect(MULTI).toContain(id)
  })
  for (const id of MULTI) {
    const slow = SLOW_FIXTURES.includes(id)
    const t = slow ? slowTest : test
    t(id, async () => {
      const f = byId(id)
      const fwd = await renderWithLanes(f.board, f.bundles, f.options, f.withCircuit)
      const rev = await renderWithLanes(f.board, [...f.bundles].reverse(), f.options, f.withCircuit)
      expect(sig(rev)).toBe(sig(fwd))
      // A board that fails falls back to config order, so its error names the first listed bundle that fails: the
      // same error, possibly for another bundle.
      const codes = (r: RenderResult) => r.errors.map((e) => String(e.message).replace(/ in bundle "[^"]*"/, "").split(":")[0]).sort()
      expect(codes(rev)).toEqual(codes(fwd))
    }, slow ? SLOW_FIXTURE_TIMEOUT : undefined)
  }
})

describe("negotiation boards", () => {
  test("NEG1: in config order with negotiation off, A runs into B; negotiated, A's guide is shoved and both route clean", async () => {
    const f = byId("NEG1")
    const seq = await renderWithLanes(f.board, [...f.bundles].reverse(), { negotiate: false })
    expect(seq.errors.map((e) => e.message).join("\n")).toContain("OBSTACLE_COLLISION")
    for (const bundles of [f.bundles, [...f.bundles].reverse()]) {
      const r = await renderWithLanes(f.board, bundles)
      clean(r)
      expect(r.traces.length).toBe(10)
      const a = r.report!.bundles.find((b) => b.bundle === "A")!
      const b = r.report!.bundles.find((b) => b.bundle === "B")!
      expect(a.negotiation).toMatchObject({ shoves: 1, ripUps: 0 })
      expect(b.negotiation).toMatchObject({ shoves: 0, ripUps: 0 })
      // Shoved off B, A then relaxes as before.
      expect(a.relax?.kept).toBe("relaxed")
    }
  })

  test("NEG2: in config order the route depended on the order; negotiated it doesn't, and it is clean", async () => {
    const f = byId("NEG2")
    const s1 = await renderWithLanes(f.board, f.bundles, { negotiate: false })
    const s2 = await renderWithLanes(f.board, [...f.bundles].reverse(), { negotiate: false })
    expect(sig(s1)).not.toBe(sig(s2))
    const n1 = await renderWithLanes(f.board, f.bundles)
    clean(n1)
    expect(n1.report!.bundles.every((b) => b.negotiation?.shoves === 0 && b.negotiation?.ripUps === 0)).toBe(true)
  })

  test("negotiate: false gives no negotiation report", async () => {
    const f = byId("I2")
    const r = await renderWithLanes(f.board, f.bundles, { negotiate: false })
    expect(r.report!.bundles.every((b) => b.negotiation === undefined)).toBe(true)
  })
})

describe("who is in a refused bus's way (D-031)", () => {
  test("stage 1 names the bus whose copper it ran into; a part counts as its bus", async () => {
    const { namedBlockers, blockersOf } = await import("../src/pipeline")
    const { resolveBundle } = await import("../src/bundle")
    const err = new GuidedLanesError("OBSTACLE_COLLISION", "A", "passes 0.050 mm from a trace of B0 (B/2); needs 0.1 mm")
    expect(namedBlockers(err)).toEqual(["B"])
    const srj = twoBuses()
    const rb = resolveBundle(srj, { bus: "A" }, 0)
    expect(blockersOf({ srj, routed: fake("B/2", "x").copper }, rb, err)).toEqual(["B"])
    // Nothing else routed: nobody to blame.
    expect(blockersOf({ srj, routed: [] }, rb, err)).toEqual([])
  })

  test("every blocker at once: routed again without the first, whoever it runs into next is named too (D-041)", async () => {
    const { everyBlocker, stretchOf } = await import("../src/pipeline")
    const { resolveBundle } = await import("../src/bundle")
    const srj = twoBuses()
    const rb = resolveBundle(srj, { bus: "A" }, 0)
    const seg = (bundle: string, x0: number, x1: number, y: number, layer = "top"): CopperSeg => ({ a: { x: x0, y }, b: { x: x1, y }, width: 0.2, layer, connection: `${bundle}0`, bundle, role: "lane" })
    const routed = [seg("B", -5, 5, 0), seg("C/2", 10, 20, 0), seg("D", -20, -10, 9)]
    const hit = (bus: string) => new GuidedLanesError("OBSTACLE_COLLISION", "A", `passes 0.000 mm from a trace of ${bus}0 (${bus}); needs 0.1 mm`)
    // Stand-in routing: A runs along y = 0 and refuses the first bus still in its way, left to right.
    const route = [seg("A", -30, 30, 0)]
    const tries: string[][] = []
    const retry = (copper: CopperSeg[]) => {
      tries.push([...new Set(copper.map((c) => c.bundle))])
      const first = ["B", "C/2"].find((b) => copper.some((c) => c.bundle === b))
      return first ? hit(first.replace(/\/\d+$/, "")) : { copper: route }
    }
    const out = everyBlocker({ srj, routed }, rb, hit("B"), undefined, retry)
    // B named first, then C (a part counts as its bus); D is nowhere near A's way, so it is never named.
    expect(out.names).toEqual(["B", "C"])
    expect(out.routed?.copper).toBe(route)
    expect(tries).toEqual([["C/2", "D"], ["D"]])
    // Without a retry: the first blocker only, as before.
    expect(everyBlocker({ srj, routed }, rb, hit("B")).names).toEqual(["B"])
    // The stretch of B's copper in A's way: on A's layer, end to end along it.
    expect(stretchOf([seg("B", -5, 5, 0)], route, 0.15)).toEqual({ layer: "top", from: { x: -5, y: 0 }, to: { x: 5, y: 0 } })
    // Copper on the other layer isn't in the way.
    expect(stretchOf([seg("B", -5, 5, 0, "bottom")], route, 0.15)).toBeUndefined()
  })

  test("the fixes name every saved blocker, and offer moving one to the other layer where it crosses (D-041)", async () => {
    const { fixesFor } = await import("../src/issues")
    const err = new GuidedLanesError("OBSTACLE_COLLISION", "A", "passes 0.000 mm from a trace of B0 (B); needs 0.1 mm")
    const fixes = fixesFor(err, { bus: "A", path: "auto" }, {
      blockedBy: [
        { bus: "B", saved: true, stretch: { layer: "top", from: { x: -5, y: 0 }, to: { x: 5, y: 0 } } },
        { bus: "C", saved: true },
      ],
    })
    const together = fixes.find((f) => f.kind === "mechanical" && f.together)
    expect(together).toMatchObject({ together: ["B", "C"], guide: { before: ["B", "C"] } })
    const q = fixes.find((f) => f.kind === "design" && /another layer/.test(f.question))
    expect(q?.kind === "design" && q.options.map((o) => o.label)).toEqual(["Route them together, this one first", "Move B to bottom there"])
  })
})

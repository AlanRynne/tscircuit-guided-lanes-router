import { describe, expect, test } from "bun:test"
import { GuidedLanesError, type GuidedLanesErrorCode } from "../src/errors"
import { type Pt, segSegDist, segShapeDist, dist } from "../src/geometry"
import { clearanceViolations, netMatcher, obstacleShape, resolveBundle, type CopperSeg, type RouteContext } from "../src/router"
import { edgeClearance } from "../src/rules"
import { ALL_LAYERS, clipToStrip, LayerIndex, segBox, shapeBox } from "../src/spatial"
import type { SimpleRouteJsonInput, SrjWire } from "../src/types"

/** Deterministic PRNG (mulberry32), so a failing seed reproduces. */
const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

const fmt = (p: Pt) => `(${p.x.toFixed(3)}, ${p.y.toFixed(3)})`

/**
 * The oracle: stage 1's clearance check as it was before the spatial index (src/router.ts, Phase 1), every
 * obstacle against every copper segment, every earlier trace against every segment, every pair of the
 * bundle's own segments; collecting every violation where it used to throw the first.
 */
function allPairsViolations(ctx: RouteContext, rb: ReturnType<typeof resolveBundle>, copper: CopperSeg[], lanes: { startPads: any[]; endPads: any[] }[], freeEnds = false) {
  const out: GuidedLanesError[] = []
  const fail = (code: GuidedLanesErrorCode, _b: unknown, detail: string, at: string, extra?: object) => out.push(Object.assign(new GuidedLanesError(code, rb.label, detail, at), extra))
  const { srj } = ctx
  const endPorts = new Set(lanes.flatMap((l) => l.endPads.map((x) => x.point.pcb_port_id ?? x.point.pointId)))
  const ownPadPorts = new Set(lanes.flatMap((l) => [...l.startPads, ...l.endPads].map((x) => x.point.pcb_port_id ?? x.point.pointId)))
  const holeClear = rb.rules.traceToHole
  const where = (c: CopperSeg) => `${c.role} of ${c.connection} near ${fmt(c.a)}–${fmt(c.b)}`
  const sameNet = netMatcher(srj)
  const { outline, boardEdge } = rb.rules
  for (const c of copper) {
    const d = edgeClearance(c.a, c.b, c.width, outline)
    if (d < boardEdge - 1e-6)
      fail("OBSTACLE_COLLISION", rb, d < 0 ? `copper leaves the board near ${fmt(c.a)}` : `copper comes within ${d.toFixed(3)} mm of the board edge; needs ${boardEdge} mm`, where(c))
  }
  for (const o of srj.obstacles) {
    if (o.isCopperPour) continue
    const shape = obstacleShape(o)
    for (const c of copper) {
      const need = o.isNonPlatedHole ? holeClear : c.role === "via" ? rb.rules.viaToPad : rb.clearance
      if (!o.layers.includes(c.layer) && !o.isNonPlatedHole) continue
      if (o.connectedTo.some((n) => sameNet(n, c.connection))) continue
      const d = segShapeDist(c.a, c.b, shape) - c.width / 2
      if (d < need - 1e-6) {
        const port = o.circuitJsonMetadata?.pcb_port_id
        if (freeEnds && port !== undefined && endPorts.has(port)) continue
        const bundlePad = port !== undefined && ownPadPorts.has(port)
        fail(
          bundlePad && c.role !== "lane" ? "ENTRY_PITCH_TOO_SMALL" : "OBSTACLE_COLLISION",
          rb,
          `${d <= -c.width / 2 ? "overlaps" : `passes ${Math.max(0, d).toFixed(3)} mm from`} ${port ? `pad ${port}` : `obstacle ${o.obstacleId ?? fmt(o.center)}`}; needs ${need} mm`,
          where(c),
          port !== undefined && c.role === "lane" ? { refusal: { kind: "near-pad", pad: port, lane: [c.a, c.b], padAt: o.center, short: need - d } } : undefined,
        )
      }
    }
  }
  const others: CopperSeg[] = [...ctx.routed]
  for (const t of srj.traces ?? []) {
    const wires = t.route.filter((r): r is SrjWire => r.route_type === "wire")
    for (let i = 0; i < wires.length - 1; i++) {
      const a = wires[i]!
      const z = wires[i + 1]!
      if (a.layer !== z.layer) continue
      others.push({ a, b: z, width: a.width, layer: a.layer, connection: t.connection_name ?? t.pcb_trace_id, bundle: "(earlier phase)", role: "lane" })
    }
  }
  for (const t of srj.traces ?? [])
    for (const r of t.route)
      if (r.route_type === "via")
        for (const layer of [String(r.from_layer), String(r.to_layer)])
          others.push({ a: r as unknown as Pt, b: r as unknown as Pt, width: Number(r.via_diameter ?? rb.rules.existingViaDiameter), layer, connection: t.connection_name ?? t.pcb_trace_id, bundle: "(earlier phase)", role: "via" })
  for (const o of others) {
    for (const c of copper) {
      if (o.layer !== c.layer || sameNet(o.connection, c.connection)) continue
      const centre = segSegDist(c.a, c.b, o.a, o.b)
      const gap = centre - (c.width + o.width) / 2
      const need = c.role === "via" && o.role === "via" ? rb.rules.viaToVia : rb.clearance
      if (gap < need - 1e-6) {
        fail("OBSTACLE_COLLISION", rb, `passes ${Math.max(0, gap).toFixed(3)} mm from a ${o.role === "via" ? "via" : "trace"} of ${o.connection} (${o.bundle}); needs ${need} mm`, where(c))
        continue
      }
      const spacing = rb.spacingToOther && c.role !== "via" && o.role !== "via" ? rb.spacingToOther(o.width) : 0
      if (centre < spacing - 1e-6)
        fail("OBSTACLE_COLLISION", rb, `runs ${centre.toFixed(3)} mm centre to centre from a trace of ${o.connection} (${o.bundle}); pcbSpacingToOtherSignals needs ${+spacing.toFixed(4)} mm`, where(c))
    }
  }
  const inner = Math.min(rb.clearance, rb.pitch - rb.width) - 1e-6
  for (let i = 0; i < copper.length; i++)
    for (let k = i + 1; k < copper.length; k++) {
      const c = copper[i]!
      const o = copper[k]!
      if (c.layer !== o.layer) continue
      if (c.connection === o.connection) {
        if (c.role === "extra" || o.role === "extra" || c.role === "via" || o.role === "via" || c.s0 === undefined || o.s0 === undefined) continue
        const [first, second] = c.s0 < o.s0 ? [c, o] : [o, c]
        if (second.s0! - (first.s0! + dist(first.a, first.b)) < 4 * (c.width + rb.clearance)) continue
        const gap = segSegDist(c.a, c.b, o.a, o.b) - c.width
        if (gap < rb.clearance - 1e-6) fail("OBSTACLE_COLLISION", rb, `lane ${c.connection} comes within ${Math.max(0, gap).toFixed(3)} mm of itself; the path folds back too tightly`, where(c))
        continue
      }
      const gap = segSegDist(c.a, c.b, o.a, o.b) - (c.width + o.width) / 2
      if (gap < inner)
        fail(c.role === "lane" && o.role === "lane" ? "OBSTACLE_COLLISION" : "ENTRY_PITCH_TOO_SMALL", rb, `lanes ${c.connection} and ${o.connection} come within ${Math.max(0, gap).toFixed(3)} mm`, where(c))
    }
  return out
}

/** A random board, earlier copper and a bundle's copper, crowded enough that most draws collide somewhere. */
function randomCase(seed: number) {
  const r = rng(seed)
  const U = (a: number, b: number) => a + (b - a) * r()
  const pick = <T>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)]!
  const P = (): Pt => ({ x: U(-10, 10), y: U(-8, 8) })
  const layers = ["top", "bottom", "inner1"] as const
  const lanes = ["A", "B", "C", "D"]
  const nets = [...lanes, "N1", "N2", "N3", "GND"]
  const obstacles: any[] = []
  const nObs = Math.floor(U(0, 60))
  for (let i = 0; i < nObs; i++) {
    const kind = r()
    const net = r() < 0.5 ? [pick(nets)] : r() < 0.2 ? [pick(nets), pick(nets)] : []
    const port = r() < 0.6 ? `p${i}` : undefined
    obstacles.push({
      type: r() < 0.3 ? "oval" : "rect",
      shape: kind < 0.3 ? "circle" : undefined,
      layers: r() < 0.3 ? ["top", "bottom"] : [pick(layers)],
      center: P(),
      width: U(0.2, 3),
      height: U(0.2, 3),
      ccwRotationDegrees: r() < 0.4 ? U(0, 360) : r() < 0.5 ? 45 : 0,
      connectedTo: net,
      isNonPlatedHole: r() < 0.08 ? true : undefined,
      isCopperPour: r() < 0.05 ? true : undefined,
      obstacleId: r() < 0.5 ? `o${i}` : undefined,
      ...(port ? { circuitJsonMetadata: { pcb_port_id: port } } : {}),
    })
  }
  const traces: any[] = []
  const nTr = Math.floor(U(0, 8))
  for (let t = 0; t < nTr; t++) {
    const route: any[] = []
    let layer = pick(layers)
    let at = P()
    const w = U(0.1, 0.4)
    for (let k = 0; k < Math.floor(U(2, 7)); k++) {
      if (k > 0 && r() < 0.2) {
        const to = pick(layers)
        route.push({ route_type: "via", x: at.x, y: at.y, from_layer: layer, to_layer: to, ...(r() < 0.5 ? { via_diameter: U(0.3, 0.8) } : {}) })
        layer = to
      }
      route.push({ route_type: "wire", x: at.x, y: at.y, width: w, layer })
      at = { x: at.x + U(-4, 4), y: at.y + U(-4, 4) }
    }
    traces.push({ type: "pcb_trace", pcb_trace_id: `t${t}`, connection_name: r() < 0.8 ? pick(nets) : undefined, route })
  }
  const connections = lanes.map((name, i) => ({
    name,
    pointsToConnect: [
      { x: -9, y: i, layer: "top", pcb_port_id: `${name}_s` },
      { x: 9, y: i, layer: "top", pcb_port_id: `${name}_e` },
    ],
  }))
  const srj = {
    layerCount: 4,
    minTraceWidth: 0.15,
    minTraceToPadEdgeClearance: U(0.1, 0.25),
    obstacles,
    connections,
    traces,
    bounds: { minX: -10, maxX: 10, minY: -8, maxY: 8 },
    buses: [{ busId: "BUS", name: "BUS", connectionNames: lanes, traceWidth: 0.2 }],
  } as unknown as SimpleRouteJsonInput
  const rb = resolveBundle(srj, { bus: "BUS", path: [{ x: -8, y: 0 }, { x: 8, y: 0 }] }, 0)
  const seg = (connection: string, bundle: string): CopperSeg => {
    const role = pick(["lane", "lane", "stub", "extra", "via"] as const)
    const a = P()
    const b = role === "via" ? a : r() < 0.5 ? { x: a.x + U(-5, 5), y: a.y + U(-5, 5) } : { x: a.x + U(-5, 5), y: a.y }
    return { a, b, width: role === "via" ? U(0.3, 0.6) : U(0.15, 0.3), layer: pick(layers), connection, bundle, role, s0: r() < 0.9 ? U(0, 40) : undefined }
  }
  const routed = Array.from({ length: Math.floor(U(0, 15)) }, () => seg(pick(["N1", "N2", "X"]), "earlier"))
  const copper = Array.from({ length: Math.floor(U(1, 30)) }, () => seg(pick(lanes), "BUS"))
  const pad = (id: string) => ({ point: { x: 0, y: 0, layer: "top", pcb_port_id: id } })
  const lanePlans = lanes.map((n) => ({ startPads: [pad(`${n}_s`), pad("p1")], endPads: [pad(`${n}_e`), pad("p2"), pad("p3")] }))
  return { ctx: { srj, routed }, rb, copper, lanePlans, freeEnds: r() < 0.3 }
}

const summary = (es: GuidedLanesError[]) => es.map((e) => ({ code: e.code, message: e.message, at: e.at, refusal: e.refusal }))

describe("spatial index", () => {
  test("indexed clearance check finds exactly the violations the all-pairs check finds, in the same order (fuzz)", () => {
    let total = 0
    for (let seed = 1; seed <= 600; seed++) {
      const { ctx, rb, copper, lanePlans, freeEnds } = randomCase(seed)
      const want = summary(allPairsViolations(ctx, rb, copper, lanePlans, freeEnds))
      const got = summary(clearanceViolations(ctx, rb, copper, lanePlans as never, freeEnds))
      if (JSON.stringify(got) !== JSON.stringify(want)) expect({ seed, got }).toEqual({ seed, got: want })
      total += want.length
    }
    // The cases collide often enough to exercise every branch.
    expect(total).toBeGreaterThan(2000)
  })

  test("pcbSpacingToOtherSignals (centre to centre) is found past the clearance margin", () => {
    for (let seed = 1; seed <= 150; seed++) {
      const { ctx, rb, copper, lanePlans, freeEnds } = randomCase(seed)
      const spaced = { ...rb, spacingToOther: (w: number) => 2 + w }
      const want = summary(allPairsViolations(ctx, spaced, copper, lanePlans, freeEnds))
      const got = summary(clearanceViolations(ctx, spaced, copper, lanePlans as never, freeEnds))
      if (JSON.stringify(got) !== JSON.stringify(want)) expect({ seed, got }).toEqual({ seed, got: want })
    }
  })

  test("a box query returns every item on the layer (or on every layer) whose box meets it, ascending", () => {
    const r = rng(7)
    const items = Array.from({ length: 400 }, (_, i) => ({ i, a: { x: r() * 50, y: r() * 50 }, b: { x: r() * 50, y: r() * 50 }, layers: r() < 0.1 ? ALL_LAYERS : [r() < 0.5 ? "top" : "bottom"] }))
    const idx = new LayerIndex(items, (t) => t.layers as never, (t) => segBox(t.a, t.b))
    for (let q = 0; q < 200; q++) {
      const a = { x: r() * 50, y: r() * 50 }
      const b = { x: a.x + r() * 8, y: a.y + r() * 8 }
      const m = r()
      const box = segBox(a, b, m)
      const want = items
        .filter((t) => t.layers === ALL_LAYERS || (t.layers as string[]).includes("top"))
        .filter((t) => { const s = segBox(t.a, t.b); return s.minX <= box.maxX && s.maxX >= box.minX && s.minY <= box.maxY && s.maxY >= box.minY })
        .map((t) => t.i)
      expect(idx.querySegment("top", a, b, m)).toEqual(want)
    }
  })

  test("a strip query finds every item whose shape crosses the strip across a segment, however far to the side", () => {
    const r = rng(11)
    const shapes = Array.from({ length: 300 }, () => ({ center: { x: r() * 60 - 30, y: r() * 60 - 30 }, width: r() * 3, height: r() * 3, rotation: r() * 360, circle: r() < 0.3 }))
    const idx = new LayerIndex(shapes, () => ["top"], (s) => shapeBox(s))
    for (let q = 0; q < 200; q++) {
      const a = { x: r() * 40 - 20, y: r() * 40 - 20 }
      const b = r() < 0.5 ? { x: r() * 40 - 20, y: a.y } : { x: r() * 40 - 20, y: r() * 40 - 20 }
      const got = new Set(idx.queryStrip("top", a, b))
      shapes.forEach((s, i) => {
        // Sample the shape's outline and inside; any sample in the strip means the shape crosses it.
        const L = dist(a, b)
        const u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L }
        for (let k = 0; k < 64; k++) {
          const t = (k / 64) * 2 * Math.PI
          for (const f of [0, 0.5, 1]) {
            const loc = s.circle ? { x: (Math.cos(t) * f * Math.min(s.width, s.height)) / 2, y: (Math.sin(t) * f * Math.min(s.width, s.height)) / 2 } : { x: (Math.sign(Math.cos(t)) * f * s.width) / 2, y: (Math.sign(Math.sin(t)) * f * s.height) / 2 }
            const c = Math.cos((s.rotation * Math.PI) / 180)
            const sn = Math.sin((s.rotation * Math.PI) / 180)
            const p = { x: s.center.x + loc.x * c - loc.y * sn, y: s.center.y + loc.x * sn + loc.y * c }
            const along = (p.x - a.x) * u.x + (p.y - a.y) * u.y
            if (along >= 0 && along <= L && !got.has(i)) expect({ q, i, inStrip: true }).toEqual({ q, i, inStrip: false })
          }
        }
      })
    }
  })

  test("clipping a box to a strip keeps only the part across the segment", () => {
    const box = [{ x: -10, y: -10 }, { x: 10, y: -10 }, { x: 10, y: 10 }, { x: -10, y: 10 }]
    const part = clipToStrip(box, { x: 0, y: 0 }, { x: 5, y: 0 })
    expect(Math.min(...part.map((p) => p.x))).toBeCloseTo(0, 9)
    expect(Math.max(...part.map((p) => p.x))).toBeCloseTo(5, 9)
    expect(Math.min(...part.map((p) => p.y))).toBeCloseTo(-10, 9)
    expect(Math.max(...part.map((p) => p.y))).toBeCloseTo(10, 9)
  })

  test("shape boxes hold rotated rectangles and circles", () => {
    expect(shapeBox({ center: { x: 0, y: 0 }, width: 2, height: 2, rotation: 45 }).maxX).toBeCloseTo(Math.SQRT2, 6)
    expect(shapeBox({ center: { x: 1, y: 1 }, width: 2, height: 4, circle: true }).maxY).toBeCloseTo(2, 6)
  })
})

import type { BundleConfig, SimpleRouteJsonInput, SrjObstacle, SrjTrace } from "./types"
import type { UnguidedRouter } from "./handoff"
import type { Pt } from "./geometry"

/**
 * The fanout step (`fanout` on a bus): before the lanes are routed, each end that sits on a square chip (a QFP or
 * QFN with the bus's pins on two or more of its sides) is escaped to one edge of a box round the chip by
 * tscircuit's default autorouter, confined to that box. The lanes then start from the box's exits, as from a
 * tscircuit `<fanout>` region (`entry: "fanout"`): the box becomes a fanout keepout and the escape copper fixed
 * copper of the bus's own nets.
 *
 * Why not tscircuit's `<fanout>`: its solver sends every pin to one edge on one layer and does not wrap pins
 * round a chip's corner, so it fans out few of these ends. The general autorouter does, given a small box.
 *
 * The exits sit on the box edge facing the far end (or another edge when that fails), one bundle pitch apart, in
 * the order the pins come round the chip from the side away from that edge, so the escapes never need to cross.
 */

export type FanoutDirection = "left" | "right" | "up" | "down"

/** One way to fan an end out: the box edge the exits sit on, the box margin round the chip (mm) and the exits' layer. */
export interface FanoutChoice {
  direction: FanoutDirection
  margin: number
  layer: string
  /** Escape on `layer` alone (no vias), or let the autorouter use both outer layers. */
  singleLayer: boolean
}

/** A square chip under one end of a bus: its pads (indices into srj.obstacles) and their bounds. */
export interface ChipEnd {
  /** 0: the connections' first points, 1: their second. */
  k: 0 | 1
  pads: number[]
  box: { minX: number; maxX: number; minY: number; maxY: number }
  /** How many of the bus's pins sit on each side of the chip. */
  pinSides: Partial<Record<"left" | "right" | "top" | "bottom", number>>
}

/** A fanned-out end: the escape copper and where each connection now starts. */
export interface FannedEnd {
  end: ChipEnd
  choice: FanoutChoice
  /** The box round the chip, as a fanout keepout. */
  keepout: SrjObstacle
  traces: SrjTrace[]
  exits: Map<string, { x: number; y: number; layer: string }>
}

const VEC: Record<FanoutDirection, Pt> = { left: { x: -1, y: 0 }, right: { x: 1, y: 0 }, up: { x: 0, y: 1 }, down: { x: 0, y: -1 } }

/** A rect obstacle's extent, its rotation (multiples of 90°) applied. */
function extent(o: SrjObstacle) {
  const quarter = Math.round(((((o.ccwRotationDegrees ?? 0) % 180) + 180) % 180) / 90) === 1
  const w = quarter ? o.height : o.width
  const h = quarter ? o.width : o.height
  return { minX: o.center.x - w / 2, maxX: o.center.x + w / 2, minY: o.center.y - h / 2, maxY: o.center.y + h / 2, a: Math.min(w, h), b: Math.max(w, h) }
}

type Box = { minX: number; maxX: number; minY: number; maxY: number }
const gap = (p: Box, q: Box) => Math.max(0, p.minX - q.maxX, q.minX - p.maxX, p.minY - q.maxY, q.minY - p.maxY)
const inside = (p: Pt, b: Box, e = 1e-3) => p.x >= b.minX - e && p.x <= b.maxX + e && p.y >= b.minY - e && p.y <= b.maxY + e

/** Pads closer than this (mm, edge to edge) belong to the same chip when they have the same size. */
const CHIP_PAD_GAP = 0.9

/**
 * The square chip under end k of these connections, or undefined when the end isn't on one. Grows a cluster of
 * same-sized pads from the end's pads; the chip is square when its pads sit on all four sides of their bounds.
 */
export function chipAt(srj: SimpleRouteJsonInput, names: string[], k: 0 | 1): ChipEnd | undefined {
  const conns = srj.connections.filter((c) => names.includes(c.name))
  const pts = conns.map((c) => c.pointsToConnect[k]!)
  const obs = srj.obstacles.map((o, i) => ({ i, e: extent(o), o }))
  const pad = (q: (typeof obs)[number]) => q.o.type === "rect" && !q.o.isCopperPour && !q.o.isFanoutSourceKeepout && q.e.b < 3
  const seeds = obs.filter((q) => pad(q) && pts.some((p) => inside(p, q.e)))
  if (!seeds.length) return undefined
  const same = (a: (typeof obs)[number], b: (typeof obs)[number]) => Math.abs(a.e.a - b.e.a) <= 0.3 * a.e.a + 0.02 && Math.abs(a.e.b - b.e.b) <= 0.3 * a.e.b + 0.02
  const inChip = new Set(seeds.map((q) => q.i))
  const queue = [...seeds]
  while (queue.length && inChip.size < 400) {
    const a = queue.pop()!
    for (const q of obs) if (!inChip.has(q.i) && pad(q) && same(a, q) && gap(a.e, q.e) < CHIP_PAD_GAP) (inChip.add(q.i), queue.push(q))
  }
  const members = [...inChip].map((i) => obs[i]!)
  const box = {
    minX: Math.min(...members.map((q) => q.e.minX)),
    maxX: Math.max(...members.map((q) => q.e.maxX)),
    minY: Math.min(...members.map((q) => q.e.minY)),
    maxY: Math.max(...members.map((q) => q.e.maxY)),
  }
  const side = (p: Pt) => {
    const d = { left: p.x - box.minX, right: box.maxX - p.x, bottom: p.y - box.minY, top: box.maxY - p.y }
    return (Object.keys(d) as (keyof typeof d)[]).sort((a, b) => d[a] - d[b])[0]!
  }
  const padSides = new Map<string, number>()
  for (const q of members) padSides.set(side(q.o.center), (padSides.get(side(q.o.center)) ?? 0) + 1)
  if (members.length < 8 || [...padSides.values()].filter((n) => n >= 2).length < 4) return undefined
  const pinSides: ChipEnd["pinSides"] = {}
  for (const p of pts) pinSides[side(p)] = (pinSides[side(p)] ?? 0) + 1
  // A thermal pad (or any copper) wholly inside the pad ring is part of the chip too.
  const inner = obs.filter((q) => !inChip.has(q.i) && q.o.type === "rect" && q.e.minX > box.minX && q.e.maxX < box.maxX && q.e.minY > box.minY && q.e.maxY < box.maxY)
  return { k, pads: [...inChip, ...inner.map((q) => q.i)], box, pinSides }
}

/** The ends `fanout` asks for: "auto" takes square-chip ends whose pins sit on 2+ sides; "start"/"end"/"both" any square-chip end named. */
export function fanoutEnds(srj: SimpleRouteJsonInput, names: string[], mode: NonNullable<BundleConfig["fanout"]>): ChipEnd[] {
  if (mode === false) return []
  const want: (0 | 1)[] = mode === "start" ? [0] : mode === "end" ? [1] : [0, 1]
  return want.flatMap((k) => {
    const chip = chipAt(srj, names, k)
    if (!chip) return []
    if (mode === "auto" && Object.keys(chip.pinSides).length < 2) return []
    return [chip]
  })
}

/** The fanout choices to try for an end, best first: towards the far end, then across, then the other edges; a small box first; the bus layer first. */
export function fanoutChoices(srj: SimpleRouteJsonInput, names: string[], end: ChipEnd, busLayer: string, margins = [1.5, 3]): FanoutChoice[] {
  const conns = srj.connections.filter((c) => names.includes(c.name))
  const far = centroid(conns.map((c) => c.pointsToConnect[1 - end.k]!))
  const c = { x: (end.box.minX + end.box.maxX) / 2, y: (end.box.minY + end.box.maxY) / 2 }
  const dx = far.x - c.x
  const dy = far.y - c.y
  const h: FanoutDirection = dx > 0 ? "right" : "left"
  const v: FanoutDirection = dy > 0 ? "up" : "down"
  const first = Math.abs(dx) >= Math.abs(dy) ? [h, v] : [v, h]
  const dirs = [...first, ...(["left", "right", "up", "down"] as const).filter((d) => !first.includes(d))]
  const layers = [busLayer, busLayer === "top" ? "bottom" : "top"]
  // Per edge and box: the bus layer alone (no vias), then both layers ending on the bus layer, then on the other.
  const modes = srj.layerCount >= 2 ? [{ layer: busLayer, singleLayer: true }, ...layers.map((layer) => ({ layer, singleLayer: false }))] : [{ layer: busLayer, singleLayer: true }]
  return dirs.flatMap((direction) => margins.flatMap((margin) => modes.map((m) => ({ direction, margin, ...m }))))
}

const centroid = (ps: Pt[]) => ({ x: ps.reduce((s, p) => s + p.x, 0) / ps.length, y: ps.reduce((s, p) => s + p.y, 0) / ps.length })

/**
 * Fan end `end` out with `router` (tscircuit's default autorouter) inside a box `choice.margin` round the chip.
 * Exits: on the box edge facing `choice.direction`, `pitch` apart, ordered round the chip. Throws when the
 * router leaves a pin unrouted.
 */
export function fanOut(srj: SimpleRouteJsonInput, names: string[], end: ChipEnd, choice: FanoutChoice, pitch: number, router: UnguidedRouter): FannedEnd {
  const { box: bb } = end
  const m = choice.margin
  const box = { minX: bb.minX - m, maxX: bb.maxX + m, minY: bb.minY - m, maxY: bb.maxY + m }
  const c = { x: (bb.minX + bb.maxX) / 2, y: (bb.minY + bb.maxY) / 2 }
  const fwd = VEC[choice.direction]
  const right = { x: fwd.y, y: -fwd.x }
  const conns = srj.connections.filter((x) => names.includes(x.name))
  // Round the chip from the point facing away from the exit edge: angle 0 straight ahead, ± towards either side.
  const angle = (p: Pt) => Math.atan2((p.x - c.x) * right.x + (p.y - c.y) * right.y, (p.x - c.x) * fwd.x + (p.y - c.y) * fwd.y)
  const order = conns.map((_, i) => i).sort((a, b) => angle(conns[a]!.pointsToConnect[end.k]!) - angle(conns[b]!.pointsToConnect[end.k]!))
  // A hair inside the box, so the autorouter's bounds hold the exits.
  const inset = 0.02
  const mid =
    choice.direction === "left" ? { x: box.minX + inset, y: c.y } : choice.direction === "right" ? { x: box.maxX - inset, y: c.y } : choice.direction === "up" ? { x: c.x, y: box.maxY - inset } : { x: c.x, y: box.minY + inset }
  const exits = new Map<string, { x: number; y: number; layer: string }>()
  order.forEach((ci, j) => {
    const off = (j - (order.length - 1) / 2) * pitch
    exits.set(conns[ci]!.name, { x: mid.x + right.x * off, y: mid.y + right.y * off, layer: choice.layer })
  })
  const span = (order.length - 1) * pitch
  const edgeLen = choice.direction === "left" || choice.direction === "right" ? box.maxY - box.minY : box.maxX - box.minX
  if (span > edgeLen - 2 * pitch) throw new Error(`the ${order.length} exits need ${span.toFixed(2)} mm, the box edge is ${edgeLen.toFixed(2)} mm`)
  const overlaps = (o: SrjObstacle) => {
    const e = extent(o)
    return e.maxX > box.minX && e.minX < box.maxX && e.maxY > box.minY && e.minY < box.maxY
  }
  const input: SimpleRouteJsonInput = {
    ...srj,
    bounds: box,
    outline: undefined,
    obstacles: srj.obstacles.filter(overlaps),
    connections: conns.map((x) => {
      const e = exits.get(x.name)!
      return { ...x, pointsToConnect: [x.pointsToConnect[end.k]!, { x: e.x, y: e.y, layer: e.layer, pointId: `fanout-exit:${x.name}` }] }
    }),
    buses: undefined,
    differentialPairs: undefined,
    traces: (srj.traces ?? []).filter((t) => t.route.some((p: any) => typeof p.x === "number" && inside(p, box, 0.5))),
  } as SimpleRouteJsonInput
  const traces = choice.singleLayer ? onOneLayer(input, choice.layer, router) : router(input)
  const routed = new Set(traces.map((t) => t.connection_name))
  const missing = names.filter((n) => !routed.has(n) && ![...routed].some((r) => r?.startsWith(`${n}_`)))
  if (missing.length) throw new Error(`the autorouter left ${missing.length} pin(s) in the box unrouted`)
  const tooClose = padClash(input, traces, srj.minTraceToPadEdgeClearance ?? 0.1)
  if (tooClose) throw new Error(`the escape runs ${tooClose}`)
  const keepout: SrjObstacle = {
    obstacleId: `fanout-source-keepout:${names[0]}:${end.k}`,
    type: "rect",
    layers: srj.layerCount >= 2 ? ["top", "bottom"] : ["top"],
    center: { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 },
    width: box.maxX - box.minX,
    height: box.maxY - box.minY,
    connectedTo: [],
    isFanoutSourceKeepout: true,
  }
  const own = (n: string | undefined) => names.find((x) => n === x || n?.startsWith(`${x}_`))
  return {
    end,
    choice,
    keepout,
    traces: traces.map((t, i) => ({ ...t, pcb_trace_id: `fanout:${own(t.connection_name)}:${end.k}:${i}`, connection_name: own(t.connection_name) ?? t.connection_name })),
    exits,
  }
}

/** The routing data the lanes see once these ends are fanned out: starts moved to the exits, the box a keepout, the escapes fixed copper. */
export function withFannedEnds(srj: SimpleRouteJsonInput, fanned: FannedEnd[]): SimpleRouteJsonInput {
  if (!fanned.length) return srj
  const moved = new Map<string, Map<number, { x: number; y: number; layer: string }>>()
  for (const f of fanned) for (const [n, e] of f.exits) (moved.get(n) ?? moved.set(n, new Map()).get(n)!).set(f.end.k, e)
  return {
    ...srj,
    connections: srj.connections.map((c) => {
      const m = moved.get(c.name)
      if (!m) return c
      return { ...c, pointsToConnect: c.pointsToConnect.map((p, k) => (m.has(k) ? { ...m.get(k)!, pointId: `fanout-exit:${c.name}:${k}` } : p)) }
    }),
    obstacles: [...srj.obstacles, ...fanned.map((f) => f.keepout)],
    traces: [...(srj.traces ?? []), ...fanned.flatMap((f) => f.traces)],
  }
}

/** Where an exit's lane leaves: the outward normal of the fanout keepout edge these points sit on (within `tol` mm outside it). */
export function keepoutHeading(srj: SimpleRouteJsonInput, pts: Pt[], tol = 1): Pt | undefined {
  for (const o of srj.obstacles) {
    if (!o.isFanoutSourceKeepout) continue
    const b = { minX: o.center.x - o.width / 2, maxX: o.center.x + o.width / 2, minY: o.center.y - o.height / 2, maxY: o.center.y + o.height / 2 }
    const heads: Pt[] = []
    for (const p of pts) {
      const d = [
        { n: { x: -1, y: 0 }, out: b.minX - p.x, along: p.y >= b.minY - tol && p.y <= b.maxY + tol },
        { n: { x: 1, y: 0 }, out: p.x - b.maxX, along: p.y >= b.minY - tol && p.y <= b.maxY + tol },
        { n: { x: 0, y: -1 }, out: b.minY - p.y, along: p.x >= b.minX - tol && p.x <= b.maxX + tol },
        { n: { x: 0, y: 1 }, out: p.y - b.maxY, along: p.x >= b.minX - tol && p.x <= b.maxX + tol },
      ].filter((s) => s.along && s.out >= -1e-3 && s.out <= tol)
      if (d.length !== 1) break
      heads.push(d[0]!.n)
    }
    if (heads.length === pts.length && heads.every((h) => h.x === heads[0]!.x && h.y === heads[0]!.y)) return heads[0]
  }
  return undefined
}

/**
 * Route `input` on `layer` alone: the autorouter gets a one-layer board (that layer named "top", as it expects),
 * only the copper on that layer, and its traces come back on `layer`.
 */
function onOneLayer(input: SimpleRouteJsonInput, layer: string, router: UnguidedRouter): SrjTrace[] {
  const to = (l: string) => (l === layer ? "top" : l === "top" ? layer : l)
  const one: SimpleRouteJsonInput = {
    ...input,
    layerCount: 1,
    obstacles: input.obstacles.filter((o) => o.layers.includes(layer)).map((o) => ({ ...o, layers: ["top"] })),
    connections: input.connections.map((c) => ({ ...c, pointsToConnect: c.pointsToConnect.map((p) => ({ ...p, layer: "top" })) })),
    traces: (input.traces ?? []).filter((t) => t.route.every((p: any) => p.route_type !== "via" && (p.layer === undefined || p.layer === layer))).map((t) => ({ ...t, route: t.route.map((p: any) => (p.layer ? { ...p, layer: "top" } : p)) })),
  }
  const traces = router(one)
  if (traces.some((t) => t.route.some((p: any) => p.route_type === "via"))) throw new Error("the one-layer escape used a via")
  return traces.map((t) => ({ ...t, route: t.route.map((p: any) => (p.layer ? { ...p, layer: to(p.layer) } : p)) }))
}

/** Distance from point p to segment ab. */
function segPt(p: Pt, a: Pt, b: Pt) {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const l2 = dx * dx + dy * dy
  const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy)
}

/** Edge distance from segment ab to an axis-aligned box (0 when they touch). */
function segBox(a: Pt, b: Pt, r: Box) {
  if (inside(a, r, 0) || inside(b, r, 0)) return 0
  const cs = [
    { x: r.minX, y: r.minY },
    { x: r.maxX, y: r.minY },
    { x: r.maxX, y: r.maxY },
    { x: r.minX, y: r.maxY },
  ]
  const cross = (p: Pt, q: Pt, u: Pt, v: Pt) => {
    const d = (q.x - p.x) * (v.y - u.y) - (q.y - p.y) * (v.x - u.x)
    if (!d) return false
    const t = ((u.x - p.x) * (v.y - u.y) - (u.y - p.y) * (v.x - u.x)) / d
    const s = ((u.x - p.x) * (q.y - p.y) - (u.y - p.y) * (q.x - p.x)) / d
    return t >= 0 && t <= 1 && s >= 0 && s <= 1
  }
  let d = Infinity
  for (let i = 0; i < 4; i++) {
    const u = cs[i]!
    const v = cs[(i + 1) % 4]!
    if (cross(a, b, u, v)) return 0
    d = Math.min(d, segPt(u, a, b), segPt(a, u, v), segPt(b, u, v))
  }
  return d
}

/**
 * Whether the autorouter's escape passes a pad of another net closer than `clearance` (edge to edge): the
 * autorouter sometimes threads a trace between a chip's pads. Returns a description of the first clash.
 */
function padClash(input: SimpleRouteJsonInput, traces: SrjTrace[], clearance: number): string | undefined {
  for (const t of traces) {
    const conn = input.connections.find((c) => t.connection_name === c.name || t.connection_name?.startsWith(`${c.name}_`))
    const own = (o: SrjObstacle) => !!conn && (o.connectedTo.includes(conn.name) || conn.pointsToConnect.some((p) => inside(p, extent(o), 1e-3)))
    const pts = t.route as any[]
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]
      const b = pts[i]
      if (a.route_type !== "wire" || b.route_type !== "wire" || a.layer !== b.layer) continue
      const half = (b.width ?? a.width ?? input.minTraceWidth) / 2
      for (const o of input.obstacles) {
        if (!o.layers.includes(b.layer) || o.isFanoutSourceKeepout || own(o)) continue
        const d = segBox(a, b, extent(o)) - half
        if (d < clearance - 1e-3) return `${d.toFixed(3)} mm from ${o.obstacleId ?? "a pad"} (needs ${clearance} mm)`
      }
    }
  }
  return undefined
}

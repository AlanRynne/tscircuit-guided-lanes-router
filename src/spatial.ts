import Flatbush from "flatbush"
import { type Pt, type RectShape, rotate } from "./geometry"
import type { SimpleRouteJsonInput, SrjObstacle, SrjWire } from "./types"

/**
 * Spatial index for the clearance checks: a flatbush (packed Hilbert R-tree) per copper layer over boxes,
 * queried by a segment plus a margin. A query returns every item whose box is within the margin of the
 * segment's box, so it finds a superset of what a distance test keeps (box distance never exceeds true
 * distance); callers run their exact test on the result. Results come back as item indices in ascending
 * order, so a check that walks them visits items in the order an all-pairs loop would.
 */

export interface Box {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

/** Items on every layer (holes through the board) use this layer list. */
export const ALL_LAYERS = "*"

export const segBox = (a: Pt, b: Pt, margin = 0): Box => ({
  minX: Math.min(a.x, b.x) - margin,
  minY: Math.min(a.y, b.y) - margin,
  maxX: Math.max(a.x, b.x) + margin,
  maxY: Math.max(a.y, b.y) + margin,
})

/** Bounding box of a (possibly rotated) rectangle or circle. */
export const shapeBox = (s: RectShape, margin = 0): Box => {
  let hx: number
  let hy: number
  if (s.circle) hx = hy = Math.min(s.width, s.height) / 2
  else {
    const c = rotate({ x: s.width / 2, y: s.height / 2 }, s.rotation ?? 0)
    const d = rotate({ x: s.width / 2, y: -s.height / 2 }, s.rotation ?? 0)
    hx = Math.max(Math.abs(c.x), Math.abs(d.x))
    hy = Math.max(Math.abs(c.y), Math.abs(d.y))
  }
  // A rotated box's corners carry rounding; widen by a hair so the box always holds the shape.
  const e = margin + 1e-9
  return { minX: s.center.x - hx - e, minY: s.center.y - hy - e, maxX: s.center.x + hx + e, maxY: s.center.y + hy + e }
}

export const boxOfPoints = (pts: Pt[]): Box => ({
  minX: Math.min(...pts.map((p) => p.x)),
  minY: Math.min(...pts.map((p) => p.y)),
  maxX: Math.max(...pts.map((p) => p.x)),
  maxY: Math.max(...pts.map((p) => p.y)),
})

/** Clip a convex polygon to the strip −margin ≤ (q − a)·u ≤ |ab| + margin, u along a→b. */
export function clipToStrip(poly: Pt[], a: Pt, b: Pt, margin = 0): Pt[] {
  const L = Math.hypot(b.x - a.x, b.y - a.y)
  if (L < 1e-12) return poly
  const u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L }
  const half = (pts: Pt[], f: (q: Pt) => number) => {
    const out: Pt[] = []
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i]!
      const q = pts[(i + 1) % pts.length]!
      const fp = f(p)
      const fq = f(q)
      if (fp >= 0) out.push(p)
      if ((fp >= 0) !== (fq >= 0)) out.push({ x: p.x + ((q.x - p.x) * fp) / (fp - fq), y: p.y + ((q.y - p.y) * fp) / (fp - fq) })
    }
    return out
  }
  const s = (q: Pt) => (q.x - a.x) * u.x + (q.y - a.y) * u.y
  return half(half(poly, (q) => s(q) + margin), (q) => L + margin - s(q))
}

/** A flatbush per layer over items; items on ALL_LAYERS are in every layer's results. */
export class LayerIndex<T> {
  readonly items: T[]
  private readonly trees = new Map<string, { tree: Flatbush; ids: number[] }>()

  constructor(items: T[], layersOf: (item: T) => string[] | typeof ALL_LAYERS, boxOf: (item: T) => Box) {
    this.items = items
    const byLayer = new Map<string, number[]>()
    const boxes = items.map(boxOf)
    items.forEach((item, i) => {
      const ls = layersOf(item)
      for (const l of ls === ALL_LAYERS ? [ALL_LAYERS] : new Set(ls)) {
        let ids = byLayer.get(l)
        if (!ids) byLayer.set(l, (ids = []))
        ids.push(i)
      }
    })
    for (const [layer, ids] of byLayer) {
      const tree = new Flatbush(ids.length)
      for (const i of ids) tree.add(boxes[i]!.minX, boxes[i]!.minY, boxes[i]!.maxX, boxes[i]!.maxY)
      tree.finish()
      this.trees.set(layer, { tree, ids })
    }
  }

  /** Indices of the items on `layer` (and on every layer) whose box meets `box`, ascending. */
  query(layer: string, box: Box): number[] {
    const out: number[] = []
    for (const l of layer === ALL_LAYERS ? [...this.trees.keys()] : [layer, ALL_LAYERS]) {
      const t = this.trees.get(l)
      if (!t) continue
      for (const k of t.tree.search(box.minX, box.minY, box.maxX, box.maxY)) out.push(t.ids[k]!)
    }
    out.sort((a, b) => a - b)
    // An item can sit on several layers' trees only when `layer` is ALL_LAYERS.
    return layer === ALL_LAYERS ? out.filter((v, k) => k === 0 || out[k - 1] !== v) : out
  }

  /**
   * Items on `layer` whose box meets the strip across the segment a–b (every point whose projection on
   * a→b falls within it, however far to the side), widened along it by `margin`.
   */
  queryStrip(layer: string, a: Pt, b: Pt, margin = 0): number[] {
    const out: number[] = []
    for (const l of [layer, ALL_LAYERS]) {
      const t = this.trees.get(l)
      if (!t) continue
      const world = [
        { x: t.tree.minX, y: t.tree.minY },
        { x: t.tree.maxX, y: t.tree.minY },
        { x: t.tree.maxX, y: t.tree.maxY },
        { x: t.tree.minX, y: t.tree.maxY },
      ]
      const part = clipToStrip(world, a, b, margin + 1e-9)
      if (!part.length) continue
      const box = boxOfPoints(part)
      for (const k of t.tree.search(box.minX, box.minY, box.maxX, box.maxY)) out.push(t.ids[k]!)
    }
    return out.sort((x, y) => x - y)
  }

  /** Items on `layer` within `margin` (box distance) of the segment a–b. */
  querySegment(layer: string, a: Pt, b: Pt, margin: number): number[] {
    return this.query(layer, segBox(a, b, margin))
  }
}

/* ------------------------------------------------------------------ */
/* Shared indexes over the routing data, built once per obstacle list  */
/* ------------------------------------------------------------------ */

export const obstacleShapeOf = (o: SrjObstacle): RectShape => ({
  center: o.center,
  width: o.width,
  height: o.height,
  rotation: o.ccwRotationDegrees ?? 0,
  circle: o.shape === "circle",
})

const obstacleIndexes = new WeakMap<SrjObstacle[], LayerIndex<SrjObstacle>>()

/**
 * Pads, holes and fixed copper by layer (copper pours left out: they're filled after routing and keep
 * their own clearance). Non-plated holes are on every layer. Indices are positions in `srj.obstacles`.
 */
export function obstacleIndex(srj: SimpleRouteJsonInput): LayerIndex<SrjObstacle> {
  let idx = obstacleIndexes.get(srj.obstacles)
  if (!idx) {
    idx = new LayerIndex(
      srj.obstacles,
      (o) => (o.isCopperPour ? [] : o.isNonPlatedHole ? ALL_LAYERS : o.layers),
      (o) => shapeBox(obstacleShapeOf(o)),
    )
    obstacleIndexes.set(srj.obstacles, idx)
  }
  return idx
}

/** A piece of an earlier phase's copper: a wire segment, or a via on one layer (a = b). */
export interface TraceSeg {
  a: Pt
  b: Pt
  width: number
  layer: string
  connection: string
  kind: "wire" | "via"
  /** Index of its trace in `srj.traces`, and of the wire's first point or the via in that trace's route. */
  trace: number
  at: number
}

const traceIndexes = new WeakMap<object, Map<number, LayerIndex<TraceSeg>>>()
const NO_TRACES: SimpleRouteJsonInput["traces"] = []

/**
 * Earlier phases' traces: every wire segment (both ends on one layer), then every via on each of its two
 * layers, in the routing data's order. `viaDiameter` is for vias that don't say theirs.
 */
export function traceIndex(srj: SimpleRouteJsonInput, viaDiameter: number): LayerIndex<TraceSeg> {
  const traces = srj.traces ?? NO_TRACES!
  let byD = traceIndexes.get(traces)
  if (!byD) traceIndexes.set(traces, (byD = new Map()))
  let idx = byD.get(viaDiameter)
  if (!idx) {
    const segs: TraceSeg[] = []
    traces.forEach((t, trace) => {
      const connection = t.connection_name ?? t.pcb_trace_id
      const wires = t.route.filter((r): r is SrjWire => r.route_type === "wire")
      for (let i = 0; i < wires.length - 1; i++) {
        const a = wires[i]!
        const z = wires[i + 1]!
        if (a.layer !== z.layer) continue
        segs.push({ a, b: z, width: a.width, layer: a.layer, connection, kind: "wire", trace, at: i })
      }
    })
    traces.forEach((t, trace) => {
      const connection = t.connection_name ?? t.pcb_trace_id
      t.route.forEach((r, at) => {
        if (r.route_type === "via")
          for (const layer of [String(r.from_layer), String(r.to_layer)])
            segs.push({ a: r as unknown as Pt, b: r as unknown as Pt, width: Number(r.via_diameter ?? viaDiameter), layer, connection, kind: "via", trace, at })
      })
    })
    idx = new LayerIndex(segs, (s) => [s.layer], (s) => segBox(s.a, s.b, s.width / 2))
    byD.set(viaDiameter, idx)
  }
  return idx
}

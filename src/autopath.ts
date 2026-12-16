import { type Pt, type RectShape, EPS, add, dist, dot, mul, norm, perpLeft, segShapeDist, sub } from "./geometry"
import { type Pad, type ResolvedBundle, centroid, defaultCornerLength, fail, minSegmentLength, netMatcher, obstacleShape, padsOf } from "./bundle"
import { padExitDirection } from "./router"
import { pointInPolygon } from "./rules"
import { traceIndex } from "./spatial"
import type { GuidedPt, SimpleRouteJsonInput } from "./types"

/**
 * `path: "auto"` on a direct-entry bundle: plan the guide instead of drawing a straight line between the
 * two pad groups.
 *
 * - Each end starts in front of its pad group, heading straight out of the pads (the way stage 1's stubs
 *   leave them), far enough out for the stubs to reach their lanes.
 * - Between the ends, an A* search on a square lattice anchored at the start finds the cheapest octilinear
 *   corridor whose every point keeps the bundle's half width plus clearance from other nets' pads, holes and
 *   copper and from the board edge. Turns are 45° only (a right angle is two of them with a straight between,
 *   so no corner is ever cut), and a straight between two turns is at least the bundle's corner length, the
 *   room the outermost lane needs to turn without a short segment. Points near an obstacle cost a little
 *   more, so the corridor keeps to the middle of a gap.
 * - The cell path becomes a polyline: one vertex per turn, the last straight moved sideways onto the end pad
 *   group's centre line (the turn before it slides to absorb the offset).
 *
 * One layer: the bundle's. The result is an ordinary guide: stage 1 routes it and checks everything.
 */

export interface AutoPathResult {
  path: GuidedPt[]
  /** Lattice spacing (mm) and states expanded, for the report. */
  step: number
  expanded: number
  /** How far each end starts in front of its pads (mm). */
  standoff: [number, number]
}

export interface AutoPathOptions {
  /** Extra distance (mm) added to each end's stand-off, start then end. */
  extraStandoff?: [number, number]
  /** Copper routed earlier in the phase (other bundles), kept clear of like earlier phases' traces. */
  copper?: { a: Pt; b: Pt; width: number; layer: string; connection: string; role?: string }[]
}

/** The two pad groups of a direct-entry bundle and the way each is left. */
interface EndGroup {
  pads: Pad[]
  /** Centre of the pads. */
  c: Pt
  /** Unit direction the lanes leave the pads in (octilinear). */
  n: Pt
  /** Distance from c along n to the front of the pads. */
  front: number
  /** Half the group's spread across n. */
  halfSpan: number
}

const DIRS: Pt[] = [
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
  { x: -1, y: 1 },
  { x: -1, y: 0 },
  { x: -1, y: -1 },
  { x: 0, y: -1 },
  { x: 1, y: -1 },
]

/** Snap a direction to the nearest of the eight octilinear ones; returns its index. */
const octant = (d: Pt) => (((Math.round(Math.atan2(d.y, d.x) / (Math.PI / 4)) % 8) + 8) % 8)

/** The obstacle-free corridor a straight guide would take, from pad group to pad group. */
export function planDirectPath(srj: SimpleRouteJsonInput, rb: ResolvedBundle, opts: AutoPathOptions = {}): AutoPathResult {
  const N = rb.connections.length
  const w = rb.width
  const p = rb.pitch
  const lmin = minSegmentLength(w)
  const dMax = ((N - 1) * p) / 2
  const halfBundle = dMax + w / 2
  const c0 = defaultCornerLength(dMax, w)

  const [A, B] = endGroups(srj, rb)
  // Stand-off: room for the widest stub to run square, jog 45° onto its lane and keep a minimum segment.
  const reach = (g: EndGroup) => Math.max(0, g.halfSpan - dMax) + 2 * lmin + c0 / 2
  const extra = opts.extraStandoff ?? [0, 0]
  const sA = reach(A) + extra[0]
  const sB = reach(B) + extra[1]
  const S = add(A.c, mul(A.n, A.front + sA))
  const E = add(B.c, mul(B.n, B.front + sB))

  // Lattice: fine enough to thread gaps, coarse enough that a corner length is a few steps.
  const h = Math.min(0.5, Math.max(0.2, c0 / 3))
  const K = Math.max(1, Math.ceil(c0 / h - 1e-9))

  const box = searchBox(rb, S, E, halfBundle)
  const ix0 = Math.floor((box.minX - S.x) / h)
  const iy0 = Math.floor((box.minY - S.y) / h)
  const nx = Math.ceil((box.maxX - S.x) / h) - ix0 + 1
  const ny = Math.ceil((box.maxY - S.y) / h) - iy0 + 1
  if (nx < 2 || ny < 2 || nx * ny * 8 * (K + 1) > 6e7) fail("CONFIG_INVALID", rb, `path: "auto" can't lay a search grid over the board (${nx}×${ny} cells)`)
  const at = (i: number, j: number): Pt => ({ x: S.x + (i + ix0) * h, y: S.y + (j + iy0) * h })

  // Clearance field: the room each lattice point has (mm beyond what the bundle needs), on the bundle's layer.
  const margin = 1
  const room = clearanceField(srj, rb, { nx, ny, at, h }, halfBundle, margin, [A, B], [S, E], opts.copper ?? [])

  // A* over (cell, heading, steps since the last turn).
  const cells = nx * ny
  const KS = K + 1
  const nState = cells * 8 * KS
  const g = new Float32Array(nState).fill(Infinity)
  const from = new Int32Array(nState).fill(-1)
  const closed = new Uint8Array(nState)
  const sI = -ix0
  const sJ = -iy0
  const start = sJ * nx + sI
  const goalCell = (() => {
    const i = Math.round((E.x - S.x) / h) - ix0
    const j = Math.round((E.y - S.y) / h) - iy0
    return { i, j }
  })()
  if (goalCell.i < 0 || goalCell.j < 0 || goalCell.i >= nx || goalCell.j >= ny) fail("CONFIG_INVALID", rb, 'path: "auto": the end lies outside the board')
  const goal = goalCell.j * nx + goalCell.i
  const dA = octant(A.n)
  const dB = (octant(B.n) + 4) % 8
  const halfK = Math.ceil(K / 2)
  const sid = (c: number, d: number, k: number) => (c * 8 + d) * KS + k
  const heap = new MinHeap()
  const H = (c: number) => {
    const dx = Math.abs((c % nx) - goalCell.i)
    const dy = Math.abs(Math.floor(c / nx) - goalCell.j)
    return h * (Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy))
  }
  const k0 = Math.max(0, K - halfK)
  const s0 = sid(start, dA, k0)
  g[s0] = 0
  heap.push(s0, H(start))
  const turnCost = 0.5 * h + 0.2
  const nearCost = 0.6
  let expanded = 0
  let found = -1
  while (heap.size) {
    const s = heap.pop()
    if (closed[s]) continue
    closed[s] = 1
    expanded++
    const k = s % KS
    const d = Math.floor(s / KS) % 8
    const c = Math.floor(s / KS / 8)
    if (c === goal && d === dB && k >= halfK) {
      found = s
      break
    }
    const ci = c % nx
    const cj = Math.floor(c / nx)
    for (const turn of [0, -1, 1]) {
      if (turn && k < K) continue
      const nd = (d + turn + 8) % 8
      const v = DIRS[nd]!
      const ni = ci + v.x
      const nj = cj + v.y
      if (ni < 0 || nj < 0 || ni >= nx || nj >= ny) continue
      const nc = nj * nx + ni
      const r = room[nc]!
      if (r < 0) continue
      const step = nd % 2 ? h * Math.SQRT2 : h
      const cost = step * (1 + nearCost * Math.max(0, 1 - r / margin)) + (turn ? turnCost : 0)
      const nk = turn ? 1 : Math.min(K, k + 1)
      const ns = sid(nc, nd, nk)
      const ng = g[s]! + cost
      if (ng < g[ns]! - 1e-6) {
        g[ns] = ng
        from[ns] = s
        heap.push(ns, ng + H(nc))
      }
    }
  }
  if (found < 0)
    fail(
      "BUNDLE_DOES_NOT_FIT",
      rb,
      `path: "auto" found no corridor ${(2 * halfBundle).toFixed(2)} mm wide (plus ${rb.clearance} mm clearance each side) from ${fmt(S)} to ${fmt(E)} on ${rb.layer}; draw a path, or route the bus on another layer`,
      "path",
    )

  // Cells back to a polyline: one vertex per heading change.
  const cellsOnPath: { c: number; d: number }[] = []
  for (let s = found; s >= 0; s = from[s]!) cellsOnPath.push({ c: Math.floor(s / KS / 8), d: Math.floor(s / KS) % 8 })
  cellsOnPath.reverse()
  const pts: Pt[] = [S]
  for (let i = 1; i < cellsOnPath.length; i++) {
    const { c, d } = cellsOnPath[i]!
    const next = cellsOnPath[i + 1]
    if (!next || next.d !== d) pts.push(at(c % nx, Math.floor(c / nx)))
  }
  return { path: alignEnd(pts, E, B.n), step: h, expanded, standoff: [sA, sB] }
}

/** Move the last straight sideways onto the end's centre line, sliding the vertex before it along its own segment. */
function alignEnd(pts: Pt[], E: Pt, n: Pt): Pt[] {
  const out = pts.map((q) => ({ ...q }))
  const last = out.length - 1
  if (last < 1) return [...out, E]
  const lat = perpLeft(n)
  const off = dot(sub(E, out[last]!), lat)
  out[last] = E
  if (Math.abs(off) < 1e-9) return out
  if (last === 1) {
    // A single straight from the start: the start can't move, so the offset becomes a jog stage 1's snap absorbs.
    return out
  }
  // The vertex before the last straight moves sideways by `off`, along the segment that reaches it.
  const prev = out[last - 1]!
  const before = out[last - 2]!
  const seg = norm(sub(prev, before))
  const across = dot(seg, lat)
  if (Math.abs(across) > 1e-6) {
    const t = off / across
    out[last - 1] = add(prev, mul(seg, t))
  } else out[last - 1] = add(prev, mul(lat, off))
  return out
}

/** Split the bundle's pads into its two ends and find how each is left. */
function endGroups(srj: SimpleRouteJsonInput, rb: ResolvedBundle): [EndGroup, EndGroup] {
  const pads = rb.connections.map((conn) => padsOf(srj, conn, rb, "direct", false))
  for (const [k, ps] of pads.entries())
    if (ps.length !== 2) fail("MULTI_DROP_NET", rb, `connection ${rb.connections[k]!.name} has ${ps.length} pad(s); path: "auto" needs one at each end`, rb.connections[k]!.name)
  // As stage 1 splits them: the farthest pair of the first connection names the two ends.
  const [a0, b0] = pads[0]!
  const A: Pad[] = []
  const B: Pad[] = []
  for (const ps of pads) for (const pad of ps) (dist(pad.pos, a0!.pos) <= dist(pad.pos, b0!.pos) ? A : B).push(pad)
  if (A.length !== B.length) fail("MULTI_DROP_NET", rb, "path: \"auto\" can't tell the bundle's two ends apart: each lane needs one pad at each")
  const cA = centroid(A.map((q) => q.pos))
  const cB = centroid(B.map((q) => q.pos))
  return [group(A, cA, cB, rb), group(B, cB, cA, rb)]
}

function group(pads: Pad[], c: Pt, other: Pt, rb: ResolvedBundle): EndGroup {
  const towards = norm(sub(other, c))
  let sum = { x: 0, y: 0 }
  for (const pad of pads) sum = add(sum, padExitDirection(pad, pads, towards, other, rb))
  const n = DIRS[octant(sum.x * sum.x + sum.y * sum.y > EPS ? sum : towards)]!
  const nu = norm(n)
  const lat = perpLeft(nu)
  let front = -Infinity
  let halfSpan = 0
  for (const pad of pads) {
    const r = pad.shape ? reachAlong(pad.shape, nu) : 0
    front = Math.max(front, dot(sub(pad.pos, c), nu) + r)
    halfSpan = Math.max(halfSpan, Math.abs(dot(sub(pad.pos, c), lat)))
  }
  return { pads, c, n: nu, front, halfSpan }
}

/** Half a shape's extent along a unit direction. */
function reachAlong(s: RectShape, u: Pt): number {
  if (s.circle) return Math.min(s.width, s.height) / 2
  const r = ((s.rotation ?? 0) * Math.PI) / 180
  const ax = { x: Math.cos(r), y: Math.sin(r) }
  const ay = { x: -Math.sin(r), y: Math.cos(r) }
  return (Math.abs(dot(u, ax)) * s.width) / 2 + (Math.abs(dot(u, ay)) * s.height) / 2
}

function searchBox(rb: ResolvedBundle, S: Pt, E: Pt, halfBundle: number) {
  const o = rb.rules.outline
  const inset = halfBundle + rb.rules.boardEdge
  // The board, cut down to a window around the two ends: a detour wider than this isn't worth a guide.
  const reach = Math.max(10, 0.6 * dist(S, E))
  return {
    minX: Math.max(Math.min(...o.map((q) => q.x)) + inset, Math.min(S.x, E.x) - reach),
    maxX: Math.min(Math.max(...o.map((q) => q.x)) - inset, Math.max(S.x, E.x) + reach),
    minY: Math.max(Math.min(...o.map((q) => q.y)) + inset, Math.min(S.y, E.y) - reach),
    maxY: Math.min(Math.max(...o.map((q) => q.y)) - inset, Math.max(S.y, E.y) + reach),
  }
}

/**
 * Per lattice point, how much room it has beyond what the bundle's centreline needs: negative where the bundle
 * would break a clearance. The bundle's own pads count too, except in front of each end, where its stubs fan in.
 */
function clearanceField(
  srj: SimpleRouteJsonInput,
  rb: ResolvedBundle,
  grid: { nx: number; ny: number; at: (i: number, j: number) => Pt; h: number },
  halfBundle: number,
  margin: number,
  ends: EndGroup[],
  points: Pt[],
  copper: NonNullable<AutoPathOptions["copper"]>,
): Float32Array {
  const { nx, ny, at, h } = grid
  const room = new Float32Array(nx * ny).fill(margin)
  const p0 = at(0, 0)
  const names = rb.connections.map((c) => c.name)
  const sameNet = netMatcher(srj)
  const own = (net: string) => names.some((n) => sameNet(net, n))
  // In front of an end, between its pads and where the guide starts: the stubs' fan, not the trunk's way.
  const fan = (q: Pt) =>
    ends.some((g, k) => {
      const d = sub(q, g.c)
      const along = dot(d, g.n)
      const across = Math.abs(dot(d, perpLeft(g.n)))
      return along > g.front - 1e-6 - halfBundle && along <= dot(sub(points[k]!, g.c), g.n) + halfBundle + h && across <= Math.max(g.halfSpan, halfBundle) + h
    })
  const mark = (minX: number, maxX: number, minY: number, maxY: number, need: number, d: (q: Pt) => number, skipFan: boolean) => {
    const i0 = Math.max(0, Math.floor((minX - need - margin - p0.x) / h))
    const i1 = Math.min(nx - 1, Math.ceil((maxX + need + margin - p0.x) / h))
    const j0 = Math.max(0, Math.floor((minY - need - margin - p0.y) / h))
    const j1 = Math.min(ny - 1, Math.ceil((maxY + need + margin - p0.y) / h))
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const k = j * nx + i
        const q = at(i, j)
        const r = d(q) - need
        if (r < room[k]! && !(skipFan && fan(q))) room[k] = r
      }
  }
  for (const o of srj.obstacles) {
    if (o.isCopperPour) continue
    if (!o.isNonPlatedHole && !o.layers.includes(rb.layer)) continue
    const s = obstacleShape(o)
    const need = halfBundle + (o.isNonPlatedHole ? rb.rules.traceToHole : rb.clearance)
    const ext = Math.hypot(s.width, s.height) / 2
    mark(s.center.x - ext, s.center.x + ext, s.center.y - ext, s.center.y + ext, need, (q) => segShapeDist(q, q, s), o.connectedTo.some(own))
  }
  for (const t of traceIndex(srj, rb.rules.existingViaDiameter).items) {
    if (t.layer !== rb.layer) continue
    const isOwn = own(t.connection)
    const need = halfBundle + rb.clearance + t.width / 2
    const s = { center: t.a, width: 0, height: 0, circle: true }
    mark(Math.min(t.a.x, t.b.x), Math.max(t.a.x, t.b.x), Math.min(t.a.y, t.b.y), Math.max(t.a.y, t.b.y), need, (q) => (t.kind === "via" ? segShapeDist(q, q, s) : segDist(q, t.a, t.b)), isOwn)
  }
  for (const t of copper) {
    if (t.layer !== rb.layer) continue
    const need = halfBundle + rb.clearance + t.width / 2
    mark(Math.min(t.a.x, t.b.x), Math.max(t.a.x, t.b.x), Math.min(t.a.y, t.b.y), Math.max(t.a.y, t.b.y), need, (q) => segDist(q, t.a, t.b), own(t.connection))
  }
  // The board edge.
  const outline = rb.rules.outline
  const edge = halfBundle + rb.rules.boardEdge
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const q = at(i, j)
      if (!pointInPolygon(q, outline)) {
        room[j * nx + i] = -1
        continue
      }
      let d = Infinity
      for (let e = 0; e < outline.length; e++) d = Math.min(d, segDist(q, outline[e]!, outline[(e + 1) % outline.length]!))
      const r = d - edge
      const k = j * nx + i
      if (r < room[k]!) room[k] = r
    }
  return room
}

function segDist(q: Pt, a: Pt, b: Pt) {
  const ab = sub(b, a)
  const L2 = dot(ab, ab)
  const t = L2 < 1e-12 ? 0 : Math.max(0, Math.min(1, dot(sub(q, a), ab) / L2))
  return dist(q, add(a, mul(ab, t)))
}

const fmt = (q: Pt) => `(${q.x.toFixed(2)}, ${q.y.toFixed(2)})`

/** Binary min-heap of state ids by priority. */
class MinHeap {
  private ids: number[] = []
  private pri: number[] = []
  get size() {
    return this.ids.length
  }
  push(id: number, p: number) {
    const ids = this.ids
    const pri = this.pri
    let i = ids.length
    ids.push(id)
    pri.push(p)
    while (i > 0) {
      const up = (i - 1) >> 1
      if (pri[up]! <= p) break
      ids[i] = ids[up]!
      pri[i] = pri[up]!
      i = up
    }
    ids[i] = id
    pri[i] = p
  }
  pop(): number {
    const ids = this.ids
    const pri = this.pri
    const top = ids[0]!
    const lastId = ids.pop()!
    const lastP = pri.pop()!
    const n = ids.length
    if (n) {
      let i = 0
      for (;;) {
        let c = 2 * i + 1
        if (c >= n) break
        if (c + 1 < n && pri[c + 1]! < pri[c]!) c++
        if (pri[c]! >= lastP) break
        ids[i] = ids[c]!
        pri[i] = pri[c]!
        i = c
      }
      ids[i] = lastId
      pri[i] = lastP
    }
    return top
  }
}

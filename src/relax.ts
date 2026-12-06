/**
 * Rubber-band relaxation (plan W2): pull a stage-1 centreline (trunk and branches) taut and smooth
 * inside the same homotopy class, then snap it back to 45° geometry so stage 1 can route it again.
 *
 * Pure module: no router state, no I/O. `src/pipeline.ts` builds the input from a stage-1 result and
 * rechecks the output with stage 1; this module only promises that what it returns
 *  - is never longer than the input (trunk on its own, and trunk plus branches in total),
 *  - keeps every obstacle on the same side (no move sweeps across an obstacle),
 *  - keeps the bundle envelope (halfWidth + obstacle clearance) and the board-edge clearance at least
 *    as clear as the input did,
 *  - leaves pinned points, path ends, pad-side branch starts, layer changes and the direction the
 *    path leaves each pinned end by where they were,
 *  - with geometry "45": runs at multiples of 45°, turns at most 90° and keeps every segment at least
 *    `minSegment` long (or as short as the input's shortest), so `cleanPath` accepts it unchanged,
 *  - is deterministic.
 * Whenever a candidate fails any of these, that line falls back to its input.
 *
 * Steps per line (trunk first, then each branch once its parent is final):
 *  1. densify the line and anchor its pinned ends (the first `minSegment` keeps its direction);
 *  2. springs: each free vertex moves towards the midpoint of its neighbours (tension and bend
 *     stiffness in one Laplacian step) and, with `guide.stiffness`, towards the drawn guide; a move is
 *     taken only if it lowers the line's energy, keeps clearances and sweeps across no obstacle
 *     (bisected otherwise, so obstacles act as a hard wall at the clearance); vertices whose removal is
 *     just as valid are dropped, which takes the line taut (the funnel's corners are where vertices
 *     stay stuck against the inflated obstacles). A branch's merge point slides along its parent;
 *  3. re-snap ("45"): greedy octilinear shortcuts (one straight run or a two-leg 45° elbow) along the
 *     relaxed line and along the input line, each checked for clearance, homotopy, turns and segment
 *     length; the shorter valid one wins. "any-angle" keeps the relaxed line.
 */
import {
  type Pt,
  type RectShape,
  add,
  cross,
  dist,
  dot,
  isMultipleOf45,
  mul,
  pointSegDist,
  polylineLength,
  segSegDist,
  segShapeDist,
  sub,
  turnDeg,
  dir,
} from "./geometry"

export interface RelaxPt {
  x: number
  y: number
  /** Copper layer of this vertex (and of the segment that starts at it). */
  layer?: string
}
export interface RelaxObstacle {
  shape: RectShape
  /** Extra keep-out around the shape, added to the envelope's half width. */
  clearance: number
  /** Layers the obstacle blocks; empty blocks every layer. */
  layers: string[]
  net?: string[]
}
export interface RelaxInput {
  /** Trunk, start to end, as stage 1 used it (after cleanPath). */
  path: RelaxPt[]
  /** Each ends on the trunk or another branch (merge point). */
  branches: RelaxPt[][]
  /** Points that may not move: path ends, pad-side branch starts. */
  pinned: RelaxPt[]
  /**
   * Envelope half width of an input segment (lanes on that segment × pitch / 2 + clearance); the
   * centreline keeps `halfWidth + obstacle.clearance` from every obstacle shape. `part` is "path" for
   * the trunk or the branch index; `segment` indexes the input polyline's segments.
   */
  halfWidth: (part: "path" | number, segment: number) => number
  /** Other nets only; own-net copper is open. */
  obstacles: RelaxObstacle[]
  /** Board outline; the centreline stays inside it, `halfWidth + boardEdge` from its edges. */
  outline?: Pt[]
  boardEdge: number
  /** Soft pull towards the drawn guide (stiffness in 1/mm; 0 = free). */
  guide?: { path: RelaxPt[]; branches: RelaxPt[][]; stiffness: number }
  geometry: "45" | "any-angle"
  /** Stage 1's minimum segment for this width (minSegmentLength). */
  minSegment: number
  /** Spring sweeps per line (default 200). */
  maxIterations?: number
}
export interface RelaxResult {
  path: RelaxPt[]
  branches: RelaxPt[][]
  /** Spring sweeps run, over every line. */
  iterations: number
  /** Trunk plus branches. */
  lengthBefore: number
  lengthAfter: number
}

const DEFAULT_MAX_ITERATIONS = 200
/** Stop sweeping once no vertex moves farther than this (mm). */
const MOVE_TOL = 1e-4
const STEPS = [1, 0.5, 0.25, 0.125, 0.0625]
/** Greedy snapping gives up extending a shortcut after this many invalid ends in a row. */
const SNAP_PATIENCE = 12
const TOL = 1e-9

/* ------------------------------------------------------------------ */
/* Obstacle lookup                                                    */
/* ------------------------------------------------------------------ */

type Box = [number, number, number, number]

const shapeBox = (s: RectShape, pad: number): Box => {
  let ex: number
  let ey: number
  if (s.circle) ex = ey = Math.min(s.width, s.height) / 2
  else {
    const r = ((s.rotation ?? 0) * Math.PI) / 180
    const c = Math.abs(Math.cos(r))
    const si = Math.abs(Math.sin(r))
    ex = (c * s.width) / 2 + (si * s.height) / 2
    ey = (si * s.width) / 2 + (c * s.height) / 2
  }
  return [s.center.x - ex - pad, s.center.y - ey - pad, s.center.x + ex + pad, s.center.y + ey + pad]
}

const boxOf = (pts: Pt[], pad = 0): Box => {
  let b: Box = [Infinity, Infinity, -Infinity, -Infinity]
  for (const p of pts) b = [Math.min(b[0], p.x), Math.min(b[1], p.y), Math.max(b[2], p.x), Math.max(b[3], p.y)]
  return [b[0] - pad, b[1] - pad, b[2] + pad, b[3] + pad]
}

/** Uniform grid over the obstacles' boxes (inflated by their own clearance). */
class Grid {
  private cells = new Map<number, number[]>()
  private stamp: Uint32Array
  private tick = 0
  readonly boxes: Box[]
  constructor(obstacles: RelaxObstacle[], private cell: number) {
    this.boxes = obstacles.map((o) => shapeBox(o.shape, o.clearance))
    this.stamp = new Uint32Array(obstacles.length)
    this.boxes.forEach((b, i) => {
      for (let gx = this.k(b[0]); gx <= this.k(b[2]); gx++)
        for (let gy = this.k(b[1]); gy <= this.k(b[3]); gy++) {
          const key = gx * 100003 + gy
          const list = this.cells.get(key)
          if (list) list.push(i)
          else this.cells.set(key, [i])
        }
    })
  }
  private k(v: number) {
    return Math.floor(v / this.cell)
  }
  query(b: Box): number[] {
    const out: number[] = []
    if (++this.tick === 0xffffffff) {
      this.stamp.fill(0)
      this.tick = 1
    }
    const x0 = this.k(b[0])
    const x1 = this.k(b[2])
    const y0 = this.k(b[1])
    const y1 = this.k(b[3])
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 4 * this.boxes.length) {
      // A query wider than the board: scan.
      this.boxes.forEach((ob, i) => {
        if (ob[0] <= b[2] && ob[2] >= b[0] && ob[1] <= b[3] && ob[3] >= b[1]) out.push(i)
      })
      return out
    }
    for (let gx = x0; gx <= x1; gx++)
      for (let gy = y0; gy <= y1; gy++) {
        for (const i of this.cells.get(gx * 100003 + gy) ?? []) {
          if (this.stamp[i] === this.tick) continue
          this.stamp[i] = this.tick
          const ob = this.boxes[i]!
          if (ob[0] <= b[2] && ob[2] >= b[0] && ob[1] <= b[3] && ob[3] >= b[1]) out.push(i)
        }
      }
    return out
  }
}

/* ------------------------------------------------------------------ */
/* Small geometry helpers                                             */
/* ------------------------------------------------------------------ */

const P = (p: RelaxPt, layer = p.layer): RelaxPt => (layer === undefined ? { x: p.x, y: p.y } : { x: p.x, y: p.y, layer })
const mid = (a: Pt, b: Pt): Pt => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })

const closestOnSeg = (p: Pt, a: Pt, b: Pt): Pt => {
  const ab = sub(b, a)
  const l2 = dot(ab, ab)
  if (l2 < TOL) return { x: a.x, y: a.y }
  const t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / l2))
  return add(a, mul(ab, t))
}

const closestOnPolyline = (poly: Pt[], p: Pt): Pt => {
  if (poly.length === 1) return { x: poly[0]!.x, y: poly[0]!.y }
  let best: Pt = poly[0]!
  let bd = Infinity
  for (let i = 0; i < poly.length - 1; i++) {
    const q = closestOnSeg(p, poly[i]!, poly[i + 1]!)
    const d = dist(p, q)
    if (d < bd) {
      bd = d
      best = q
    }
  }
  return best
}

const polyDist = (poly: Pt[], p: Pt) => {
  let d = Infinity
  for (let i = 0; i < poly.length - 1; i++) d = Math.min(d, pointSegDist(p, poly[i]!, poly[i + 1]!))
  return poly.length === 1 ? dist(p, poly[0]!) : d
}

const pointInTri = (p: Pt, a: Pt, b: Pt, c: Pt) => {
  const d1 = cross(sub(b, a), sub(p, a))
  const d2 = cross(sub(c, b), sub(p, b))
  const d3 = cross(sub(a, c), sub(p, c))
  const neg = d1 < -TOL || d2 < -TOL || d3 < -TOL
  const pos = d1 > TOL || d2 > TOL || d3 > TOL
  return !(neg && pos)
}

/** Winding number of a closed loop around p. */
const winding = (loop: Pt[], p: Pt) => {
  let w = 0
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i]!
    const b = loop[(i + 1) % loop.length]!
    const c = cross(sub(b, a), sub(p, a))
    if (a.y <= p.y) {
      if (b.y > p.y && c > 0) w++
    } else if (b.y <= p.y && c < 0) w--
  }
  return w
}

const pointInPolygon = (poly: Pt[], p: Pt) => winding(poly, p) !== 0

/** The 45° directions on either side of a chord's direction. */
const octants = (v: Pt): [Pt, Pt] => {
  const a = Math.atan2(v.y, v.x) / (Math.PI / 4)
  const unit = (k: number): Pt => {
    const r = (k * Math.PI) / 4
    const x = Math.cos(r)
    const y = Math.sin(r)
    return { x: Math.abs(x) < 1e-12 ? 0 : x, y: Math.abs(y) < 1e-12 ? 0 : y }
  }
  return [unit(Math.floor(a)), unit(Math.ceil(a))]
}

/** The two-leg 45° ways from a to b (none when a→b is itself a multiple of 45°). */
const elbows = (a: RelaxPt, b: RelaxPt): RelaxPt[] => {
  const v = sub(b, a)
  if (isMultipleOf45(v, 1e-6)) return []
  const [d1, d2] = octants(v)
  const den = cross(d1, d2)
  const s = cross(v, d2) / den
  const t = cross(d1, v) / den
  return [P(add(a, mul(d1, s)), a.layer), P(add(a, mul(d2, t)), a.layer)]
}

/* ------------------------------------------------------------------ */
/* A line being relaxed                                               */
/* ------------------------------------------------------------------ */

interface Line {
  pts: RelaxPt[]
  /** Vertices that may not move or disappear. */
  fixed: boolean[]
  /** Vertices that must survive the final collinear clean-up (pinned, layer changes). */
  keep: boolean[]
  /** Envelope half width per segment. */
  hw: number[]
}

/** Clearances checked against one line, with what the input already had where it was tighter. */
class Checker {
  private obstacleSlack = new Map<number, number>()
  private edgeSlack = Infinity
  private inside = true
  private edges: [Pt, Pt][] = []
  constructor(
    private input: RelaxInput,
    private grid: Grid,
    line: Line,
  ) {
    const outline = input.outline
    if (outline && outline.length >= 3) {
      this.edges = outline.map((p, i) => [p, outline[(i + 1) % outline.length]!] as [Pt, Pt])
      this.inside = line.pts.every((p) => pointInPolygon(outline, p))
    }
    // Where the input is already closer than the rule (a pad next to a path end), never get closer.
    for (let s = 0; s < line.pts.length - 1; s++) {
      const a = line.pts[s]!
      const b = line.pts[s + 1]!
      const hw = line.hw[s]!
      for (const i of this.grid.query(boxOf([a, b], hw))) {
        const o = this.input.obstacles[i]!
        if (!this.applies(o, a, b)) continue
        const d = segShapeDist(a, b, o.shape)
        if (d < hw + o.clearance) this.obstacleSlack.set(i, Math.min(this.obstacleSlack.get(i) ?? Infinity, d))
      }
      for (const [e0, e1] of this.edges) {
        const d = segSegDist(a, b, e0, e1)
        if (d < hw + input.boardEdge) this.edgeSlack = Math.min(this.edgeSlack, d)
      }
    }
  }

  applies(o: RelaxObstacle, a: RelaxPt, b: RelaxPt) {
    if (!o.layers.length || a.layer === undefined || b.layer === undefined) return true
    return o.layers.includes(a.layer) || o.layers.includes(b.layer)
  }

  /** The envelope of segment a–b clears every obstacle and the board edge. */
  segOk(a: RelaxPt, b: RelaxPt, hw: number) {
    for (const i of this.grid.query(boxOf([a, b], hw))) {
      const o = this.input.obstacles[i]!
      if (!this.applies(o, a, b)) continue
      const need = Math.min(hw + o.clearance, this.obstacleSlack.get(i) ?? Infinity)
      if (segShapeDist(a, b, o.shape) < need - TOL) return false
    }
    if (this.edges.length) {
      if (this.inside && !(pointInPolygon(this.input.outline!, a) && pointInPolygon(this.input.outline!, b))) return false
      const need = Math.min(hw + this.input.boardEdge, this.edgeSlack)
      for (const [e0, e1] of this.edges) if (segSegDist(a, b, e0, e1) < need - TOL) return false
    }
    return true
  }

  /** Moving vertex p to q (neighbours a and b, b optional) sweeps across no obstacle and no outline corner. */
  sweepOk(a: RelaxPt, p: RelaxPt, q: RelaxPt, b?: RelaxPt) {
    const pts = b ? [a, p, q, b] : [a, p, q]
    for (const i of this.grid.query(boxOf(pts))) {
      const o = this.input.obstacles[i]!
      if (!this.applies(o, p, p)) continue
      if (segShapeDist(p, q, o.shape) <= TOL) return false
      const c = o.shape.center
      if (pointInTri(c, a, p, q) || (b && pointInTri(c, p, q, b))) return false
    }
    for (const [c] of this.edges) if (pointInTri(c, a, p, q) || (b && pointInTri(c, p, q, b))) return false
    return true
  }

  /** The closed loop holds no obstacle and no outline corner (same homotopy class on both sides). */
  loopOk(loop: RelaxPt[], layerOf: RelaxPt) {
    for (const i of this.grid.query(boxOf(loop))) {
      const o = this.input.obstacles[i]!
      if (!this.applies(o, layerOf, layerOf)) continue
      if (winding(loop, o.shape.center) !== 0) return false
    }
    for (const [c] of this.edges) if (winding(loop, c) !== 0) return false
    return true
  }
}

const samePt = (a: Pt, b: Pt, tol = 1e-6) => dist(a, b) <= tol

function makeLine(pts: RelaxPt[], hwOf: (s: number) => number, pinned: RelaxPt[], fixEnd: boolean, minSegment: number, h: number): Line {
  const isPinned = (p: Pt) => pinned.some((q) => samePt(p, q))
  const out: Line = { pts: [], fixed: [], keep: [], hw: [] }
  const n = pts.length
  for (let i = 0; i < n; i++) {
    const p = pts[i]!
    const layerChange = (i > 0 && pts[i - 1]!.layer !== p.layer) || (i < n - 1 && pts[i + 1]!.layer !== p.layer)
    const end = i === 0 || (i === n - 1 && fixEnd)
    const keep = isPinned(p) || layerChange || end
    out.pts.push(P(p))
    out.fixed.push(keep)
    out.keep.push(keep)
    if (i === n - 1) break
    const q = pts[i + 1]!
    const hw = hwOf(i)
    const l = dist(p, q)
    // Anchor the direction the line leaves a pinned end by: its first minSegment stays.
    const cuts: { t: number; fixed: boolean }[] = []
    const anchor = Math.min(minSegment, l / 2)
    const viaSeg = p.layer !== q.layer
    if (!viaSeg) {
      if (i === 0 || isPinned(p)) cuts.push({ t: anchor / l, fixed: true })
      if ((i === n - 2 && fixEnd) || isPinned(q)) cuts.push({ t: 1 - anchor / l, fixed: true })
      const k = Math.ceil(l / h)
      for (let j = 1; j < k; j++) cuts.push({ t: j / k, fixed: false })
    }
    cuts.sort((x, y) => x.t - y.t)
    let last = 0
    for (const c of cuts) {
      if (c.t <= last + 1e-6 || c.t >= 1 - 1e-6) continue
      if (!c.fixed && cuts.some((d) => d.fixed && Math.abs(d.t - c.t) * l < h / 2)) continue
      out.hw.push(hw)
      out.pts.push(P(add(p, mul(sub(q, p), c.t)), p.layer))
      out.fixed.push(c.fixed)
      out.keep.push(false)
      last = c.t
    }
    out.hw.push(hw)
  }
  return out
}

const removeAt = (line: Line, i: number) => {
  line.pts.splice(i, 1)
  line.fixed.splice(i, 1)
  line.keep.splice(i, 1)
  line.hw.splice(i - 1, 2, Math.max(line.hw[i - 1]!, line.hw[i]!))
}

/**
 * Springs: tension, bend stiffness (one Laplacian step), guide pull, obstacles as a wall at the clearance.
 * Each free vertex tries the midpoint of its neighbours (blended with the guide) and sliding along either
 * of its own segments (which slides it round an obstacle's corner), each bisected until the move is
 * valid; the lowest energy wins. Vertices the line doesn't need are dropped, which takes it taut; then
 * the line is densified again and relaxed once more, until a round no longer shortens it.
 */
function relaxLine(line: Line, ck: Checker, guide: Pt[] | undefined, stiffness: number, slide: Pt[] | undefined, maxIterations: number, h: number) {
  const k = guide && guide.length >= 2 ? stiffness : 0
  const pull = (p: Pt) => (k ? closestOnPolyline(guide!, p) : p)
  const energy = (a: Pt, p: Pt, b: Pt | undefined, g: Pt) => dist(a, p) + (b ? dist(p, b) : 0) + k * dist(p, g) ** 2
  let it = 0
  let lastLength = polylineLength(line.pts)
  for (let round = 0; round < 8 && it < maxIterations; round++) {
    for (; it < maxIterations; it++) {
      let moved = 0
      const pts = line.pts
      for (let i = 1; i < pts.length; i++) {
        if (line.fixed[i]) continue
        const last = i === pts.length - 1
        if (last && !slide) continue
        const a = pts[i - 1]!
        const p = pts[i]!
        const b = last ? undefined : pts[i + 1]!
        const g = pull(p)
        let bestE = energy(a, p, b, g) - 1e-12
        let best: RelaxPt | null = null
        const targets: Pt[] = last ? [closestOnPolyline(slide!, a)] : [k ? mul(add(mid(a, b!), mul(g, k)), 1 / (1 + k)) : mid(a, b!), a, b!]
        for (const t of targets) {
          for (const s of STEPS) {
            let q = P(add(p, mul(sub(t, p), s)), p.layer)
            if (last) q = P(closestOnPolyline(slide!, q), p.layer)
            if (dist(p, q) < 1e-7) break
            if (dist(a, q) < 1e-6 || (b && dist(q, b) < 1e-6)) continue
            const e = energy(a, q, b, g)
            if (e >= bestE) continue
            if (!ck.segOk(a, q, line.hw[i - 1]!)) continue
            if (b && !ck.segOk(q, b, line.hw[i]!)) continue
            if (!ck.sweepOk(a, p, q, b)) continue
            best = q
            bestE = e
            break
          }
        }
        if (best) {
          moved = Math.max(moved, dist(p, best))
          pts[i] = best
        }
      }
      // Drop vertices the line doesn't need.
      let removed = false
      for (let i = line.pts.length - 2; i >= 1; i--) {
        if (line.fixed[i]) continue
        const a = line.pts[i - 1]!
        const p = line.pts[i]!
        const b = line.pts[i + 1]!
        const q = P(closestOnSeg(p, a, b), p.layer)
        if (k && dist(p, q) > MOVE_TOL) continue
        const hw = Math.max(line.hw[i - 1]!, line.hw[i]!)
        if (!ck.segOk(a, b, hw) || !ck.sweepOk(a, p, q, b)) continue
        removeAt(line, i)
        removed = true
      }
      if (moved < MOVE_TOL && !removed) {
        it++
        break
      }
    }
    const length = polylineLength(line.pts)
    if (lastLength - length < MOVE_TOL) break
    lastLength = length
    const dense = densify(line, h)
    Object.assign(line, dense)
  }
  return it
}

/** Final clean-up: drop collinear vertices except those that must stay. */
function simplify(line: Line, tolDeg = 1e-6) {
  for (let i = line.pts.length - 2; i >= 1; i--) {
    if (line.keep[i]) continue
    const a = line.pts[i - 1]!
    const p = line.pts[i]!
    const b = line.pts[i + 1]!
    if (dist(a, p) < 1e-9 || dist(p, b) < 1e-9 || Math.abs(turnDeg(dir(a, p), dir(p, b))) < tolDeg) removeAt(line, i)
  }
}

/** Densify a line for snapping (endpoints of shortcuts), keeping its flags. */
function densify(line: Line, h: number): Line {
  const out: Line = { pts: [line.pts[0]!], fixed: [line.fixed[0]!], keep: [line.keep[0]!], hw: [] }
  for (let i = 0; i < line.pts.length - 1; i++) {
    const p = line.pts[i]!
    const q = line.pts[i + 1]!
    const k = p.layer === q.layer ? Math.max(1, Math.ceil(dist(p, q) / h)) : 1
    for (let j = 1; j <= k; j++) {
      out.hw.push(line.hw[i]!)
      out.pts.push(j === k ? q : P(add(p, mul(sub(q, p), j / k)), p.layer))
      out.fixed.push(j === k ? line.fixed[i + 1]! : false)
      out.keep.push(j === k ? line.keep[i + 1]! : false)
    }
  }
  return out
}

/** Greedy octilinear shortcuts along a dense line. Null when it can't keep every rule. */
function snapLine(line: Line, ck: Checker, minSegment: number): Line | null {
  const n = line.pts.length
  const out: Line = { pts: [line.pts[0]!], fixed: [line.fixed[0]!], keep: [line.keep[0]!], hw: [] }
  let i = 0
  while (i < n - 1) {
    let best: { j: number; corner?: RelaxPt; hw: number } | null = null
    let fails = 0
    let hw = 0
    for (let j = i + 1; j < n; j++) {
      hw = Math.max(hw, line.hw[j - 1]!)
      const a = line.pts[i]!
      const b = line.pts[j]!
      const sub_ = line.pts.slice(i, j + 1)
      const prev = out.pts.length >= 2 ? dir(out.pts[out.pts.length - 2]!, a) : null
      const turnOk = (d: Pt) => !prev || Math.abs(turnDeg(prev, d)) <= 90 + 1e-6
      let found: { corner?: RelaxPt } | null = null
      if (a.layer === b.layer || j === i + 1) {
        const straight = isMultipleOf45(sub(b, a), 1e-6)
        if (straight) {
          if (dist(a, b) > TOL && turnOk(dir(a, b)) && ck.segOk(a, b, hw) && (j === i + 1 || ck.loopOk(sub_, a)))
            found = {}
        } else if (a.layer === b.layer) {
          for (const c of elbows(a, b)) {
            if (dist(a, c) < minSegment - TOL || dist(c, b) < minSegment - TOL) continue
            if (!turnOk(dir(a, c))) continue
            if (!ck.segOk(a, c, hw) || !ck.segOk(c, b, hw)) continue
            if (!ck.loopOk([...sub_, c], a)) continue
            found = { corner: c }
            break
          }
        }
      }
      if (found) {
        best = { j, corner: found.corner, hw }
        fails = 0
      } else if (best && ++fails > SNAP_PATIENCE) break
      if (line.fixed[j] || line.pts[j]!.layer !== a.layer) break
    }
    if (!best) return null
    if (best.corner) {
      out.pts.push(best.corner)
      out.fixed.push(false)
      out.keep.push(false)
      out.hw.push(best.hw)
    }
    out.pts.push(line.pts[best.j]!)
    out.fixed.push(line.fixed[best.j]!)
    out.keep.push(line.keep[best.j]!)
    out.hw.push(best.hw)
    i = best.j
  }
  simplify(out, 1e-6)
  return out
}

/** Every rule the result must keep, against the input line. */
function validLine(out: Line, input: RelaxPt[], ck: Checker, mustKeep: RelaxPt[], geometry: "45" | "any-angle", minSegment: number, endMoved?: RelaxPt) {
  const pts = out.pts
  if (pts.length < 2) return false
  if (!samePt(pts[0]!, input[0]!, 1e-9)) return false
  if (!endMoved && !samePt(pts[pts.length - 1]!, input[input.length - 1]!, 1e-9)) return false
  for (const p of mustKeep) if (!pts.some((q) => samePt(p, q, 1e-9))) return false
  for (let s = 0; s < pts.length - 1; s++) if (!ck.segOk(pts[s]!, pts[s + 1]!, out.hw[s]!)) return false
  if (geometry === "45") {
    let shortest = Infinity
    for (let s = 0; s < input.length - 1; s++) shortest = Math.min(shortest, dist(input[s]!, input[s + 1]!))
    const minLen = Math.min(minSegment, shortest) - 1e-6
    for (let s = 0; s < pts.length - 1; s++) {
      const d = sub(pts[s + 1]!, pts[s]!)
      if (pts[s]!.layer !== pts[s + 1]!.layer) continue
      if (!isMultipleOf45(d) || Math.hypot(d.x, d.y) < minLen) return false
      if (s > 0 && Math.abs(turnDeg(dir(pts[s - 1]!, pts[s]!), dir(pts[s]!, pts[s + 1]!))) > 90 + 1e-6) return false
    }
  }
  const loop = [...input, ...(endMoved ? [endMoved] : []), ...[...pts].reverse()]
  return ck.loopOk(loop, input[0]!)
}

/* ------------------------------------------------------------------ */
/* The tree                                                           */
/* ------------------------------------------------------------------ */

/** Where a branch meets its (final) parent: unchanged, the first crossing, or the last segment extended. */
function reattach(branch: RelaxPt[], parent: RelaxPt[]): RelaxPt[] | null {
  const end = branch[branch.length - 1]!
  if (polyDist(parent, end) <= 1e-6) return branch
  for (let s = 0; s < branch.length - 1; s++) {
    const a = branch[s]!
    const b = branch[s + 1]!
    let bestT = Infinity
    for (let k = 0; k < parent.length - 1; k++) {
      const c = parent[k]!
      const d = parent[k + 1]!
      const den = cross(sub(b, a), sub(d, c))
      if (Math.abs(den) < 1e-12) continue
      const t = cross(sub(c, a), sub(d, c)) / den
      const u = cross(sub(c, a), sub(b, a)) / den
      if (t > 1e-9 && t <= 1 + 1e-9 && u >= -1e-9 && u <= 1 + 1e-9) bestT = Math.min(bestT, t)
    }
    if (bestT <= 1) {
      const x = P(add(a, mul(sub(b, a), bestT)), a.layer)
      return [...branch.slice(0, s + 1), x]
    }
  }
  // Extend the last segment forwards until it meets the parent.
  const a = branch[branch.length - 2]!
  const u = dir(a, end)
  let bestT = Infinity
  for (let k = 0; k < parent.length - 1; k++) {
    const c = parent[k]!
    const d = parent[k + 1]!
    const den = cross(u, sub(d, c))
    if (Math.abs(den) < 1e-12) continue
    const t = cross(sub(c, end), sub(d, c)) / den
    const w = cross(sub(c, end), u) / den
    if (t > 0 && w >= -1e-9 && w <= 1 + 1e-9) bestT = Math.min(bestT, t)
  }
  if (!Number.isFinite(bestT)) return null
  return [...branch.slice(0, -1), P(add(end, mul(u, bestT)), end.layer)]
}

const toPts = (pts: RelaxPt[]) => pts.map((p) => P(p))

export function relaxTree(input: RelaxInput): RelaxResult {
  const maxIterations = input.maxIterations ?? DEFAULT_MAX_ITERATIONS
  const lengthBefore = polylineLength(input.path) + input.branches.reduce((s, b) => s + polylineLength(b), 0)
  const unchanged = (iterations: number): RelaxResult => ({
    path: toPts(input.path),
    branches: input.branches.map(toPts),
    iterations,
    lengthBefore,
    lengthAfter: lengthBefore,
  })
  if (input.path.length < 2) return unchanged(0)

  const all = [input.path, ...input.branches].flat()
  const span = boxOf(all)
  const cell = Math.max(1, Math.min(5, Math.max(span[2] - span[0], span[3] - span[1]) / 32))
  const grid = new Grid(input.obstacles, cell)

  // Parent of each branch: the line (trunk = -1) its last point lies on.
  const lines = [input.path, ...input.branches]
  const parentOf = input.branches.map((b, k) => {
    const end = b[b.length - 1]!
    for (let j = 0; j < lines.length; j++) {
      if (j === k + 1 || lines[j]!.length < 2) continue
      if (polyDist(lines[j]!, end) <= 1e-6) return j - 1
    }
    return null
  })

  const solve = (frozen: Set<number>) => {
    let iterations = 0
    const done = new Map<number, RelaxPt[]>()
    const failed: number[] = []
    const doLine = (id: number) => {
      const original = id === -1 ? input.path : input.branches[id]!
      const part: "path" | number = id === -1 ? "path" : id
      const parent = id === -1 ? null : parentOf[id]
      let src = original
      // Index map from src segments back to the input's segments (reattaching only trims or extends the end).
      if (parent !== null && parent !== undefined) {
        const p = done.get(parent)
        if (!p) return false
        const r = reattach(original, p)
        if (!r) {
          failed.push(parent)
          return false
        }
        src = r
      }
      if (src.length < 2 || frozen.has(id)) {
        done.set(id, toPts(src))
        return true
      }
      const segHw = (s: number) => input.halfWidth(part, Math.min(s, original.length - 2))
      const L = polylineLength(src)
      const h = Math.max(input.minSegment, Math.min(2, L / 120))
      const slides = parent !== null && parent !== undefined && !input.pinned.some((q) => samePt(q, src[src.length - 1]!))
      const base = makeLine(src, segHw, input.pinned, id === -1 || !slides, input.minSegment, h)
      const ck = new Checker(input, grid, base)
      const guideLine = id === -1 ? input.guide?.path : input.guide?.branches[id]
      const relaxed: Line = { pts: [...base.pts], fixed: [...base.fixed], keep: [...base.keep], hw: [...base.hw] }
      iterations += relaxLine(relaxed, ck, guideLine, input.guide?.stiffness ?? 0, slides ? done.get(parent!) : undefined, maxIterations, h)
      const endMoved = slides && !samePt(relaxed.pts[relaxed.pts.length - 1]!, src[src.length - 1]!, 1e-9) ? relaxed.pts[relaxed.pts.length - 1] : undefined
      const mustKeep = src.filter((p) => input.pinned.some((q) => samePt(p, q)))
      const candidates: { line: Line; endMoved?: RelaxPt }[] = []
      if (input.geometry === "any-angle") {
        simplify(relaxed)
        candidates.push({ line: relaxed, endMoved })
      } else {
        const fromRelaxed = snapLine(densify(relaxed, h), ck, input.minSegment)
        if (fromRelaxed) candidates.push({ line: fromRelaxed, endMoved })
        const fromInput = snapLine(densify(base, h), ck, input.minSegment)
        if (fromInput) candidates.push({ line: fromInput })
      }
      const lenSrc = polylineLength(src)
      let best: RelaxPt[] = toPts(src)
      let bestLen = lenSrc
      for (const c of candidates) {
        const l = polylineLength(c.line.pts)
        if (l >= bestLen - 1e-9) continue
        if (!validLine(c.line, src, ck, mustKeep, input.geometry, input.minSegment, c.endMoved)) continue
        best = c.line.pts.map((p) => P(p))
        bestLen = l
      }
      done.set(id, best)
      return true
    }
    doLine(-1)
    const pending = input.branches.map((_, k) => k)
    let progress = true
    while (pending.length && progress) {
      progress = false
      for (let x = 0; x < pending.length; x++) {
        const k = pending[x]!
        const parent = parentOf[k]
        if (parent !== null && parent !== undefined && !done.has(parent)) continue
        pending.splice(x--, 1)
        progress = true
        if (!doLine(k)) {
          // Could not reattach: keep the original branch for now; the caller freezes its parent.
          done.set(k, toPts(input.branches[k]!))
        }
      }
    }
    for (const k of pending) done.set(k, toPts(input.branches[k]!))
    return { done, failed, iterations }
  }

  const frozen = new Set<number>()
  let iterations = 0
  for (let attempt = 0; attempt <= input.branches.length + 1; attempt++) {
    const r = solve(frozen)
    iterations += r.iterations
    const fresh = r.failed.filter((f) => !frozen.has(f))
    if (fresh.length) {
      for (const f of fresh) frozen.add(f)
      continue
    }
    if (r.failed.length) break
    const path = r.done.get(-1)!
    const branches = input.branches.map((_, k) => r.done.get(k)!)
    const lengthAfter = polylineLength(path) + branches.reduce((s, b) => s + polylineLength(b), 0)
    if (lengthAfter > lengthBefore + 1e-9 || polylineLength(path) > polylineLength(input.path) + 1e-9) return unchanged(iterations)
    return { path, branches, iterations, lengthBefore, lengthAfter }
  }
  return unchanged(iterations)
}

import { type Pt, type RectShape, dist, pointInShape, pointSegDist, segSegDist, segShapeDist } from "./geometry"

/**
 * Same-net joins for the guides planner, found AFTER stage 1 has routed the lanes.
 *
 * A net with several pads is one lane (it taps the tree at one pad); every other pad of the net is
 * joined to that net's copper (the lane, its tap stub, or an earlier join) by a polyline found on a
 * 45° lattice against the finished layout: other nets' pads and holes, every trace and via that isn't
 * this net's, and the lanes just routed are obstacles, exactly as stage 1's clearance check sees them.
 * Same-net copper may be touched. Because the search sees the real copper, no ordering rule of stage 1
 * is involved and a join that is returned is clear by construction.
 */

export interface JoinWorld {
  /** Trace width and the clearance to everything else. */
  width: number
  clearance: number
  /** Board bounds (copper stays inside, inset a little). */
  bounds: { minX: number; minY: number; maxX: number; maxY: number }
  /** How far the centreline stays inside `bounds`. */
  edge: number
  /** Least centre-to-centre spacing to another net's trace of the given width (pcbSpacingToOtherSignals), if any. */
  spacingToOther?: (otherWidth: number) => number
  /** Shortest leg the planner would draw; legs under it are only a last resort. */
  lmin: number
  /** Other nets' pads and holes, with the clearance each needs. */
  shapes: { shape: RectShape; clear: number }[]
  /** Other nets' copper (a via is a segment of zero length and its diameter as width). */
  copper: { a: Pt; b: Pt; width: number }[]
}

export interface JoinGoal {
  shapes: RectShape[]
  segs: { a: Pt; b: Pt }[]
}

export interface JoinPad {
  label: string
  pos: Pt
  shape?: RectShape
}

const BUCKET = 2
const SAFE = 0.005
const key = (bx: number, by: number) => (bx + 20000) * 40000 + (by + 20000)

type Item = { shape?: RectShape; a: Pt; b: Pt; need: number; x0: number; y0: number; x1: number; y1: number }

/** Obstacles in square buckets, so an edge is tested against the few items near it. */
class Index {
  private items: Item[] = []
  private buckets = new Map<number, number[]>()
  private stamp: number[] = []
  private tick = 0
  constructor(private w: JoinWorld) {
    for (const { shape, clear } of w.shapes) {
      const r = Math.hypot(shape.width, shape.height) / 2
      this.add({ shape, a: shape.center, b: shape.center, need: clear + w.width / 2 + SAFE, x0: shape.center.x - r, y0: shape.center.y - r, x1: shape.center.x + r, y1: shape.center.y + r })
    }
    for (const c of w.copper)
      this.add({ a: c.a, b: c.b, need: Math.max(w.clearance + (w.width + c.width) / 2, w.spacingToOther?.(c.width) ?? 0) + SAFE, x0: Math.min(c.a.x, c.b.x), y0: Math.min(c.a.y, c.b.y), x1: Math.max(c.a.x, c.b.x), y1: Math.max(c.a.y, c.b.y) })
  }
  private add(it: Item) {
    const id = this.items.length
    this.items.push(it)
    this.stamp.push(0)
    const m = it.need
    for (let bx = Math.floor((it.x0 - m) / BUCKET); bx <= Math.floor((it.x1 + m) / BUCKET); bx++)
      for (let by = Math.floor((it.y0 - m) / BUCKET); by <= Math.floor((it.y1 + m) / BUCKET); by++) {
        const k = key(bx, by)
        const l = this.buckets.get(k)
        if (l) l.push(id)
        else this.buckets.set(k, [id])
      }
  }
  /** Whether a trace centred on a-b would break a clearance (or leave the board). */
  blocked(a: Pt, b: Pt): boolean {
    const { minX, minY, maxX, maxY } = this.w.bounds
    const inset = this.w.edge
    for (const q of [a, b]) if (q.x < minX + inset || q.x > maxX - inset || q.y < minY + inset || q.y > maxY - inset) return true
    this.tick++
    for (let bx = Math.floor(Math.min(a.x, b.x) / BUCKET); bx <= Math.floor(Math.max(a.x, b.x) / BUCKET); bx++)
      for (let by = Math.floor(Math.min(a.y, b.y) / BUCKET); by <= Math.floor(Math.max(a.y, b.y) / BUCKET); by++) {
        const l = this.buckets.get(key(bx, by))
        if (!l) continue
        for (const id of l) {
          if (this.stamp[id] === this.tick) continue
          this.stamp[id] = this.tick
          const it = this.items[id]!
          const d = it.shape ? segShapeDist(a, b, it.shape) : segSegDist(a, b, it.a, it.b)
          if (d < it.need) return true
        }
      }
    return false
  }
}

const DIRS: Pt[] = [
  { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }, { x: -1, y: 1 },
  { x: -1, y: 0 }, { x: -1, y: -1 }, { x: 0, y: -1 }, { x: 1, y: -1 },
]

/** A min-heap of [priority, value]. */
class Heap {
  private p: number[] = []
  private v: number[] = []
  get size() {
    return this.p.length
  }
  push(p: number, v: number) {
    let i = this.p.length
    this.p.push(p)
    this.v.push(v)
    while (i > 0) {
      const j = (i - 1) >> 1
      if (this.p[j]! <= p) break
      this.p[i] = this.p[j]!
      this.v[i] = this.v[j]!
      i = j
    }
    this.p[i] = p
    this.v[i] = v
  }
  pop(): number {
    const top = this.v[0]!
    const lp = this.p.pop()!
    const lv = this.v.pop()!
    const n = this.p.length
    if (n) {
      let i = 0
      for (;;) {
        let c = 2 * i + 1
        if (c >= n) break
        if (c + 1 < n && this.p[c + 1]! < this.p[c]!) c++
        if (this.p[c]! >= lp) break
        this.p[i] = this.p[c]!
        this.v[i] = this.v[c]!
        i = c
      }
      this.p[i] = lp
      this.v[i] = lv
    }
    return top
  }
}

/** The point of a goal a node touches (or nearly: the last, short leg is checked), if any. */
function touch(ix: Index, goal: JoinGoal, p: Pt, reach: number): Pt | undefined {
  let best: { d: number; q: Pt } | undefined
  for (const sh of goal.shapes) {
    if (pointInShape(p, sh)) return p
    const d = segShapeDist(p, p, sh)
    if (d > reach || (best && d >= best.d)) continue
    // Walk toward the centre until inside.
    let lo = 0
    let hi = 1
    for (let k = 0; k < 24; k++) {
      const m = (lo + hi) / 2
      if (pointInShape({ x: p.x + (sh.center.x - p.x) * m, y: p.y + (sh.center.y - p.y) * m }, sh)) hi = m
      else lo = m
    }
    const q = { x: p.x + (sh.center.x - p.x) * Math.min(1, hi + 0.02), y: p.y + (sh.center.y - p.y) * Math.min(1, hi + 0.02) }
    best = { d, q }
  }
  for (const s of goal.segs) {
    const d = pointSegDist(p, s.a, s.b)
    if (d > reach || (best && d >= best.d)) continue
    const ab = { x: s.b.x - s.a.x, y: s.b.y - s.a.y }
    const l2 = ab.x * ab.x + ab.y * ab.y
    const t = l2 < 1e-12 ? 0 : Math.max(0, Math.min(1, ((p.x - s.a.x) * ab.x + (p.y - s.a.y) * ab.y) / l2))
    best = { d, q: { x: s.a.x + ab.x * t, y: s.a.y + ab.y * t } }
  }
  if (!best) return undefined
  return dist(p, best.q) < 1e-9 || !ix.blocked(p, best.q) ? best.q : undefined
}

/** The distance from a point to the nearest goal (a lower bound on the way there). */
function toGoal(goal: JoinGoal, p: Pt): number {
  let d = Infinity
  for (const sh of goal.shapes) d = Math.min(d, segShapeDist(p, p, sh))
  for (const s of goal.segs) d = Math.min(d, pointSegDist(p, s.a, s.b))
  return d
}

/**
 * A 45° path from `start` to the goal: A* on a lattice anchored at `start`, turns of at most 90°, a bend
 * costing `bend` mm. Returns the polyline from the goal to `start`, or undefined.
 */
function search(w: JoinWorld, ix: Index, start: Pt, goal: JoinGoal, step: number, bend: number, maxStates: number): Pt[] | undefined {
  const { minX, minY, maxX, maxY } = w.bounds
  const i0 = Math.ceil((minX - start.x) / step)
  const i1 = Math.floor((maxX - start.x) / step)
  const j0 = Math.ceil((minY - start.y) / step)
  const j1 = Math.floor((maxY - start.y) / step)
  const W = i1 - i0 + 1
  const H = j1 - j0 + 1
  if (W < 2 || H < 2) return undefined
  const N = W * H
  const at = (n: number): Pt => ({ x: start.x + (((n % W) + i0)) * step, y: start.y + (Math.floor(n / W) + j0) * step })
  const node = (i: number, j: number) => (i - i0) + (j - j0) * W
  const s0 = node(0, 0)
  const g = new Float32Array(N * 8).fill(Infinity)
  const parent = new Int32Array(N * 8).fill(-1)
  const edge = new Uint8Array(N * 4)
  const closed = new Uint8Array(N * 8)
  const hMemo = new Float32Array(N).fill(-1)
  const touchMemo = new Map<number, Pt | null>()
  const reach = 0.75 * step
  const h = (n: number) => {
    let v = hMemo[n]!
    if (v < 0) hMemo[n] = v = Math.max(0, toGoal(goal, at(n)) - reach)
    return v
  }
  const edgeOk = (n: number, d: number, m: number) => {
    const id = d < 4 ? n * 4 + d : m * 4 + (d - 4)
    let e = edge[id]!
    if (!e) edge[id] = e = ix.blocked(at(n), at(m)) ? 2 : 1
    return e === 1
  }
  const open = new Heap()
  for (let d = 0; d < 8; d++) {
    g[s0 * 8 + d] = 0
    open.push(h(s0) * 1.1, s0 * 8 + d)
  }
  let expanded = 0
  while (open.size) {
    const st = open.pop()
    const n = st >> 3
    const d = st & 7
    if (closed[st]) continue
    closed[st] = 1
    const gv = g[st]!
    // Goal test, once per node.
    let tp = touchMemo.get(n)
    if (tp === undefined) {
      tp = touch(ix, goal, at(n), reach) ?? null
      touchMemo.set(n, tp)
    }
    if (tp && n !== s0) {
      const out: Pt[] = []
      if (dist(tp, at(n)) > 1e-9) out.push(tp)
      let cur = st
      const nodes: number[] = []
      while (cur >= 0) {
        nodes.push(cur >> 3)
        cur = parent[cur]!
      }
      // nodes: goal-side first; keep corners only.
      for (let k = 0; k < nodes.length; k++) {
        const a = at(nodes[k]!)
        if (k === 0 || k === nodes.length - 1) {
          out.push(a)
          continue
        }
        const b = at(nodes[k - 1]!)
        const c = at(nodes[k + 1]!)
        const cr = (a.x - b.x) * (c.y - a.y) - (a.y - b.y) * (c.x - a.x)
        if (Math.abs(cr) > 1e-9) out.push(a)
      }
      return out
    }
    if (++expanded > maxStates) return undefined
    const ni = (n % W) + i0
    const nj = Math.floor(n / W) + j0
    for (const d2 of [d, (d + 1) & 7, (d + 7) & 7, (d + 2) & 7, (d + 6) & 7]) {
      const ti = ni + DIRS[d2]!.x
      const tj = nj + DIRS[d2]!.y
      if (ti < i0 || ti > i1 || tj < j0 || tj > j1) continue
      const m = node(ti, tj)
      if (!edgeOk(n, d2, m)) continue
      const len = (d2 & 1 ? Math.SQRT2 : 1) * step
      const cost = gv + len + (d2 === d ? 0 : bend)
      const ms = m * 8 + d2
      if (cost >= g[ms]!) continue
      g[ms] = cost
      parent[ms] = st
      open.push(cost + h(m) * 1.1, ms)
    }
  }
  return undefined
}

export interface JoinResult {
  /** Each join from the net's copper to the new pad's centre. */
  joins: Pt[][]
  /** Set when a pad could not be joined: its label. */
  failed?: string
}

/**
 * Join every pad in `extras` to the net's copper in `goal`, nearest first; each join becomes copper the
 * next one may end on.
 */
export function joinNet(w: JoinWorld, goal: JoinGoal, extras: JoinPad[], step = 0.2): JoinResult {
  const ix = new Index(w)
  const joins: Pt[][] = []
  const left = [...extras]
  const goalNow: JoinGoal = { shapes: [...goal.shapes], segs: [...goal.segs] }
  /** Pads that found nothing, with the number of goal items at the time: no point trying again until it grows. */
  const failedAt = new Map<string, number>()
  while (left.length) {
    const size = goalNow.shapes.length + goalNow.segs.length
    const order = left.map((x, k) => ({ k, d: toGoal(goalNow, x.pos) })).sort((x, y) => x.d - y.d)
    let done = false
    for (const { k } of order) {
      const x = left[k]!
      if (failedAt.get(x.label) === size) continue
      let path: Pt[] | undefined
      for (const bend of [1.5, 6]) {
        const p = search(w, ix, x.pos, goalNow, step, bend, 6_000_000)
        if (!p) break
        path = p
        // Shorter legs than the planner would draw are tolerated only when a stiffer bend cost can't avoid them.
        if (p.slice(1, -1).every((q, i) => dist(q, p[i]!) >= w.lmin - 1e-9 && dist(q, p[i + 2]!) >= w.lmin - 1e-9)) break
      }
      if (!path) {
        failedAt.set(x.label, size)
        continue
      }
      joins.push(path)
      for (let i = 0; i < path.length - 1; i++) goalNow.segs.push({ a: path[i]!, b: path[i + 1]! })
      if (x.shape) goalNow.shapes.push(x.shape)
      left.splice(k, 1)
      done = true
      break
    }
    if (!done) return { joins, failed: left[0]!.label }
  }
  return { joins }
}

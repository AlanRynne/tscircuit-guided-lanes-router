import { type Pt, type RectShape, dist, pointSegDist, removeCollinear, segSegDist, segShapeDist } from "./geometry"
import { locateTap, nodeOrders, treeParents } from "./order"

/**
 * Stage 2: find the tree of paths a tap bundle follows.
 *
 * The drawn path and branches are only guides. The planner lays a grid of horizontal and vertical
 * lines over the board (through every pad, every guide vertex and the bundle's end) and grows a tree
 * from the end, one line at a time:
 *
 * - A line leaves its pad square (its tap) and either lands on the tree there or starts a new run
 *   that ends on the tree. Once on the tree it follows it to the end.
 * - A run carrying n lines costs length × n^(1 − merge) per mm: sharing is cheaper than running
 *   apart, so lines merge early and stay grouped (merge = 0 is plain shortest paths). Runs along a
 *   guide cost `guideWeight` times as much; every bend costs `bendCost`.
 * - The run's width grows with the lines it carries and must clear every obstacle; a new run may
 *   not cross or crowd the tree, only meet it square, away from its bends.
 *
 * Lines are routed farthest first, then ripped up and rerouted until nothing changes. The result is
 * a trunk and branches in the shape `routeBundle` takes, plus where each line taps the tree.
 */

export interface TreeStart {
  key: string
  pos: Pt
  /** Half the pad's extent along a unit direction. */
  half: (e: Pt) => number
  /** Obstacles on the line's own net, ignored while clearing its exit. */
  own: Set<number>
  /**
   * The line's net runs on the other layer: instead of leaving the pad it starts from a via on that
   * copper. The via may sit on any grid node of `segs` that the line can reach straight from its pad
   * along the same copper, at least `minDist` from the pad, and where `ok` says the via fits.
   */
  via?: { d: number; cost: number; segs: { a: Pt; b: Pt }[]; minDist: number; ok: (p: Pt) => boolean }
}

export interface TreeProblem {
  starts: TreeStart[]
  /** Where the bundle ends (the guide path's last point) and the unit direction it arrives in. */
  end: Pt
  endDir: Pt
  /** Length of the fixed straight run into the end. */
  tail: number
  obstacles: RectShape[]
  /** Copper already on the layer: segments with half their width. */
  copper: { a: Pt; b: Pt; half: number }[]
  guides: Pt[][]
  width: number
  pitch: number
  clearance: number
  /** Longest square exit from a pad (its uncoupled stub). */
  maxLeg: number
  /**
   * Shortest straight between bends, and between a bend and a merge, on a run whose block carries n
   * lanes. Stage 1 cuts every corner of a branch for its whole block (the trunk for all lanes), so a
   * branch of a few lines turns in far less room than the trunk.
   */
  minRun: (n: number) => number
  /** Shortest straight ahead of a tap (the jog onto the lane and a minimum segment), for n lanes. */
  tapRun: (n: number) => number
  /** Shortest straight behind a tap, back to a bend (half a corner cut), for n lanes. */
  tapBack: (n: number) => number
  /** Shortest exit beyond the pad edge, to the lane: a minimum segment and the 45° jog. */
  exitBase: number
  /** The 45° jog onto the lane, and the longest a stub may run outside the bundle. */
  jog: number
  maxUncoupled: number
  /**
   * Fixed pins: the order the lanes must have at the end (as stage 1 lists it, index 0 rightmost looking
   * along the trunk). The planner only builds trees that deliver it. Omit to let the tree choose.
   */
  endOrder?: string[]
  bounds: { minX: number; maxX: number; minY: number; maxY: number }
  /** Where the lanes fan out from the end to their pads: no run may pass through it. */
  endZone?: { minX: number; maxX: number; minY: number; maxY: number }
  /**
   * Stage 1 on a finished tree: the key of a line it can't route, if any. The planner moves that line
   * off its join and tries again, so a plan is only returned once stage 1 accepts it.
   */
  validate?: (plan: { path: Pt[]; branches: Pt[][]; tapPoints: Record<string, Pt>; vias: Record<string, Pt> }) => string | undefined
  merge: number
  guideWeight: number
  /** Place lines nearest the end first instead of farthest first. */
  nearestFirst?: boolean
  /** Reroute in the reverse order of placement (see `TreeOptions.thorough`). */
  thorough?: boolean
  bendCost: number
  step: number
  rounds: number
}

export interface TreePlan {
  /** The order the tree delivers the lanes in at the end (index 0 rightmost, looking along the trunk). */
  order: string[]
  path: Pt[]
  branches: Pt[][]
  /** Where each line taps the tree, by connection name. */
  tapPoints: Record<string, Pt>
  /** Bends on the way to a tap, by connection name (the guides planner's L-shaped joins). */
  approach?: Record<string, Pt[]>
  /** The via each line starts from, by connection name (only lines that start from a via). */
  vias?: Record<string, Pt>
  /**
   * Same-net stubs (the guides planner), by connection name: a net with several pads away from the
   * bundle's end taps the tree at one of them, and each other pad is joined to the nearest joined pad
   * by a polyline from that pad to the new one. Stage 1 sees the lane without those pads.
   */
  joins?: Record<string, Pt[][]>
  /** Total cost of the tree, in mm-equivalents. */
  cost: number
  /** Rip-up rounds run. */
  rounds: number
  /** Guides planner only: the `maxUncoupled` (mm) the plan was made with. Wider than the bus's if the default failed and the planner retried wider. */
  maxUncoupledUsed?: number
  /**
   * The connections in the order of their end pads (set by planBundle). With fixed pins it equals
   * `order`; with free pins, wiring `order[i]` to the pad `slots[i]` is wired to gives this tree.
   */
  slots?: string[]
}

export class TreePlanError extends Error {
  constructor(
    readonly key: string,
    message: string,
    /** "order": no tree delivers the fixed pin order. */
    readonly kind: "route" | "order" = "route",
  ) {
    super(message)
  }
}

const DX = [1, 0, -1, 0]
const DY = [0, 1, 0, -1]
const opposite = (d: number) => (d + 2) % 4
const perpendicular = (a: number, b: number) => a % 2 !== b % 2
const dirIndex = (v: Pt) => (Math.abs(v.x) > Math.abs(v.y) ? (v.x > 0 ? 0 : 2) : v.y > 0 ? 1 : 3)

function axisCoords(must: number[], lo: number, hi: number, anchor: number, h: number) {
  const m = [...new Set(must.filter((v) => v >= lo - 1e-9 && v <= hi + 1e-9).map((v) => Math.round(v * 1e6) / 1e6))].sort((a, b) => a - b)
  const out = [...m]
  for (let v = anchor + Math.ceil((lo - anchor) / h - 1e-9) * h; v <= hi + 1e-9; v += h) {
    const r = Math.round(v * 1e6) / 1e6
    if (!m.some((q) => Math.abs(q - r) < 0.4 * h)) out.push(r)
  }
  return [...new Set(out)].sort((a, b) => a - b)
}

const lowerBound = (a: number[], v: number) => {
  let lo = 0
  let hi = a.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (a[mid]! < v) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** A binary min-heap of (cost, id). */
class Heap {
  private c: number[] = []
  private i: number[] = []
  get size() {
    return this.c.length
  }
  push(cost: number, id: number) {
    const c = this.c
    const ids = this.i
    let k = c.length
    c.push(cost)
    ids.push(id)
    while (k > 0) {
      const p = (k - 1) >> 1
      if (c[p]! <= cost) break
      c[k] = c[p]!
      ids[k] = ids[p]!
      k = p
    }
    c[k] = cost
    ids[k] = id
  }
  peek() {
    return this.c[0]!
  }
  pop(): [number, number] {
    const c = this.c
    const ids = this.i
    const top: [number, number] = [c[0]!, ids[0]!]
    const lc = c.pop()!
    const li = ids.pop()!
    const n = c.length
    if (n) {
      let k = 0
      for (;;) {
        let m = 2 * k + 1
        if (m >= n) break
        if (m + 1 < n && c[m + 1]! < c[m]!) m++
        if (c[m]! >= lc) break
        c[k] = c[m]!
        ids[k] = ids[m]!
        k = m
      }
      c[k] = lc
      ids[k] = li
    }
    return top
  }
}

interface Line {
  start: number
  /** Exit direction from the pad, its length, and the grid nodes from the pad to the tap node. */
  e: number
  legLen: number
  leg: number[]
  /** Which of the start's sites it leaves from (0 is the pad, unless the start leaves from vias). */
  site: number
  /** Tap node first, then every node to the end. */
  nodes: number[]
  /** How it meets the tree (see `candidate`). */
  join?: string
}


/**
 * A corner needs room for the lanes it will carry. Sized for every lane (the trunk's corners are cut for
 * all of them, and the outer lane swings out at a cut) the tree is safe for stage 1 but can be much dearer
 * where a branch has to dogleg through narrow gaps: its corners carry only the lines that join it, at
 * most the lines not yet in the tree. Plan both ways; the per-run sizing is taken only when it saves
 * enough to be worth the risk (a branch's corner that later becomes part of the trunk), and when it
 * finds no tree, or one stage 1 refuses, the all-lanes tree stands.
 */
export function planTree(P: TreeProblem): TreePlan {
  const strict = planTreeWith(P, false)
  // Planning twice doubles the time, so only a free plan (a fixed-pin plan is judged by stage 1) looks for the lean tree.
  if (P.starts.length < 3 || P.endOrder) return strict
  try {
    const lean = planTreeWith(P, true)
    if (lean.cost < strict.cost * 0.85) return lean
  } catch (err) {
    if (!(err instanceof TreePlanError)) throw err
  }
  return strict
}

function planTreeWith(P: TreeProblem, perChain: boolean): TreePlan {
  const { width: w, pitch: p, clearance: clr, step: h } = P
  const N = P.starts.length
  const alpha = 1 - Math.min(1, Math.max(0, P.merge))
  const fa = (n: number) => (n <= 0 ? 0 : Math.pow(n, alpha))
  const mc = (n: number) => fa(n + 1) - fa(n)
  const hw = (n: number) => (Math.max(1, n) - 1) * p / 2 + w / 2

  // The grid.
  const endD = dirIndex(P.endDir)
  const tailStart = { x: P.end.x - DX[endD]! * P.tail, y: P.end.y - DY[endD]! * P.tail }
  const allPts = [...P.starts.map((s) => s.pos), ...P.guides.flat(), P.end, tailStart]
  const margin = 8
  const lo = { x: Math.max(P.bounds.minX, Math.min(...allPts.map((q) => q.x)) - margin), y: Math.max(P.bounds.minY, Math.min(...allPts.map((q) => q.y)) - margin) }
  const hi = { x: Math.min(P.bounds.maxX, Math.max(...allPts.map((q) => q.x)) + margin), y: Math.min(P.bounds.maxY, Math.max(...allPts.map((q) => q.y)) + margin) }
  const xs = axisCoords(allPts.map((q) => q.x), lo.x, hi.x, P.end.x, h)
  const ys = axisCoords(allPts.map((q) => q.y), lo.y, hi.y, P.end.y, h)
  const nx = xs.length
  const ny = ys.length
  const n = nx * ny
  const at = (ix: number, iy: number) => iy * nx + ix
  const pos = (id: number): Pt => ({ x: xs[id % nx]!, y: ys[Math.floor(id / nx)]! })
  const nodeAt = (q: Pt) => {
    const ix = lowerBound(xs, q.x - 1e-6)
    const iy = lowerBound(ys, q.y - 1e-6)
    if (ix >= nx || iy >= ny || Math.abs(xs[ix]! - q.x) > 1e-6 || Math.abs(ys[iy]! - q.y) > 1e-6) return -1
    return at(ix, iy)
  }
  const nb = (id: number, d: number) => {
    const ix = (id % nx) + DX[d]!
    const iy = Math.floor(id / nx) + DY[d]!
    return ix < 0 || iy < 0 || ix >= nx || iy >= ny ? -1 : at(ix, iy)
  }
  /** Distance between two nodes in the same row or column (no objects: this is the hot path). */
  const edgeLen = (a: number, b: number) => Math.abs(xs[a % nx]! - xs[b % nx]!) + Math.abs(ys[(a / nx) | 0]! - ys[(b / nx) | 0]!)

  // Clearance field: distance from each node to the nearest obstacle or copper, capped.
  const CAP = hw(N) + clr + 1
  const room = new Float64Array(n).fill(CAP)
  const stamp = (x0: number, x1: number, y0: number, y1: number, f: (q: Pt) => number) => {
    for (let iy = lowerBound(ys, y0); iy < ny && ys[iy]! <= y1; iy++)
      for (let ix = lowerBound(xs, x0); ix < nx && xs[ix]! <= x1; ix++) {
        const id = at(ix, iy)
        const d = f({ x: xs[ix]!, y: ys[iy]! })
        if (d < room[id]!) room[id] = d
      }
  }
  for (const s of P.obstacles) {
    const r = Math.hypot(s.width, s.height) / 2 + CAP
    stamp(s.center.x - r, s.center.x + r, s.center.y - r, s.center.y + r, (q) => segShapeDist(q, q, s))
  }
  for (const c of P.copper) {
    const x0 = Math.min(c.a.x, c.b.x) - CAP - c.half
    const x1 = Math.max(c.a.x, c.b.x) + CAP + c.half
    const y0 = Math.min(c.a.y, c.b.y) - CAP - c.half
    const y1 = Math.max(c.a.y, c.b.y) + CAP + c.half
    stamp(x0, x1, y0, y1, (q) => Math.max(0, pointSegDist(q, c.a, c.b) - c.half))
  }
  const inEndZone = new Uint8Array(n)
  if (P.endZone) {
    const Z = P.endZone
    for (let iy = lowerBound(ys, Z.minY); iy < ny && ys[iy]! <= Z.maxY; iy++)
      for (let ix = lowerBound(xs, Z.minX); ix < nx && xs[ix]! <= Z.maxX; ix++) inEndZone[at(ix, iy)] = 1
  }
  const fits = (id: number, lines: number) => room[id]! >= hw(lines) + clr - 1e-9

  // Guide discount, per node and direction (both ways along an edge).
  const guideFac = new Float32Array(n * 4).fill(1)
  const guideSegs = P.guides.flatMap((g) => g.slice(0, -1).map((a, i) => [a, g[i + 1]!] as const))
  for (let id = 0; id < n; id++)
    for (const d of [0, 1]) {
      const j = nb(id, d)
      if (j < 0) continue
      const a = pos(id)
      const b = pos(j)
      const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
      const on = guideSegs.some(([g0, g1]) => {
        const along = d === 0 ? Math.abs(g0.y - g1.y) < 1e-6 : Math.abs(g0.x - g1.x) < 1e-6
        return along && pointSegDist(m, g0, g1) < 1e-6
      })
      if (on) {
        guideFac[id * 4 + d] = P.guideWeight
        guideFac[j * 4 + opposite(d)] = P.guideWeight
      }
    }

  // Starts: each pad on the grid, and how far it can run out square in each direction.
  interface Site {
    pos: Pt
    half: (e: Pt) => number
    node: number
    legFree: number[]
    /** Extra cost of starting here (a via). */
    extra: number
    via: boolean
  }
  const legFreeFrom = (s: TreeStart, home: number, at: Pt, half: (e: Pt) => number) =>
    [0, 1, 2, 3].map((d) => {
      const e = { x: DX[d]!, y: DY[d]! }
      const a = { x: at.x + e.x * half(e), y: at.y + e.y * half(e) }
      let free = 0
      for (let id = nb(home, d); id >= 0; id = nb(id, d)) {
        const q = pos(id)
        const t = dist(q, at)
        if (t > P.maxLeg + hw(N) + 1e-9) break
        const ok =
          P.obstacles.every((o, oi) => s.own.has(oi) || segShapeDist(a, q, o) - w / 2 >= clr - 1e-9) &&
          P.copper.every((c) => segSegDist(a, q, c.a, c.b) - c.half - w / 2 >= clr - 1e-9)
        if (!ok) break
        free = t
      }
      return free
    })
  const sites: Site[][] = P.starts.map((s) => {
    if (!s.via) {
      const id = nodeAt(s.pos)
      if (id < 0) throw new TreePlanError(s.key, `pad ${s.key} isn't on the planning grid`)
      return [{ pos: s.pos, half: s.half, node: id, legFree: legFreeFrom(s, id, s.pos, s.half), extra: 0, via: false }]
    }
    // A via on the line's own copper: a grid node on it, straight from the pad along that copper,
    // clear of everything on the bundle layer and wherever the caller says it fits.
    const V = s.via
    const onCopper = (q: Pt) => V.segs.some((g) => pointSegDist(q, g.a, g.b) < 1e-3)
    const out: Site[] = []
    const half = () => V.d / 2
    for (let id = 0; id < n; id++) {
      const q = pos(id)
      const aligned = Math.abs(q.x - s.pos.x) < 1e-6 || Math.abs(q.y - s.pos.y) < 1e-6
      const len = dist(q, s.pos)
      if (!aligned || len < V.minDist - 1e-9 || room[id]! < V.d / 2 + clr - 1e-9 || !onCopper(q)) continue
      let covered = true
      for (let t = 0.2; t < len && covered; t += 0.2) covered = onCopper({ x: s.pos.x + ((q.x - s.pos.x) * t) / len, y: s.pos.y + ((q.y - s.pos.y) * t) / len })
      if (!covered || !V.ok(q)) continue
      out.push({ pos: q, half, node: id, legFree: legFreeFrom(s, id, q, half), extra: V.cost, via: true })
    }
    if (!out.length) throw new TreePlanError(s.key, `no place on the copper of ${s.key} for a via`)
    return out
  })

  // The tree.
  const next = new Int32Array(n).fill(-1)
  const flow = new Int32Array(n)
  const pinned = new Uint8Array(n)
  const root = nodeAt(P.end)
  const tailNode = nodeAt(tailStart)
  if (root < 0 || tailNode < 0) throw new TreePlanError("end", "the bundle's end isn't on the planning grid")
  for (let id = tailNode; id !== root; ) {
    const j = nb(id, endD)
    if (j < 0) throw new TreePlanError("end", "the bundle's end runs off the board")
    next[id] = j
    pinned[id] = 1
    id = j
  }
  pinned[root] = 1
  /** Every node on the tree. */
  const treeSet = new Set<number>([root])
  for (let id = tailNode; id !== root; id = next[id]!) treeSet.add(id)
  const inTree = (id: number) => id === root || next[id]! >= 0
  const outDir = (id: number) => {
    if (id === root) return endD
    const k = next[id]! - id
    return k === 1 ? 0 : k === nx ? 1 : k === -1 ? 2 : 3
  }

  const lines: (Line | undefined)[] = P.starts.map(() => undefined)
  /** Back to the bare tail, for another attempt. */
  const reset = () => {
    for (const L of lines) if (L) remove(L)
    partners.clear()
    evictions.fill(0)
    for (const r of refused) r.clear()
  }
  const evictions = new Int32Array(N)
  /** Joins stage 1 refused, per line: not offered again in this attempt. */
  const refused: Set<string>[] = P.starts.map(() => new Set())
  /** Reroutes left while the order is enforced: an attempt that can't untangle soon gives way to the next. */
  let budget = Infinity

  // Per-search views of the tree, rebuilt after every change.
  let treeNodes: number[] = []
  const kids = new Map<number, number[]>()
  const bend = new Uint8Array(n)
  const behind = new Float64Array(n)
  const backToBend = new Float64Array(n)
  const ahead = new Float64Array(n)
  const follow = new Float64Array(n)
  const accepts = new Uint8Array(n)
  const band = new Int8Array(n)
  const blocked = new Uint8Array(n)
  const tapAt = new Uint8Array(n)
  /** Per node: the lanes its branch's block will carry with one more line through it, and whether every straight of that branch is long enough for them. */
  const blockAfter = new Int32Array(n)
  const chainOK = new Uint8Array(n)
  const trunk = new Uint8Array(n)
  const chainIsTrunk = (id: number) => trunk[id] === 1

  const rebuild = () => {
    for (const id of treeNodes) {
      bend[id] = 0
      tapAt[id] = 0
    }
    band.fill(-1)
    blocked.fill(0)
    treeNodes = [...treeSet].sort((a, b) => a - b)
    kids.clear()
    for (const id of treeNodes) if (id !== root) (kids.get(next[id]!) ?? kids.set(next[id]!, []).get(next[id]!)!).push(id)
    const collinearKid = (id: number) => (kids.get(id) ?? []).find((c) => outDir(c) === outDir(id))
    for (const id of treeNodes) bend[id] = (kids.get(id)?.length ?? 0) > 0 && collinearKid(id) === undefined ? 1 : 0
    // Straight distance behind (collinear children) and ahead (to the next bend or the end).
    for (const id of treeNodes) {
      let b = 0
      let first = id
      for (let c = collinearKid(id), cur = id; c !== undefined; cur = c, c = collinearKid(c)) {
        b += edgeLen(c, cur)
        first = c
      }
      behind[id] = b
      // Back to a bend (a corner cut), or clear back to where the run starts.
      backToBend[id] = bend[first] ? b : Infinity
      let a = 0
      for (let cur = id; cur !== root; ) {
        const j = next[cur]!
        a += edgeLen(cur, j)
        if (j === root || bend[j] || outDir(j) !== outDir(cur)) break
        cur = j
      }
      ahead[id] = id === root ? 0 : a
    }
    // Branches as stage 1 takes them (see chains): the trunk's block is every lane; a branch's is the
    // lines it carries where it merges, one more with a newcomer.
    {
      const taps = new Set<number>()
      for (const L of lines) if (L) taps.add(L.nodes[0]!)
      const walk = (top: number, size: (last: number) => number, mergeAt: number | undefined) => {
        const pts = [top]
        const others: number[] = []
        for (let cur = top; ; ) {
          const kk = kids.get(cur) ?? []
          if (!kk.length) break
          const main = kk.find((c) => outDir(c) === outDir(cur)) ?? kk.reduce((m, c) => (flow[c]! > flow[m]! || (flow[c] === flow[m] && c < m) ? c : m))
          for (const c of kk) if (c !== main) others.push(c)
          pts.push(main)
          cur = main
        }
        const m = size(top)
        const poly = removeCollinear([...pts.map(pos).reverse(), ...(mergeAt !== undefined ? [pos(mergeAt)] : [])])
        let shortest = Infinity
        for (let i = 0; i + 1 < poly.length; i++) shortest = Math.min(shortest, dist(poly[i]!, poly[i + 1]!))
        let ok = poly.length < 3 || shortest >= P.minRun(m) - 1e-9 ? 1 : 0
        // Its merges and taps must stay clear of its bends for the bigger block too.
        for (const id of pts) {
          if (!ok || id === root) break
          const side = (kids.get(id) ?? []).some((c) => outDir(c) !== outDir(id))
          if (!bend[id] && side && (behind[id]! < P.minRun(m) - 1e-9 || ahead[id]! < P.minRun(m) - 1e-9)) ok = 0
          if (!bend[id] && taps.has(id) && (ahead[id]! < P.tapRun(m) - 1e-9 || backToBend[id]! < P.tapBack(m) - 1e-9)) ok = 0
        }
        for (const id of pts) {
          trunk[id] = mergeAt === undefined ? 1 : 0
          blockAfter[id] = m
          chainOK[id] = ok
        }
        return others
      }
      const queue = walk(root, () => N, undefined)
      while (queue.length) {
        const c = queue.shift()!
        queue.push(...walk(c, (top) => Math.min(N, flow[top]! + 1), next[c]!))
      }
    }
    // The cost of one more line from a node to the end, and whether every run on the way has room for it.
    const done = new Uint8Array(n)
    const visit = (id: number) => {
      if (done[id]) return
      if (id === root) {
        follow[id] = 0
        accepts[id] = 1
        done[id] = 1
        return
      }
      const j = next[id]!
      visit(j)
      const turn = j !== root && outDir(j) !== outDir(id)
      follow[id] = follow[j]! + (edgeLen(id, j) * guideFac[id * 4 + outDir(id)]! + (turn ? P.bendCost : 0)) * mc(flow[id]!)
      accepts[id] = accepts[j]! && (pinned[id] || (fits(id, flow[id]! + 1) && chainOK[id])) ? 1 : 0
      done[id] = 1
    }
    for (const id of treeNodes) visit(id)
    // Bands beside the tree: a node there may only be crossed heading straight for the tree.
    for (const id of treeNodes) {
      const bw = (Math.max(1, flow[id]!) - 1) * p / 2 + p
      const axes = new Set([outDir(id) % 2])
      for (const c of kids.get(id) ?? []) axes.add(outDir(c) % 2)
      for (const ax of axes)
        for (const d of [ax === 0 ? 1 : 0, ax === 0 ? 3 : 2]) {
          for (let z = nb(id, d); z >= 0 && edgeLen(z, id) < bw - 1e-9; z = nb(z, d)) {
            if (inTree(z)) break
            const toward = opposite(d)
            band[z] = band[z] === -1 || band[z] === toward ? toward : 4
          }
        }
    }
    // Other lines' square exits: no crossing, no crowding.
    for (const L of lines) {
      if (!L) continue
      tapAt[L.nodes[0]!] = 1
      for (const id of L.leg) {
        blocked[id] = 1
        for (const d of [0, 1, 2, 3]) {
          if (!perpendicular(d, L.e)) continue
          for (let z = nb(id, d); z >= 0 && edgeLen(z, id) < p - 1e-9; z = nb(z, d)) blocked[z] = 1
        }
      }
    }
  }

  const add = (L: Line) => {
    for (let i = 0; i < L.nodes.length; i++) {
      const id = L.nodes[i]!
      if (i < L.nodes.length - 1 && !inTree(id)) {
        next[id] = L.nodes[i + 1]!
        treeSet.add(id)
      }
      flow[id] = flow[id]! + 1
    }
    lines[L.start] = L
  }
  const remove = (L: Line) => {
    for (const id of L.nodes) flow[id] = flow[id]! - 1
    for (const id of L.nodes)
      if (flow[id] === 0 && !pinned[id]) {
        next[id] = -1
        treeSet.delete(id)
      }
    lines[L.start] = undefined
  }

  /** Fixed pins are enforced once the tree is built (building freely first avoids painting into corners). */
  let enforce = false
  const rank = new Map((P.endOrder ?? []).map((k, i) => [k, i]))
  /** For each line, the lines it is delivered the wrong way round with. */
  const inversions = (order: string[]) => {
    const inv = new Map<string, Set<string>>(order.map((k) => [k, new Set<string>()]))
    for (let i = 0; i < order.length; i++)
      for (let j = i + 1; j < order.length; j++)
        if (rank.get(order[i]!)! > rank.get(order[j]!)!) {
          inv.get(order[i]!)!.add(order[j]!)
          inv.get(order[j]!)!.add(order[i]!)
        }
    return inv
  }
  /** The lines a line out of order was inverted with, when it was taken out. */
  const partners = new Map<number, number[]>()

  /**
   * The tree as stage 1 will see it: from the end, follow the straight-on child (else the busiest);
   * every other child starts a branch that ends on its parent.
   */
  const chains = () => {
    const ks = new Map<number, number[]>()
    for (const id of treeSet) if (id !== root) (ks.get(next[id]!) ?? ks.set(next[id]!, []).get(next[id]!)!).push(id)
    const chainFrom = (top: number) => {
      const pts = [top]
      const others: number[] = []
      for (let cur = top; ; ) {
        const kk = ks.get(cur) ?? []
        if (!kk.length) break
        const main = kk.find((c) => outDir(c) === outDir(cur)) ?? kk.reduce((m, c) => (flow[c]! > flow[m]! || (flow[c] === flow[m] && c < m) ? c : m))
        for (const c of kk) if (c !== main) others.push(c)
        pts.push(main)
        cur = main
      }
      return { pts, others }
    }
    const trunk = chainFrom(root)
    const path = removeCollinear(trunk.pts.map(pos).reverse())
    const branches: Pt[][] = []
    const queue = trunk.others.sort((a, b) => a - b).map((c) => ({ c, at: next[c]! }))
    while (queue.length) {
      const { c, at: m } = queue.shift()!
      const ch = chainFrom(c)
      branches.push(removeCollinear([...ch.pts.map(pos).reverse(), pos(m)]))
      for (const o of ch.others.sort((a, b) => a - b)) queue.push({ c: o, at: next[o]! })
    }
    return { path, branches }
  }

  /**
   * Predict stage 1 on the current tree: the lane order, and each placed line's exit and stub at its
   * exact lane offset. Returns the first line that's out of place (order) or whose tap doesn't work.
   */
  const evaluate = (focus?: number, ignore?: Set<number>, broken?: Set<number>) => {
    const { path, branches } = chains()
    const nodeLines = [path, ...branches]
    const tp = treeParents(nodeLines)
    const placed = lines.filter((L): L is Line => !!L)
    if ("error" in tp) return { order: [] as string[], bad: placed[0]?.start, reason: "tree" as const }
    const taps: { key: string; node: number; s: number; lat: number }[] = []
    const where = new Map<number, ReturnType<typeof locateTap>>()
    for (const L of placed) {
      const st = P.starts[L.start]!
      const pl = locateTap(nodeLines, sites[L.start]![L.site]!.pos, pos(L.nodes[0]!))
      if (!pl) return { order: [], bad: L.start, reason: "tap" as const }
      where.set(L.start, pl)
      taps.push({ key: st.key, node: pl.node, s: pl.s, lat: pl.lat })
    }
    const orders = nodeOrders(nodeLines, tp.parents, taps)
    const order = orders[0]!
    if (enforce && P.endOrder && !broken) {
      // Pairs of lines the tree delivers the wrong way round.
      const inv = inversions(order)
      if (focus !== undefined) {
        if ((inv.get(P.starts[focus]!.key)?.size ?? 0) > 0) return { order, bad: focus, reason: "order" as const }
      } else {
        let worst: string | undefined
        for (const [k, ps] of inv) if (ps.size && (!worst || ps.size > inv.get(worst)!.size)) worst = k
        if (worst !== undefined) {
          const bad = P.starts.findIndex((st) => st.key === worst)
          partners.set(bad, [...inv.get(worst)!].map((k) => P.starts.findIndex((st) => st.key === k)))
          return { order, bad, reason: "order" as const }
        }
      }
    }
    // Exact taps: square exit to the lane line, then the jog; the stub within maxUncoupled. With a
    // focus, it goes first, and the others count too (a newcomer shifts their lanes), bar `ignore`.
    const check = focus !== undefined ? [...placed.filter((x) => x.start === focus), ...placed.filter((x) => x.start !== focus && !ignore?.has(x.start))] : placed
    for (const L of check) {
      const st = P.starts[L.start]!
      const pl = where.get(L.start)!
      const o = orders[pl.node]!
      const d = (o.indexOf(st.key) - (o.length - 1) / 2) * p
      const qLat = pl.lat - d
      const half = sites[L.start]![L.site]!.half({ x: DX[L.e]!, y: DY[L.e]! })
      const stub = Math.abs(qLat) - P.jog + P.jog * Math.SQRT2
      if (qLat * pl.lat <= 0 || Math.abs(qLat) < half + P.exitBase - 1e-9 || stub > P.maxUncoupled + 1e-9) {
        if (broken) broken.add(L.start)
        else return { order, bad: L.start, reason: "tap" as const }
      }
    }
    return { order, bad: undefined, reason: undefined }
  }

  // Dijkstra over (node, heading, ready), from the pad's exits to the tree. After a turn (or an exit)
  // a line must run straight for minRun before it may turn or join, so that run is taken as one jump:
  // "fresh" states (slot 0) mark where a jump starts, "ready" states (slot 1) where it lands.
  const S = 2
  const best = new Float64Array(n * 4 * S).fill(Infinity)
  const prev = new Int32Array(n * 4 * S)
  const touched: number[] = []
  const sid = (id: number, d: number, b: number) => (id * 4 + d) * S + b

  /**
   * A new run's straights are sized for the block it may grow into: the whole bundle first, as many
   * lines as fit where it is, down to its own line alone (it then takes only what its straights allow).
   */
  let runFor = 0
  /** The lanes a corner of the run being routed must have room for. */
  let cornerLanes = 1
  const sizes = [...new Set([N, Math.ceil(N / 2), Math.ceil(N / 4), Math.ceil(N / 8), 1])].filter((k) => k >= 1)
  const route = (si: number): Line | undefined => {
    // Stage 1 cuts every corner of the trunk for all its lanes, and the outer lane swings out at a cut,
    // so a corner needs the room for them (a free plan that turns closer to an obstacle than that is a
    // tree stage 1 refuses, whatever the pins). Look for a way whose corners have it, then for any way.
    // Only the lanes a corner will carry count (see planTree), not the whole bundle.
    // A new run's corners carry its own line and whatever joins it later, at most the lines not yet in
    // the tree (the first line, which becomes the trunk, needs all N lanes; the last one, only its own).
    const unplaced = lines.reduce((c, L, i) => c + (i !== si && !L ? 1 : 0), 0)
    const carried = perChain ? Math.min(N, 1 + unplaced) : N
    for (const lanes of carried > 1 ? [carried, 1] : [1]) {
      cornerLanes = lanes
      for (const k of sizes) {
        runFor = P.minRun(k)
        const L = routeSized(si)
        if (L) return L
      }
    }
    return undefined
  }
  const routeSized = (si: number): Line | undefined => {
    if (enforce && --budget < 0) throw new TreePlanError(P.starts[si]!.key, "ran out of reroutes fitting the tree to the pins", "order")
    rebuild()
    rejected.order = rejected.tap = rejected.tree = 0
    // Taps already broken stay someone else's problem; a candidate mustn't break any others.
    const broken = new Set<number>()
    evaluate(undefined, undefined, broken)
    for (const t of touched) best[t] = Infinity
    touched.length = 0
    const heap = new Heap()
    const legs = new Map<number, { e: number; len: number; leg: number[]; site: number }>()
    let found: { cost: number; line: Line } | undefined
    const tailFrom = (z: number) => {
      const tail: number[] = []
      for (let x = z; ; x = next[x]!) {
        tail.push(x)
        if (x === root) break
      }
      return tail
    }
    /**
     * Candidates wait in cost order; one is checked (stage 1 would accept it: the order fits the pins,
     * its tap works) only once the search can't find anything cheaper. So only the cheapest few get the
     * full check, not every improvement.
     */
    const cands = new Heap()
    const pending: { L: Line; key: string }[] = []
    /**
     * Where a newcomer lands in the order depends only on how it meets the tree (the node, the way in,
     * its exit and first heading), not on its route before that: once one such join is out of order,
     * the rest are too.
     */
    const outOfOrder = new Set<string>()
    const candidate = (cost: number, L: Line, key: string) => {
      if (refused[si]!.has(key)) return
      L.join = key
      pending.push({ L, key })
      cands.push(cost, pending.length - 1)
    }
    const settleUpTo = (g: number) => {
      while (!found && cands.size && cands.peek() <= g + 1e-9) {
        const [cost, k] = cands.pop()
        const { L, key } = pending[k]!
        if (outOfOrder.has(key)) {
          rejected.order++
          continue
        }
        add(L)
        const ev = evaluate(si, broken)
        remove(L)
        if (ev.bad === undefined) found = { cost, line: L }
        else {
          rejected[ev.reason ?? "tap"]++
          if (ev.reason === "order") outOfOrder.add(key)
        }
      }
    }
    /** The nodes up to a state: each state follows its predecessor straight along its heading. */
    const bodyTo = (state: number) => {
      const chain: number[] = []
      for (let x = state; x >= 0; x = prev[x]!) chain.push(x)
      chain.reverse()
      const first = chain[0]!
      const body = [Math.floor(first / S / 4)]
      for (let i = 1; i < chain.length; i++) {
        const to = Math.floor(chain[i]! / S / 4)
        const d = Math.floor(chain[i]! / S) % 4
        for (let x = body[body.length - 1]!; x !== to; ) body.push((x = nb(x, d)))
      }
      return { first, body }
    }
    /** A join at z, reached from `state` straight along d (passing every node in between). */
    const offer = (cost: number, state: number, d: number, z: number) => {
      const { first, body } = bodyTo(state)
      for (let x = body[body.length - 1]!; nb(x, d) !== z; ) body.push((x = nb(x, d)))
      const lg = legs.get(first)!
      candidate(cost, { start: si, site: lg.site, e: lg.e, legLen: lg.len, leg: lg.leg, nodes: [...body, ...tailFrom(z)] }, `${lg.site},${z},${d},${lg.e},${Math.floor(first / S) % 4}`)
    }
    /**
     * Whether every straight of the run up to a state and on to z is long enough for m lanes. The last
     * carries on into the tree, so it counts only when it ends at a merge (`last`).
     */
    const straightsFit = (state: number, m: number, z: number, last = false) => {
      if (P.minRun(m) <= runFor + 1e-9 && !last) return true
      const { body } = bodyTo(state)
      const poly = removeCollinear([...body.map(pos), pos(z)])
      for (let i = 0; i + (last ? 1 : 2) < poly.length; i++) if (dist(poly[i]!, poly[i + 1]!) < P.minRun(m) - 1e-9) return false
      return true
    }
    /** Meet the tree at z square, on a straight, away from its bends; or carry on straight into the start of a run. */
    const join = (cost: number, state: number, d: number, z: number) => {
      if (z === root || !accepts[z]) return
      const o = outDir(z)
      if (o === d) {
        // Straight into the start of a run, or into a lone bend (whose line then merges here).
        const ks = kids.get(z) ?? []
        if (ks.length > 1 || (ks.length === 1 && (tapAt[z] || ahead[z]! < P.minRun(blockAfter[z]!) - 1e-9))) return
        // The newcomer carries this branch on upstream: its own straights join its block.
        if (!straightsFit(state, blockAfter[z]!, z, ks.length === 1)) return
        offer(cost + follow[z]!, state, d, z)
      } else if (perpendicular(o, d)) {
        const need = P.minRun(blockAfter[z]!)
        // Onto the loose end of a run: the newcomer turns there, a corner of its block.
        if (!(kids.get(z) ?? []).length) {
          if (tapAt[z] || ahead[z]! < need - 1e-9 || !straightsFit(state, blockAfter[z]!, z)) return
          return offer(cost + P.bendCost + follow[z]!, state, d, z)
        }
        if (bend[z] || tapAt[z] || behind[z]! < need - 1e-9 || ahead[z]! < need - 1e-9) return
        offer(cost + P.bendCost + follow[z]!, state, d, z)
      }
    }
    const free = (z: number, d: number) => !blocked[z] && !inEndZone[z] && band[z] !== 4 && !(band[z]! >= 0 && band[z] !== d) && fits(z, 1)
    const relax = (ns: number, cost: number, from: number) => {
      if (cost >= best[ns]! - 1e-12) return
      if (best[ns] === Infinity) touched.push(ns)
      best[ns] = cost
      prev[ns] = from
      heap.push(cost, ns)
    }
    /**
     * Run straight from `from` (a fresh or ready state at node id) along d for minRun, then land ready.
     * Nothing may turn or join on the way; the first step is a turn when `turn` is set (it can't join).
     */
    const jump = (from: number, id: number, d: number, g: number, turn: boolean) => {
      if (turn && !fits(id, cornerLanes)) return
      let cost = g + (turn ? P.bendCost : 0)
      let run = 0
      for (let x = id, step = 0; ; step++) {
        const z = nb(x, d)
        if (z < 0) return
        const L = edgeLen(x, z)
        cost += L * guideFac[x * 4 + d]!
        run += L
        if (inTree(z)) {
          if (!(turn && step === 0) && run >= runFor - 1e-9) join(cost, from, d, z)
          return
        }
        if (!free(z, d)) return
        if (run >= runFor - 1e-9) return relax(sid(z, d, 1), cost, from)
        x = z
      }
    }

    sites[si]!.forEach((site, sk) => {
    const home = site.node
    // A via sits on no run, no exit and nothing's band.
    if (site.via && (inTree(home) || blocked[home] || band[home] !== -1 || inEndZone[home])) return
    for (let e = 0; e < 4; e++) {
      const ev = { x: DX[e]!, y: DY[e]! }
      const half = site.half(ev)
      const leg: number[] = [home]
      for (let z = nb(home, e); z >= 0; z = nb(z, e)) {
        const t = dist(pos(z), site.pos)
        if (t > site.legFree[e]! + 1e-9 || blocked[z] || (inEndZone[z] && !inTree(z))) break
        // The shortest exit any lane could use; the exact one is checked once the tree is known.
        const minExit = half + P.exitBase
        if (inTree(z)) {
          const o = outDir(z)
          if (z !== root && perpendicular(o, e) && !bend[z] && !tapAt[z] && ahead[z]! >= P.tapRun(blockAfter[z]!) - 1e-9 && backToBend[z]! >= P.tapBack(blockAfter[z]!) - 1e-9 && accepts[z] && t >= minExit - 1e-9)
            candidate(t + site.extra + follow[z]!, { start: si, site: sk, e, legLen: t, leg: [...leg], nodes: tailFrom(z) }, `tap ${sk},${z},${e}`)
          break
        }
        if (band[z]! >= 0 && band[z] !== e) break
        if (t >= minExit - 1e-9 && t <= P.maxLeg + 1e-9 && band[z] === -1 && fits(z, 1))
          for (const hd of [(e + 1) % 4, (e + 3) % 4]) {
            const st = sid(z, hd, 0)
            if (t + site.extra < best[st]!) {
              if (best[st] === Infinity) touched.push(st)
              best[st] = t + site.extra
              prev[st] = -1
              legs.set(st, { e, len: t, leg: [...leg], site: sk })
              jump(st, z, hd, t + site.extra, false)
            }
          }
        leg.push(z)
      }
    }
    })

    while (heap.size) {
      const [g, st] = heap.pop()
      if (g > best[st]! + 1e-12) continue
      settleUpTo(g)
      if (found) break
      const hd = Math.floor(st / S) % 4
      const id = Math.floor(st / S / 4)
      for (let d = 0; d < 4; d++) {
        if (d === opposite(hd)) continue
        if (d !== hd) {
          jump(st, id, d, g, true)
          continue
        }
        const z = nb(id, d)
        if (z < 0) continue
        const cost = g + edgeLen(id, z) * guideFac[id * 4 + d]!
        if (inTree(z)) join(cost, st, d, z)
        else if (free(z, d)) relax(sid(z, d, 1), cost, st)
      }
    }
    settleUpTo(Infinity)
    return found?.line
  }
  const rejected = { order: 0, tap: 0, tree: 0 }

  /**
   * Taking a line out can leave another line's merge or tap on a bend, or too close to one. Find the
   * first such node and the lines to move off it: those through its side branches, else its tap.
   */
  const firstConflict = (): number[] | undefined => {
    rebuild()
    for (const id of treeNodes) {
      const ks = kids.get(id) ?? []
      const side = ks.filter((c) => outDir(c) !== outDir(id))
      // Sized for the block as it stands (blockAfter counts one more line on a branch).
      const m = id === root ? N : Math.max(1, blockAfter[id]! - (chainIsTrunk(id) ? 0 : 1))
      const bad = bend[id]
        ? ks.length > 1 || tapAt[id]
        : (side.length > 0 && (behind[id]! < P.minRun(m) - 1e-9 || ahead[id]! < P.minRun(m) - 1e-9)) || (tapAt[id] && id !== root && (ahead[id]! < P.tapRun(m) - 1e-9 || backToBend[id]! < P.tapBack(m) - 1e-9))
      if (!bad) continue
      const through = (L: Line) => (side.length ? side.some((c) => L.nodes.includes(c)) && !(bend[id] && ks.length > 1 && L.nodes.includes(ks.reduce((m, c) => (flow[c]! > flow[m]! ? c : m)))) : L.nodes[0] === id)
      const out = lines.filter((L): L is Line => !!L && through(L)).map((L) => L.start)
      if (out.length) return out
    }
    return undefined
  }
  /** A line stage 1 wouldn't accept on the current tree: out of order, or a tap that doesn't fit. */
  const badLine = (): number[] | undefined => {
    const ev = evaluate()
    return ev.bad === undefined ? undefined : [ev.bad]
  }
  const noRoute = (si: number) => {
    const key = P.starts[si]!.key
    if (rejected.order > 0 && P.endOrder) {
      const i = P.endOrder.indexOf(key)
      const nbrs = [P.endOrder[i - 1], P.endOrder[i + 1]].filter(Boolean).join(" and ")
      return new TreePlanError(key, `no tree brings ${key} to its place at the end${nbrs ? `, between ${nbrs}` : ""}, with the other lines in theirs`, "order")
    }
    return new TreePlanError(key, `no way from pad ${key} into the bundle`)
  }
  const settle = (pending: number[]) => {
    for (let guard = 0; guard < 8 * N; guard++) {
      const out = firstConflict() ?? badLine()
      if (out) {
        for (const si of out) if (enforce && ++evictions[si]! > 4) throw new TreePlanError(P.starts[si]!.key, `line ${P.starts[si]!.key} keeps being pushed out of order`, "order")
        for (const si of out) {
          remove(lines[si]!)
          pending.push(si)
        }
        continue
      }
      if (!pending.length) return
      const later: number[] = []
      for (const si of pending) {
        if (lines[si]) continue
        let L = route(si)
        // Out of order with nowhere to go: lift the lines in its way, place it, then them (nearest pin
        // first). First the lines it was inverted with; then every line whose pin lies between them.
        const rk = (x: number) => rank.get(P.starts[x]!.key)!
        for (let level = 0; !L && enforce && rejected.order > 0 && level < 2; level++) {
          const ps = (partners.get(si) ?? []).filter((x) => lines[x])
          let lift = ps
          if (level === 1) {
            const span = [si, ...(partners.get(si) ?? [])].map(rk)
            const lo = Math.min(...span) - 1
            const hi = Math.max(...span) + 1
            lift = lines.filter((x): x is Line => !!x && rk(x.start) >= lo && rk(x.start) <= hi).map((x) => x.start)
          }
          if (!lift.length) continue
          for (const x of lift) remove(lines[x]!)
          later.push(...lift)
          L = route(si)
        }
        later.sort((a, b) => Math.abs(rank.get(P.starts[a]!.key)! - rank.get(P.starts[si]!.key)!) - Math.abs(rank.get(P.starts[b]!.key)! - rank.get(P.starts[si]!.key)!))
        if (!L) throw noRoute(si)
        add(L)
      }
      pending = later
    }
    throw new TreePlanError("tree", "the tree wouldn't settle: lines keep pushing each other off their merges", enforce ? "order" : "route")
  }

  /** The current tree as stage 1 takes it. */
  const current = () => {
    const tapPoints: Record<string, Pt> = {}
    for (const L of lines) if (L) tapPoints[P.starts[L.start]!.key] = pos(L.nodes[0]!)
    return { ...chains(), tapPoints, vias: viasOf() }
  }
  const viasOf = () => {
    const vias: Record<string, Pt> = {}
    for (const L of lines) if (L && sites[L.start]![L.site]!.via) vias[P.starts[L.start]!.key] = sites[L.start]![L.site]!.pos
    return vias
  }
  /** Hand the settled tree to stage 1; move each line it refuses off that join, and settle again. */
  const validate = () => {
    if (!P.validate) return
    for (let tries = 0; ; tries++) {
      const key = P.validate(current())
      if (key === undefined) return
      const si = P.starts.findIndex((st) => st.key === key)
      const L = si >= 0 ? lines[si] : undefined
      if (!L || tries > 3 * N) throw new TreePlanError(key, `stage 1 can't route line ${key} on any tree found`)
      if (L.join) refused[si]!.add(L.join)
      remove(L)
      budget += 2
      settle([si])
    }
  }

  /** Route every line in this sequence, then rip up and reroute until the tree settles. */
  let rounds = 0
  const build = (sequence: number[]) => {
    for (const si of sequence) {
      const L = route(si)
      if (!L) throw noRoute(si)
      add(L)
      settle([])
    }
    for (rounds = 0; rounds < P.rounds; rounds++) {
      let changed = false
      // Thorough: rip up and reroute in the reverse order of the build, so the lines placed last, which
      // had to take whatever way in was left, get the first chance at a better one.
      for (const si of P.thorough ? [...sequence].reverse() : sequence) {
        const old = lines[si]!
        const before = lines.map((L) => L && L.nodes.join(",") + "|" + L.leg.join(","))
        remove(old)
        settle([si])
        if (lines.some((L, i) => (L && L.nodes.join(",") + "|" + L.leg.join(",")) !== before[i])) changed = true
      }
      if (!changed) break
    }
  }
  const farthestFirst = P.starts.map((_, i) => i).sort((a, b) => {
    const m = (i: number) => Math.abs(P.starts[i]!.pos.x - P.end.x) + Math.abs(P.starts[i]!.pos.y - P.end.y)
    // Ties by position, not by index: the plan mustn't depend on how the pins happen to be wired.
    return (P.nearestFirst ? m(a) - m(b) : m(b) - m(a)) || P.starts[a]!.pos.x - P.starts[b]!.pos.x || P.starts[a]!.pos.y - P.starts[b]!.pos.y
  })
  // A: build freely (farthest first), then hold the tree to the pins: reroute lines it delivers out of
  // order until none are. B, C: if that can't be untangled, build again holding the order from the
  // start, placing lines in pin order (each lands at the edge of the lines already placed), then the
  // reverse. The first to succeed wins.
  // Fixed pins: first build freely (farthest first); if that tree already delivers the pins' order,
  // done. Otherwise build again holding the order from the start, placing lines in pin order (each
  // lands at the edge of the lines already placed), then in reverse. Last, go back to the free tree
  // and reroute the lines it delivers out of order until none are. The first to succeed wins; each
  // has a budget of reroutes, so one that can't untangle gives way quickly.
  type Attempt = { enforce: boolean; sequence: number[]; repair: number; reuse?: boolean }
  const attempts: Attempt[] = [{ enforce: false, sequence: farthestFirst, repair: P.endOrder ? 0 : Infinity }]
  if (P.endOrder) {
    const byPin = [...P.endOrder].map((k) => P.starts.findIndex((st) => st.key === k)).filter((i) => i >= 0)
    attempts.push(
      { enforce: true, sequence: byPin, repair: 3 * N },
      { enforce: true, sequence: [...byPin].reverse(), repair: 3 * N },
      { enforce: false, sequence: farthestFirst, repair: 3 * N, reuse: true },
    )
  }
  let freeTree: { lines: Line[]; rounds: number; order: string[] } | undefined
  let lastError: unknown
  let ok = false
  for (const a of attempts) {
    reset()
    enforce = a.enforce
    budget = 6 * N
    try {
      if (a.reuse && freeTree) {
        for (const L of freeTree.lines) add(L)
        rounds = freeTree.rounds
      } else {
        build(a.sequence)
        if (!a.enforce) freeTree = { lines: lines.filter((L): L is Line => !!L), rounds, order: evaluate().order }
      }
      budget = a.repair
      enforce = !!P.endOrder
      settle([])
      validate()
      ok = true
      break
    } catch (err) {
      if (!(err instanceof TreePlanError)) throw err
      // Keep the most telling error: a line with no place beats running out of reroutes.
      if (!lastError || !err.message.startsWith("ran out")) lastError = err
      // Only order trouble is worth another attempt; a pad that can't reach the tree can't anyway.
      // Once the free tree is built every pad can reach it, so later failures are all order trouble.
      if (err.kind !== "order" && !(freeTree && P.endOrder)) break
    }
  }
  if (!ok) {
    const err = lastError as TreePlanError
    if (!freeTree || !P.endOrder) throw err
    // Every line routes with free pins: say what goes wrong with these, and what free pins would give.
    const named = err.kind === "order" && !err.message.startsWith("ran out")
    const why = named ? err.message : `no tree brings every line to its pin in order (${err.key} found no place that keeps it)`
    throw new TreePlanError(err.key, `${why}; with free pins the tree delivers ${freeTree.order.join(", ")} (index 0 at the trunk's right)`, "order")
  }

  // Cost of the final tree.
  rebuild()
  let cost = 0
  for (const id of treeNodes) {
    if (id === root || flow[id]! === 0) continue
    const j = next[id]!
    const turn = j !== root && outDir(j) !== outDir(id)
    cost += (edgeLen(id, j) * guideFac[id * 4 + outDir(id)]! + (turn ? P.bendCost : 0)) * fa(flow[id]!)
  }
  for (const L of lines) cost += L!.legLen + sites[L!.start]![L!.site]!.extra

  const { path, branches } = chains()
  const final = evaluate()
  if (final.bad !== undefined) throw new TreePlanError(P.starts[final.bad]!.key, `the tree wouldn't settle: line ${P.starts[final.bad]!.key} has no valid ${final.reason === "order" ? "place in the order" : "tap"}`, final.reason === "order" ? "order" : "route")
  const tapPoints: Record<string, Pt> = {}
  for (const L of lines) tapPoints[P.starts[L!.start]!.key] = pos(L!.nodes[0]!)
  const vias = viasOf()
  return { order: final.order, path, branches, tapPoints, ...(Object.keys(vias).length ? { vias } : {}), cost, rounds }
}

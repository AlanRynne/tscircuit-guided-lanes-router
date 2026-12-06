import { type Pt, type RectShape, dist, pointSegDist, removeCollinear, segSegDist, segShapeDist } from "./geometry"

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
  /** Shortest straight between bends, and between a bend and a merge. */
  minRun: number
  /** Shortest straight ahead of a tap: the jog onto the lane and a minimum segment. */
  tapRun: number
  /** Shortest straight behind a tap, back to a bend (half a corner cut). */
  tapBack: number
  /** Shortest exit beyond the pad edge for a lone line (more for each line already there). */
  exitBase: number
  bounds: { minX: number; maxX: number; minY: number; maxY: number }
  merge: number
  guideWeight: number
  bendCost: number
  step: number
  rounds: number
}

export interface TreePlan {
  path: Pt[]
  branches: Pt[][]
  /** Where each line taps the tree, by connection name. */
  tapPoints: Record<string, Pt>
  /** Total cost of the tree, in mm-equivalents. */
  cost: number
  /** Rip-up rounds run. */
  rounds: number
}

export class TreePlanError extends Error {
  constructor(
    readonly key: string,
    message: string,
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
  /** How far the exit reaches past the shortest one a lone line needs. */
  slack: number
  leg: number[]
  /** Tap node first, then every node to the end. */
  nodes: number[]
}

export function planTree(P: TreeProblem): TreePlan {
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
  const edgeLen = (a: number, b: number) => dist(pos(a), pos(b))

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
  const startNode = P.starts.map((s) => {
    const id = nodeAt(s.pos)
    if (id < 0) throw new TreePlanError(s.key, `pad ${s.key} isn't on the planning grid`)
    return id
  })
  const legFree = P.starts.map((s) =>
    [0, 1, 2, 3].map((d) => {
      const e = { x: DX[d]!, y: DY[d]! }
      const a = { x: s.pos.x + e.x * s.half(e), y: s.pos.y + e.y * s.half(e) }
      let free = 0
      for (let id = nb(startNode[P.starts.indexOf(s)]!, d); id >= 0; id = nb(id, d)) {
        const q = pos(id)
        const t = dist(q, s.pos)
        if (t > P.maxLeg + hw(N) + 1e-9) break
        const ok =
          P.obstacles.every((o, oi) => s.own.has(oi) || segShapeDist(a, q, o) - w / 2 >= clr - 1e-9) &&
          P.copper.every((c) => segSegDist(a, q, c.a, c.b) - c.half - w / 2 >= clr - 1e-9)
        if (!ok) break
        free = t
      }
      return free
    }),
  )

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
  const inTree = (id: number) => id === root || next[id]! >= 0
  const outDir = (id: number) => (id === root ? endD : dirIndex({ x: pos(next[id]!).x - pos(id).x, y: pos(next[id]!).y - pos(id).y }))

  const lines: (Line | undefined)[] = P.starts.map(() => undefined)

  // Per-search views of the tree, rebuilt after every change.
  let treeNodes: number[] = []
  const kids = new Map<number, number[]>()
  const bend = new Uint8Array(n)
  const behind = new Float64Array(n)
  const backToBend = new Float64Array(n)
  const runFlow = new Int32Array(n)
  const ahead = new Float64Array(n)
  const follow = new Float64Array(n)
  const accepts = new Uint8Array(n)
  const band = new Int8Array(n)
  const blocked = new Uint8Array(n)
  const tapAt = new Uint8Array(n)

  const rebuild = () => {
    for (const id of treeNodes) {
      bend[id] = 0
      tapAt[id] = 0
    }
    band.fill(-1)
    blocked.fill(0)
    treeNodes = []
    for (let id = 0; id < n; id++) if (inTree(id)) treeNodes.push(id)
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
      accepts[id] = accepts[j]! && (pinned[id] || fits(id, flow[id]! + 1)) ? 1 : 0
      done[id] = 1
    }
    for (const id of treeNodes) visit(id)
    // Lines on each node's run (its chain up to where it merges): its lanes spread across all of them.
    const mainKid = new Map<number, number>()
    for (const [id, ks] of kids) mainKid.set(id, ks.find((c) => outDir(c) === outDir(id)) ?? ks.reduce((m, c) => (flow[c]! > flow[m]! ? c : m)))
    for (const id of treeNodes) {
      let cur = id
      while (cur !== root && mainKid.get(next[cur]!) === cur) cur = next[cur]!
      runFlow[id] = flow[cur]!
    }
    // Bands beside the tree: a node there may only be crossed heading straight for the tree.
    for (const id of treeNodes) {
      const bw = (Math.max(1, flow[id]!) - 1) * p / 2 + p
      const axes = new Set([outDir(id) % 2])
      for (const c of kids.get(id) ?? []) axes.add(outDir(c) % 2)
      for (const ax of axes)
        for (const d of [ax === 0 ? 1 : 0, ax === 0 ? 3 : 2]) {
          for (let z = nb(id, d); z >= 0 && dist(pos(z), pos(id)) < bw - 1e-9; z = nb(z, d)) {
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
          for (let z = nb(id, d); z >= 0 && dist(pos(z), pos(id)) < p - 1e-9; z = nb(z, d)) blocked[z] = 1
        }
      }
    }
  }

  const add = (L: Line) => {
    for (let i = 0; i < L.nodes.length; i++) {
      const id = L.nodes[i]!
      if (i < L.nodes.length - 1 && !inTree(id)) next[id] = L.nodes[i + 1]!
      flow[id] = flow[id]! + 1
    }
    lines[L.start] = L
  }
  const remove = (L: Line) => {
    for (const id of L.nodes) flow[id] = flow[id]! - 1
    for (const id of L.nodes) if (flow[id] === 0 && !pinned[id]) next[id] = -1
    lines[L.start] = undefined
  }

  // Dijkstra over (node, heading, straight run so far), from the pad's exits to the tree.
  const q = h / 2
  const K = Math.ceil(P.minRun / q - 1e-9)
  const S = K + 1
  const best = new Float64Array(n * 4 * S).fill(Infinity)
  const prev = new Int32Array(n * 4 * S)
  const touched: number[] = []
  const sid = (id: number, d: number, b: number) => (id * 4 + d) * S + b

  const route = (si: number): Line | undefined => {
    rebuild()
    const s = P.starts[si]!
    const home = startNode[si]!
    for (const t of touched) best[t] = Infinity
    touched.length = 0
    const heap = new Heap()
    const legs = new Map<number, { e: number; len: number; leg: number[] }>()
    let found: { cost: number; state: number; join: number; direct?: { e: number; len: number; leg: number[]; X: number } } | undefined
    const offer = (cost: number, state: number, join: number) => {
      if (!found || cost < found.cost - 1e-9) found = { cost, state, join }
    }

    for (let e = 0; e < 4; e++) {
      const ev = { x: DX[e]!, y: DY[e]! }
      const half = s.half(ev)
      const leg: number[] = [home]
      for (let z = nb(home, e); z >= 0; z = nb(z, e)) {
        const t = dist(pos(z), s.pos)
        if (t > legFree[si]![e]! + 1e-9 || blocked[z]) break
        const minExit = (lines: number) => half + P.exitBase + Math.max((lines - 1) * p / 2, needSlack[si]!)
        if (inTree(z)) {
          const o = outDir(z)
          // The pad's lane may sit up to half the run's width nearer than the run's centre.
          const reach = t - (runFlow[z]! * p) / 2
          if (z !== root && perpendicular(o, e) && !bend[z] && !tapAt[z] && ahead[z]! >= P.tapRun - 1e-9 && backToBend[z]! >= P.tapBack - 1e-9 && accepts[z] && t >= minExit(runFlow[z]! + 1) - 1e-9 && reach <= P.maxLeg + 1e-9) {
            const cost = t + follow[z]!
            if (!found || cost < found.cost) found = { cost, state: -1, join: z, direct: { e, len: t, leg: [...leg], X: z } }
          }
          break
        }
        if (band[z]! >= 0 && band[z] !== e) break
        if (t >= minExit(1) - 1e-9 && t <= P.maxLeg + 1e-9 && band[z] === -1 && fits(z, 1))
          for (const hd of [(e + 1) % 4, (e + 3) % 4]) {
            const st = sid(z, hd, 0)
            if (t < best[st]!) {
              if (best[st] === Infinity) touched.push(st)
              best[st] = t
              prev[st] = -1
              legs.set(st, { e, len: t, leg: [...leg] })
              heap.push(t, st)
            }
          }
        leg.push(z)
      }
    }

    while (heap.size) {
      const [g, st] = heap.pop()
      if (g > best[st]! + 1e-12) continue
      if (found && g >= found.cost) break
      const b = st % S
      const hd = Math.floor(st / S) % 4
      const id = Math.floor(st / S / 4)
      for (let d = 0; d < 4; d++) {
        if (d === opposite(hd)) continue
        const turning = d !== hd
        if (turning && b < K) continue
        const z = nb(id, d)
        if (z < 0) continue
        const L = edgeLen(id, z)
        const run = (turning ? 0 : b * q) + L
        const cost = g + L * guideFac[id * 4 + d]! + (turning ? P.bendCost : 0)
        if (inTree(z)) {
          // Meet the tree square, on a straight, away from its bends; or carry on straight into the start of a run.
          if (turning || z === root || run < P.minRun - 1e-9 || !accepts[z]) continue
          const o = outDir(z)
          if (o === d) {
            // Straight into the start of a run, or into a lone bend (whose line then merges here).
            const ks = kids.get(z) ?? []
            if (ks.length > 1 || (ks.length === 1 && (tapAt[z] || ahead[z]! < P.minRun - 1e-9))) continue
            offer(cost + follow[z]!, st, z)
          } else if (perpendicular(o, d)) {
            if (bend[z] || tapAt[z] || behind[z]! < P.minRun - 1e-9 || ahead[z]! < P.minRun - 1e-9) continue
            offer(cost + P.bendCost + follow[z]!, st, z)
          }
          continue
        }
        if (blocked[z] || band[z] === 4 || (band[z]! >= 0 && band[z] !== d) || !fits(z, 1)) continue
        const nbk = Math.min(K, Math.floor(run / q + 1e-9))
        const ns = sid(z, d, nbk)
        if (cost < best[ns]! - 1e-12) {
          if (best[ns] === Infinity) touched.push(ns)
          best[ns] = cost
          prev[ns] = st
          heap.push(cost, ns)
        }
      }
    }
    if (!found) return undefined
    const tail: number[] = []
    for (let z = found.join; ; z = next[z]!) {
      tail.push(z)
      if (z === root) break
    }
    const slackOf = (e: number, t: number) => t - s.half({ x: DX[e]!, y: DY[e]! }) - P.exitBase
    if (found.direct) return { start: si, e: found.direct.e, legLen: found.direct.len, slack: slackOf(found.direct.e, found.direct.len), leg: found.direct.leg, nodes: tail }
    const body: number[] = []
    let st = found.state
    let first = st
    while (st >= 0) {
      body.push(Math.floor(st / S / 4))
      first = st
      st = prev[st]!
    }
    body.reverse()
    const lg = legs.get(first)!
    return { start: si, e: lg.e, legLen: lg.len, slack: slackOf(lg.e, lg.len), leg: lg.leg, nodes: [...body, ...tail] }
  }

  /**
   * Taking a line out can leave another line's merge or tap on a bend, or too close to one. Find the
   * first such node and the lines to move off it: those through its side branches, else its tap.
   */
  const firstConflict = (): number[] | undefined => {
    rebuild()
    for (const id of treeNodes) {
      const ks = kids.get(id) ?? []
      const side = ks.filter((c) => outDir(c) !== outDir(id))
      const bad = bend[id]
        ? ks.length > 1 || tapAt[id]
        : (side.length > 0 && (behind[id]! < P.minRun - 1e-9 || ahead[id]! < P.minRun - 1e-9)) || (tapAt[id] && id !== root && (ahead[id]! < P.tapRun - 1e-9 || backToBend[id]! < P.tapBack - 1e-9))
      if (!bad) continue
      const through = (L: Line) => (side.length ? side.some((c) => L.nodes.includes(c)) && !(bend[id] && ks.length > 1 && L.nodes.includes(ks.reduce((m, c) => (flow[c]! > flow[m]! ? c : m)))) : L.nodes[0] === id)
      const out = lines.filter((L): L is Line => !!L && through(L)).map((L) => L.start)
      if (out.length) return out
    }
    return undefined
  }
  /** A line whose exit is too short for the lanes its run ended up carrying; next time it exits farther. */
  const needSlack = new Float64Array(N)
  const shortExit = (): number[] | undefined => {
    const L = lines.find((L): L is Line => !!L && L.slack < ((runFlow[L.nodes[0]!]! - 1) * p) / 2 - 1e-9)
    if (!L) return undefined
    needSlack[L.start] = Math.max(needSlack[L.start]!, ((runFlow[L.nodes[0]!]! - 1) * p) / 2)
    return [L.start]
  }
  const settle = (pending: number[]) => {
    for (let guard = 0; guard < 8 * N; guard++) {
      const out = firstConflict() ?? shortExit()
      if (out) {
        for (const si of out) {
          remove(lines[si]!)
          pending.push(si)
        }
        continue
      }
      if (!pending.length) return
      for (const si of pending) {
        const L = route(si)
        if (!L) throw new TreePlanError(P.starts[si]!.key, `no way from pad ${P.starts[si]!.key} into the bundle`)
        add(L)
      }
      pending = []
    }
    throw new TreePlanError("tree", "the tree wouldn't settle: lines keep pushing each other off their merges")
  }

  // Farthest first, then rip up and reroute until the tree settles.
  const order = P.starts.map((_, i) => i).sort((a, b) => {
    const m = (i: number) => Math.abs(P.starts[i]!.pos.x - P.end.x) + Math.abs(P.starts[i]!.pos.y - P.end.y)
    return m(b) - m(a)
  })
  for (const si of order) {
    const L = route(si)
    if (!L) throw new TreePlanError(P.starts[si]!.key, `no way from pad ${P.starts[si]!.key} into the bundle`)
    add(L)
  }
  let rounds = 0
  for (; rounds < P.rounds; rounds++) {
    let changed = false
    for (const si of order) {
      const old = lines[si]!
      const before = lines.map((L) => L && L.nodes.join(",") + "|" + L.leg.join(","))
      remove(old)
      settle([si])
      if (lines.some((L, i) => (L && L.nodes.join(",") + "|" + L.leg.join(",")) !== before[i])) changed = true
    }
    if (!changed) break
  }

  settle([])
  // Cost of the final tree.
  rebuild()
  let cost = 0
  for (const id of treeNodes) {
    if (id === root || flow[id]! === 0) continue
    const j = next[id]!
    const turn = j !== root && outDir(j) !== outDir(id)
    cost += (edgeLen(id, j) * guideFac[id * 4 + outDir(id)]! + (turn ? P.bendCost : 0)) * fa(flow[id]!)
  }
  for (const L of lines) cost += L!.legLen

  // Chains: from the end, follow the straight-on child; every other child starts a branch.
  const chainFrom = (top: number) => {
    const pts = [top]
    const others: number[] = []
    for (let cur = top; ; ) {
      const ks = kids.get(cur) ?? []
      if (!ks.length) break
      const main = ks.find((c) => outDir(c) === outDir(cur)) ?? ks.reduce((m, c) => (flow[c]! > flow[m]! ? c : m))
      for (const c of ks) if (c !== main) others.push(c)
      pts.push(main)
      cur = main
    }
    return { pts, others }
  }
  const trunk = chainFrom(root)
  const path = removeCollinear(trunk.pts.map(pos).reverse())
  const branches: Pt[][] = []
  const queue = trunk.others.map((c) => ({ c, at: next[c]! }))
  while (queue.length) {
    const { c, at: m } = queue.shift()!
    const ch = chainFrom(c)
    branches.push(removeCollinear([...ch.pts.map(pos).reverse(), pos(m)]))
    for (const o of ch.others) queue.push({ c: o, at: next[o]! })
  }
  const tapPoints: Record<string, Pt> = {}
  for (const L of lines) tapPoints[P.starts[L!.start]!.key] = pos(L!.nodes[0]!)
  return { path, branches, tapPoints, cost, rounds }
}

import { type Pt, type RectShape, dir, dist, pointInShape, pointSegDist, polylineLength, turnDeg } from "./geometry"

/**
 * Route-quality measures for the report. Measure only: nothing here steers the planner.
 *
 * detour   = routed length / shortest obstacle-free path length from the line's first point to its last.
 *            The shortest path is found on a square grid (8-way Dijkstra over cells blocked by other nets'
 *            obstacles on the bundle layer, grown by half a trace plus the clearance), then straightened by
 *            greedy line-of-sight. That is an upper bound on the true shortest path (by a few percent at most),
 *            so `detour` can read slightly low; it is never padded. Own-net obstacles are open. If no path
 *            exists on the grid, or the endpoints coincide, detour is 1.
 * grouped  = share of the line's length (0..1) whose points lie within `reach` (pitch * 1.5, centre to
 *            centre) of another line's copper on the same layer, sampled every 0.25 mm.
 */

export interface MetricLine {
  name: string
  /** Full polyline, pad to pad. */
  pts: Pt[]
}
export interface MetricSeg {
  a: Pt
  b: Pt
  layer: string
  connection: string
}
export interface MetricObstacle {
  shape: RectShape
  connectedTo: string[]
  /** Grown by half a trace plus clearance for blocking; holes bring their own extra clearance. */
  extra: number
}

export const countBends = (pts: Pt[], tolDeg = 1, arcChord?: (a: Pt, b: Pt) => boolean) => {
  let n = 0
  for (let i = 1; i < pts.length - 1; i++) {
    if (dist(pts[i - 1]!, pts[i]!) < 1e-6 || dist(pts[i]!, pts[i + 1]!) < 1e-6) continue
    // An arc corner counts once: at its last vertex, the one that leaves it.
    if (arcChord?.(pts[i]!, pts[i + 1]!)) continue
    if (Math.abs(turnDeg(dir(pts[i - 1]!, pts[i]!), dir(pts[i]!, pts[i + 1]!))) > tolDeg) n++
  }
  return n
}

export function groupedShare(line: string, segs: MetricSeg[], reach: number, step = 0.25) {
  let total = 0
  let near = 0
  const others = segs.filter((s) => s.connection !== line)
  for (const s of segs) {
    if (s.connection !== line) continue
    const L = dist(s.a, s.b)
    const n = Math.max(1, Math.ceil(L / step))
    for (let k = 0; k < n; k++) {
      const t = (k + 0.5) / n
      const q = { x: s.a.x + (s.b.x - s.a.x) * t, y: s.a.y + (s.b.y - s.a.y) * t }
      total += L / n
      if (others.some((o) => o.layer === s.layer && pointSegDist(q, o.a, o.b) <= reach)) near += L / n
    }
  }
  return total > 0 ? near / total : 0
}

/** Shortest path between two points around obstacles, on a grid; see the header for the method. */
export function freePathLength(
  from: Pt,
  to: Pt,
  line: string,
  obstacles: MetricObstacle[],
  grow: number,
  bounds: { minX: number; maxX: number; minY: number; maxY: number },
  cell: number,
) {
  const W = Math.max(2, Math.ceil((bounds.maxX - bounds.minX) / cell) + 1)
  const H = Math.max(2, Math.ceil((bounds.maxY - bounds.minY) / cell) + 1)
  const at = (i: number, j: number): Pt => ({ x: bounds.minX + i * cell, y: bounds.minY + j * cell })
  const cellOf = (p: Pt) => [Math.min(W - 1, Math.max(0, Math.round((p.x - bounds.minX) / cell))), Math.min(H - 1, Math.max(0, Math.round((p.y - bounds.minY) / cell)))] as const
  const blocked = new Uint8Array(W * H)
  for (const o of obstacles) {
    if (o.connectedTo.includes(line)) continue
    const r = o.shape.circle ? Math.min(o.shape.width, o.shape.height) / 2 : Math.hypot(o.shape.width, o.shape.height) / 2
    const g = grow + o.extra
    const [i0, j0] = cellOf({ x: o.shape.center.x - r - g, y: o.shape.center.y - r - g })
    const [i1, j1] = cellOf({ x: o.shape.center.x + r + g, y: o.shape.center.y + r + g })
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) if (pointInShape(at(i, j), o.shape, g)) blocked[i + j * W] = 1
  }
  const [si, sj] = cellOf(from)
  const [ti, tj] = cellOf(to)
  blocked[si + sj * W] = 0
  blocked[ti + tj * W] = 0
  const free = (p: Pt) => {
    const [i, j] = cellOf(p)
    return !blocked[i + j * W]
  }
  // Dijkstra with a binary heap.
  const D = new Float64Array(W * H).fill(Infinity)
  const prev = new Int32Array(W * H).fill(-1)
  // A binary heap in two parallel arrays (no tuple per entry); the same sift steps as a heap of pairs.
  const hd: number[] = []
  const hv: number[] = []
  const push = (d: number, v: number) => {
    hd.push(d)
    hv.push(v)
    let k = hd.length - 1
    while (k > 0) {
      const u = (k - 1) >> 1
      if (hd[u]! <= hd[k]!) break
      const td = hd[u]!
      hd[u] = hd[k]!
      hd[k] = td
      const tv = hv[u]!
      hv[u] = hv[k]!
      hv[k] = tv
      k = u
    }
  }
  let popped = 0
  /** Take the cheapest entry: returns its vertex; its distance is `popped`. */
  const pop = () => {
    popped = hd[0]!
    const top = hv[0]!
    const ld = hd.pop()!
    const lv = hv.pop()!
    const n = hd.length
    if (n) {
      hd[0] = ld
      hv[0] = lv
      let k = 0
      for (;;) {
        const l = 2 * k + 1
        const r = l + 1
        let m = k
        if (l < n && hd[l]! < hd[m]!) m = l
        if (r < n && hd[r]! < hd[m]!) m = r
        if (m === k) break
        const td = hd[m]!
        hd[m] = hd[k]!
        hd[k] = td
        const tv = hv[m]!
        hv[m] = hv[k]!
        hv[k] = tv
        k = m
      }
    }
    return top
  }
  const s = si + sj * W
  const t = ti + tj * W
  D[s] = 0
  push(0, s)
  while (hd.length) {
    const v = pop()
    const d = popped
    if (d > D[v]!) continue
    if (v === t) break
    const vi = v % W
    const vj = (v - vi) / W
    for (let di = -1; di <= 1; di++)
      for (let dj = -1; dj <= 1; dj++) {
        if (!di && !dj) continue
        const i = vi + di
        const j = vj + dj
        if (i < 0 || j < 0 || i >= W || j >= H) continue
        const u = i + j * W
        if (blocked[u]) continue
        const nd = d + (di && dj ? Math.SQRT2 : 1) * cell
        if (nd < D[u]!) {
          D[u] = nd
          prev[u] = v
          push(nd, u)
        }
      }
  }
  if (!Number.isFinite(D[t]!)) return undefined
  const cells: Pt[] = []
  for (let v = t; v !== -1; v = prev[v]!) cells.push(at(v % W, Math.floor(v / W)))
  cells.reverse()
  const path = [from, ...cells.slice(1, -1), to]
  // Straighten: from each kept point, jump to the farthest later point with a clear straight view.
  const clear = (a: Pt, b: Pt) => {
    const n = Math.max(1, Math.ceil(dist(a, b) / (cell / 2)))
    for (let k = 0; k <= n; k++) if (!free({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n })) return false
    return true
  }
  const out = [path[0]!]
  let i = 0
  while (i < path.length - 1) {
    let j = path.length - 1
    while (j > i + 1 && !clear(path[i]!, path[j]!)) j--
    out.push(path[j]!)
    i = j
  }
  return polylineLength(out)
}

/** Grid cell for the detour search: fine enough for the lanes, capped at about 200 cells across so a big board stays cheap (a coarse grid only blurs thin gaps). */
export const detourCell = (pitch: number, bounds: { minX: number; maxX: number; minY: number; maxY: number }) =>
  Math.max(pitch / 2, Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY) / 200)

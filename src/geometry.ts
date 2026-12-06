export type Pt = { x: number; y: number }

export const EPS = 1e-9
export const TAN_22_5 = Math.tan(Math.PI / 8)

export const pt = (x: number, y: number): Pt => ({ x, y })
export const add = (a: Pt, b: Pt): Pt => ({ x: a.x + b.x, y: a.y + b.y })
export const sub = (a: Pt, b: Pt): Pt => ({ x: a.x - b.x, y: a.y - b.y })
export const mul = (a: Pt, k: number): Pt => ({ x: a.x * k, y: a.y * k })
export const dot = (a: Pt, b: Pt) => a.x * b.x + a.y * b.y
export const cross = (a: Pt, b: Pt) => a.x * b.y - a.y * b.x
export const len = (a: Pt) => Math.hypot(a.x, a.y)
export const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y)
export const norm = (a: Pt): Pt => {
  const l = len(a)
  return l < EPS ? { x: 0, y: 0 } : { x: a.x / l, y: a.y / l }
}
/** Left normal: the direction rotated 90° counter-clockwise. */
export const perpLeft = (a: Pt): Pt => ({ x: -a.y, y: a.x })
export const dir = (a: Pt, b: Pt) => norm(sub(b, a))
export const rotate = (a: Pt, deg: number): Pt => {
  const r = (deg * Math.PI) / 180
  const c = Math.cos(r)
  const s = Math.sin(r)
  return { x: a.x * c - a.y * s, y: a.x * s + a.y * c }
}

export const polylineLength = (pts: Pt[]) => {
  let total = 0
  for (let i = 1; i < pts.length; i++) total += dist(pts[i - 1]!, pts[i]!)
  return total
}

/** Signed turn from direction a to direction b, in degrees (CCW positive). */
export const turnDeg = (a: Pt, b: Pt) => (Math.atan2(cross(a, b), dot(a, b)) * 180) / Math.PI

export const angleDeg = (d: Pt) => (Math.atan2(d.y, d.x) * 180) / Math.PI

/** True when a direction lies within `tolDeg` of a multiple of 45°. */
export const isMultipleOf45 = (d: Pt, tolDeg = 0.01) => {
  const a = angleDeg(d)
  const r = ((a % 45) + 45) % 45
  return r < tolDeg || 45 - r < tolDeg
}

/** Snap a direction to the nearest multiple of 45°. */
export const snap45 = (d: Pt): Pt => {
  const a = Math.round(angleDeg(d) / 45) * 45
  const r = (a * Math.PI) / 180
  return cleanUnit({ x: Math.cos(r), y: Math.sin(r) })
}

const cleanUnit = (d: Pt): Pt => ({
  x: Math.abs(d.x) < 1e-12 ? 0 : d.x,
  y: Math.abs(d.y) < 1e-12 ? 0 : d.y,
})

/** Intersection of lines p + t·d and q + s·e. Returns null when parallel. */
export const lineIntersection = (p: Pt, d: Pt, q: Pt, e: Pt): Pt | null => {
  const den = cross(d, e)
  if (Math.abs(den) < 1e-12) return null
  const t = cross(sub(q, p), e) / den
  return add(p, mul(d, t))
}

export const pointSegDist = (p: Pt, a: Pt, b: Pt) => {
  const ab = sub(b, a)
  const l2 = dot(ab, ab)
  if (l2 < EPS) return dist(p, a)
  const t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / l2))
  return dist(p, add(a, mul(ab, t)))
}

const segmentsIntersect = (a: Pt, b: Pt, c: Pt, d: Pt) => {
  const d1 = cross(sub(b, a), sub(c, a))
  const d2 = cross(sub(b, a), sub(d, a))
  const d3 = cross(sub(d, c), sub(a, c))
  const d4 = cross(sub(d, c), sub(b, c))
  return d1 * d2 < 0 && d3 * d4 < 0
}

export const segSegDist = (a: Pt, b: Pt, c: Pt, d: Pt) => {
  if (segmentsIntersect(a, b, c, d)) return 0
  return Math.min(pointSegDist(a, c, d), pointSegDist(b, c, d), pointSegDist(c, a, b), pointSegDist(d, a, b))
}

export interface RectShape {
  center: Pt
  width: number
  height: number
  /** Counter-clockwise rotation in degrees. */
  rotation?: number
  circle?: boolean
}

/** Distance from a segment to a (possibly rotated) rectangle or circle; 0 when they overlap. */
export const segShapeDist = (a: Pt, b: Pt, s: RectShape) => {
  if (s.circle) return Math.max(0, pointSegDist(s.center, a, b) - Math.min(s.width, s.height) / 2)
  const rot = -(s.rotation ?? 0)
  const la = rotate(sub(a, s.center), rot)
  const lb = rotate(sub(b, s.center), rot)
  const hw = s.width / 2
  const hh = s.height / 2
  const inside = (p: Pt) => Math.abs(p.x) <= hw + EPS && Math.abs(p.y) <= hh + EPS
  if (inside(la) || inside(lb)) return 0
  const corners = [pt(-hw, -hh), pt(hw, -hh), pt(hw, hh), pt(-hw, hh)]
  let best = Infinity
  for (let i = 0; i < 4; i++) {
    best = Math.min(best, segSegDist(la, lb, corners[i]!, corners[(i + 1) % 4]!))
  }
  return best
}

export const pointInShape = (p: Pt, s: RectShape, margin = 0) => {
  if (s.circle) return dist(p, s.center) <= Math.min(s.width, s.height) / 2 + margin
  const l = rotate(sub(p, s.center), -(s.rotation ?? 0))
  return Math.abs(l.x) <= s.width / 2 + margin && Math.abs(l.y) <= s.height / 2 + margin
}

/** Remove consecutive points closer than `tol`. */
export const dedupe = (pts: Pt[], tol = 1e-6) => {
  const out: Pt[] = []
  for (const p of pts) if (!out.length || dist(out[out.length - 1]!, p) > tol) out.push(p)
  return out
}

/**
 * Drop vertices that make a segment shorter than `tol` (a jog of a few µm, e.g. a lane that lands on its
 * pad's centre line to within rounding), keeping both ends; then merge runs within `tolDeg` of straight.
 */
export const removeSlivers = (pts: Pt[], tol = 0.02, tolDeg = 0.5) => {
  const out = dedupe(pts)
  for (let i = 1; i < out.length; ) {
    if (dist(out[i - 1]!, out[i]!) >= tol || out.length <= 2) {
      i++
      continue
    }
    // Remove the interior point of the pair (never an end).
    out.splice(i === out.length - 1 ? i - 1 : i, 1)
  }
  return removeCollinear(out, tolDeg)
}

/** Remove interior points that sit on a straight run (same direction in and out). */
export const removeCollinear = (pts: Pt[], tolDeg = 1e-6) => {
  const out = dedupe(pts)
  let changed = true
  while (changed) {
    changed = false
    for (let i = 1; i < out.length - 1; i++) {
      const t = turnDeg(dir(out[i - 1]!, out[i]!), dir(out[i]!, out[i + 1]!))
      if (Math.abs(t) < tolDeg) {
        out.splice(i, 1)
        changed = true
        break
      }
    }
  }
  return out
}

/** One corner arc: its centre, the angle of its first tangent point, its signed sweep (radians) and radius. */
export interface CornerArc {
  center: Pt
  start: number
  sweep: number
  radius: number
  /** Chords it is drawn with. */
  n: number
}

/**
 * Round every corner of `pts` with a circular arc of radius `radius`, tangent to both straights, emitted
 * as `n` equal chords. The chord count keeps a curve of radius `rMax` (the outermost lane of the bundle,
 * offset from this one) within `chordError` of its arc. `used[i]` is how much of path segment i the arcs
 * at its two ends take. Offsetting the result with `offsetPolyline` gives concentric polygons: each
 * lane's chords sit `pitch` apart, so pitch stays exact through the bend.
 */
export function arcCorners(pts: Pt[], radius: number, rMax: number, chordError: number) {
  const out: Pt[] = [pts[0]!]
  const arcs: CornerArc[] = []
  const used: number[] = new Array(pts.length - 1).fill(0)
  const push = (q: Pt) => {
    if (dist(out[out.length - 1]!, q) > 1e-9) out.push(q)
  }
  const cosHalf = Math.max(-1, Math.min(1, 1 - chordError / Math.max(rMax, EPS)))
  const maxStep = Math.max(2 * Math.acos(cosHalf), 1e-3)
  for (let i = 1; i < pts.length - 1; i++) {
    const din = dir(pts[i - 1]!, pts[i]!)
    const dout = dir(pts[i]!, pts[i + 1]!)
    const turn = (turnDeg(din, dout) * Math.PI) / 180
    if (Math.abs(turn) < 1e-9) {
      push(pts[i]!)
      continue
    }
    const t = radius * Math.tan(Math.abs(turn) / 2)
    used[i - 1]! += t
    used[i]! += t
    const T1 = sub(pts[i]!, mul(din, t))
    const center = add(T1, mul(perpLeft(din), Math.sign(turn) * radius))
    const r0 = sub(T1, center)
    const start = Math.atan2(r0.y, r0.x)
    const n = Math.max(1, Math.ceil(Math.abs(turn) / maxStep - 1e-9))
    push(T1)
    for (let k = 1; k < n; k++) {
      const a = start + (turn * k) / n
      push(add(center, { x: radius * Math.cos(a), y: radius * Math.sin(a) }))
    }
    push(add(pts[i]!, mul(dout, t)))
    arcs.push({ center, start, sweep: turn, radius, n })
  }
  push(pts[pts.length - 1]!)
  return { pts: out, arcs, used }
}

/**
 * True when segment a–b is a chord of one of `arcs`, or of a concentric offset of it up to `reach` away:
 * its line is square to the radius through the middle of one of the arc's chords. (Offsetting keeps each
 * chord's direction, though a lane's first and last chord may reach past the arc's tangent points.)
 */
export function isArcChord(a: Pt, b: Pt, arcs: CornerArc[], reach: number) {
  if (dist(a, b) < 1e-9) return false
  const u = dir(a, b)
  return arcs.some((arc) => {
    if ([a, b].some((q) => Math.abs(dist(q, arc.center) - arc.radius) > reach + 2 * arc.radius * Math.sin(Math.abs(arc.sweep) / arc.n / 2) + 1e-6)) return false
    const rel = sub(a, arc.center)
    const foot = sub(rel, mul(u, dot(rel, u)))
    if (len(foot) < 1e-9) return false
    let d = Math.atan2(foot.y, foot.x) - arc.start
    while (d > Math.PI) d -= 2 * Math.PI
    while (d < -Math.PI) d += 2 * Math.PI
    const k = (d / arc.sweep) * arc.n - 0.5
    return Math.abs(k - Math.round(k)) < 1e-6 && Math.round(k) >= 0 && Math.round(k) < arc.n
  })
}

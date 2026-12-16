/**
 * T end (`tee` on a bus): a bundle that starts (or ends) at a long row of pads square to its path, wider than
 * the bundle, joins it like a T instead of a V fan. The pads nearest the path on each side run straight in as
 * the bundle's middle lanes. The others leave their pads with a short square exit, turn and run along the row
 * towards the path (the T's arms, close to the pads), and turn into the bundle beside the middle lanes, nested,
 * each at its own level. Along an arm the lanes taper: the lanes already running step out one pitch, with one 45°
 * jog, just before each new pad joins, so an arm is only as wide as the lanes it carries there. Last, every lane
 * closes onto its own lane offset with one 45° jog at a common point (the funnel), and the lane carries on.
 *
 * Everything is worked out in the end's own frame: x along the path from the end's guide point, into the bundle;
 * y across it (+ left of x). The caller turns the result back into board coordinates.
 */
import { add, dot, mul, perpLeft, sub, type Pt } from "./geometry"

export interface TeeLane {
  name: string
  /** The pad centre, and how far its copper reaches along the exit direction (+x). */
  pad: Pt
  half: number
  /** Where the lane's core starts at this end (on the guide's normal through the guide point). */
  core: Pt
}

export interface TeeInput {
  /** The guide point at this end and the direction into the bundle. */
  origin: Pt
  u: Pt
  pitch: number
  /** Minimum segment length; also each arm corner's cut. */
  lmin: number
  lanes: TeeLane[]
}

export interface TeeResult {
  /** Each lane's stub from its pad centre to where it joins its core, in board coordinates. */
  stubs: Map<string, Pt[]>
  /** Distance from the origin along the path where each lane joins its core. */
  join: Map<string, number>
  /** The lanes that run straight in (the T's middle lanes). */
  straight: string[]
}

/** Clearance kept between a jog and the stub it makes room for, beyond the trace widths the pitch covers. */
const GAP = 0.05

/**
 * Plan the T. Returns a reason instead when the pads don't form a row square to the path behind the origin,
 * or when the arms' levels can't be placed below their pads.
 */
export function planTee(o: TeeInput): TeeResult | string {
  const n = perpLeft(o.u)
  const loc = (q: Pt) => ({ x: dot(sub(q, o.origin), o.u), y: dot(sub(q, o.origin), n) })
  const world = (x: number, y: number) => add(add(o.origin, mul(o.u, x)), mul(n, y))
  const p = o.pitch
  const A = o.lmin
  const lanes = o.lanes.map((l) => ({ ...l, q: loc(l.pad), d: loc(l.core).y }))
  // A row square to the path, behind the origin.
  const xs = lanes.map((l) => l.q.x + l.half)
  const front = Math.max(...xs)
  if (Math.max(...lanes.map((l) => l.q.x)) - Math.min(...lanes.map((l) => l.q.x)) > p) return "the pads aren't in one row square to the path"
  if (front + A + A > 0) return "the guide's end point is too close to the pads (it needs room for the arms' corners)"
  // Lanes in order across the row must keep the same order across the bundle.
  const byY = [...lanes].sort((a, b) => a.q.y - b.q.y)
  for (let i = 1; i < byY.length; i++) if (byY[i]!.d <= byY[i - 1]!.d) return "the pads' order across the row differs from the lanes'"
  const X0 = front + A + A // the arms' inner column: square exit, then a corner cut of A
  const stubs = new Map<string, Pt[]>()
  const join = new Map<string, number>()
  const straight: string[] = []
  const levels = new Map<string, number>()
  const local = new Map<string, { x: number; y: number }[]>()
  let reach = X0 // farthest x any arm's turn reaches
  // The middle: the lane whose pad sits nearest the guide line, on each side of it.
  for (const side of [1, -1] as const) {
    const mine = lanes.filter((l) => (side > 0 ? l.q.y >= 0 : l.q.y < 0)).sort((a, b) => Math.abs(a.q.y) - Math.abs(b.q.y))
    if (!mine.length) continue
    const mid = mine[0]!
    straight.push(mid.name)
    levels.set(mid.name, mid.q.y)
    // Turn levels outwards from the middle lane, a pitch apart, skipping the bands where an arm's lanes jog
    // for a pad nearer the middle (that pad joins after them on the way in).
    let y = Math.abs(mid.q.y)
    for (const l of mine.slice(1)) {
      y += p
      for (;;) {
        const hit = mine.some((j) => j !== mid && Math.abs(j.q.y) < Math.abs(l.q.y) && y + A > Math.abs(j.q.y) + GAP - p / 2 && y < Math.abs(j.q.y) + GAP + p + p / 2)
        if (!hit) break
        y += 0.05
      }
      if (y > Math.abs(l.q.y) - A - A) return `the arm can't turn ${l.name} into the bundle below its own pad`
      levels.set(l.name, side * y)
    }
    // The arm, farthest pad first: each lane runs towards the middle at its rank's column and steps out a pitch
    // before each pad nearer the middle joins, until it turns in at its level.
    const arm = mine.slice(1).reverse()
    arm.forEach((l, i) => {
      const yl = l.q.y
      const T = levels.get(l.name)!
      const pts = [{ x: l.q.x, y: yl }, { x: X0 - A, y: yl }, { x: X0, y: yl - side * A }]
      let x = X0
      for (const j of arm.slice(i + 1)) {
        const yj = j.q.y
        if ((yj - T) * side <= 0) break
        pts.push({ x, y: yj + side * (GAP + p) }, { x: x + p, y: yj + side * GAP })
        x += p
      }
      pts.push({ x, y: T + side * A }, { x: x + A, y: T })
      reach = Math.max(reach, x + A)
      local.set(l.name, pts)
    })
    local.set(mid.name, [{ x: mid.q.x, y: mid.q.y }])
  }
  // The funnel: every lane leaves its level at xf and reaches its lane offset at 45°.
  const xf = reach + o.lmin
  for (const l of lanes) {
    const pts = local.get(l.name)!
    const T = levels.get(l.name)!
    const dy = l.d - T
    const tail = Math.abs(dy) < 1e-9 ? [{ x: xf, y: T }] : [{ x: xf, y: T }, { x: xf + Math.abs(dy), y: l.d }]
    const all = [...pts, ...tail]
    join.set(l.name, all[all.length - 1]!.x)
    stubs.set(l.name, all.map((q) => world(q.x, q.y)))
  }
  return { stubs, join, straight }
}

/**
 * Sliding a tap tree's trunk band off its guide.
 *
 * Stage 1 centres a tap bundle's lanes on the trunk guide: each lane holds its final slot from its tap on. When
 * pads beside the trunk (keys a millimetre or so off it, that tap a branch further on) sit inside that band, the
 * lanes running past them are refused, although there is room on the other side. Rather than refuse a straight
 * trunk the designer drew through the columns, the router slides the trunk sideways, as little as clears those
 * pads, and routes again: the whole trunk moves by one offset, then one 45° jog takes it back onto the drawn line
 * past the last pad it had to clear, where there is room for it. Branches that end on the moved stretch are
 * lengthened or shortened along their last straight to meet it; tap point hints on it move with it.
 *
 * Only refusals of lanes passing too close to a pad, on a straight of the trunk, are acted on, so a bundle that
 * routes on its guide as drawn is never moved. The report's `slid` says by how much, and the returned guide is
 * the moved one (the guide routed on).
 */
import type { GuidedLanesError } from "./errors"
import { add, dir, dist, dot, lineIntersection, mul, perpLeft, sub, type Pt } from "./geometry"

/** Most re-routes in one slide search, and how many slides deep it goes. */
export const SLIDE_TRIES = 8
export const SLIDE_DEPTH = 3

/** Extra room past the clearance, so a slid lane clears the check's tolerance. */
const EPS = 0.01

/** The smallest jog back onto the drawn line, as a multiple of the minimum segment (its diagonal length). */
const BACK_MIN = 3

/** Straight left after the jog back, before the path's end (mm). */
const END_ROOM = 3

export interface SlidePad {
  center: Pt
  width: number
  height: number
}

export interface SlideInput<T extends Pt> {
  path: T[]
  branches?: T[][]
  tapPoints?: Record<string, Pt>
  /** Lane width and the clearance a lane keeps to a pad. */
  width: number
  clearance: number
  /** Minimum segment length. */
  lmin: number
  /** Pads by pcb_port_id. */
  pad: (port: string) => SlidePad | undefined
}

export interface SlideResult<T extends Pt> {
  path: T[]
  branches?: T[][]
  tapPoints?: Record<string, Pt>
  /** Sideways shift of the trunk (mm, + to the path's left), and where it returns to the drawn line (undefined: it doesn't). */
  by: number
  back?: Pt
}

/** A lane passing too close to a pad, beside a straight of the trunk: the straight, the lane's offset, the pad's span. */
interface Hit {
  k: number
  o: number
  lo: number
  hi: number
  /** The pad's far end along the straight (distance from the straight's start). */
  sEnd: number
}

/** A refusal a slide might fix: a lane too close to a pad, or a trunk tap whose pad sits inside the band. */
export function slideable(err: GuidedLanesError): boolean {
  return [err, ...(err.also ?? [])].some(
    (e) => (e.code === "OBSTACLE_COLLISION" && e.refusal?.kind === "near-pad") || (e.refusal?.kind === "short-tap" && !!e.refusal.inside),
  )
}

/** Slides that line a trunk lane up with its own pad, where the pad sits inside the band (an end-on join). */
function alignsOn<T extends Pt>(err: GuidedLanesError, P: T[]): number[] {
  const out: number[] = []
  for (const e of [err, ...(err.also ?? [])]) {
    const r = e.refusal
    if (r?.kind !== "short-tap" || !r.inside) continue
    for (let k = 0; k < P.length - 1; k++) {
      const u = dir(P[k]!, P[k + 1]!)
      const t = dot(sub(r.inside.at, P[k]!), u)
      if (t < -1e-6 || t > dist(P[k]!, P[k + 1]!) + 1e-6) continue
      out.push(r.inside.by)
      break
    }
  }
  return out
}

function hitsOn<T extends Pt>(err: GuidedLanesError, o: SlideInput<T>): Hit[] {
  const P = o.path
  const out: Hit[] = []
  for (const e of [err, ...(err.also ?? [])]) {
    const r = e.refusal
    if (e.code !== "OBSTACLE_COLLISION" || r?.kind !== "near-pad") continue
    const pad = o.pad(r.pad)
    if (!pad) continue
    const [a, b] = r.lane
    if (dist(a, b) < 1e-9) continue
    const ul = dir(a, b)
    const mid = mul(add(a, b), 0.5)
    for (let k = 0; k < P.length - 1; k++) {
      const u = dir(P[k]!, P[k + 1]!)
      if (Math.abs(dot(ul, perpLeft(u))) > 1e-6) continue
      const L = dist(P[k]!, P[k + 1]!)
      const t = dot(sub(mid, P[k]!), u)
      if (t < -1e-6 || t > L + 1e-6) continue
      const n = perpLeft(u)
      const c = dot(sub(pad.center, P[k]!), n)
      const h = (Math.abs(n.x) * pad.width + Math.abs(n.y) * pad.height) / 2
      const along = dot(sub(pad.center, P[k]!), u) + (Math.abs(u.x) * pad.width + Math.abs(u.y) * pad.height) / 2
      out.push({ k, o: dot(sub(mid, P[k]!), n), lo: c - h, hi: c + h, sEnd: along })
      break
    }
  }
  return out
}

/**
 * The trunk moved off the pads its lanes were refused beside, smallest move first: each a shift that lets the band
 * pass every such pad on one side. Empty when the refusal isn't that kind, or no shift works.
 */
export function slideTrunk<T extends Pt>(err: GuidedLanesError, o: SlideInput<T>): SlideResult<T>[] {
  const P = o.path
  if (P.length < 2) return []
  const hits = hitsOn(err, o)
  const aligns = alignsOn(err, P)
  if (!hits.length) {
    // Only pads inside the band: line each one's lane up with it, one try each (the next try's refusals say
    // what the move brought the band onto).
    return [...new Set(aligns)].sort((a, b) => Math.abs(a) - Math.abs(b)).flatMap((by) => {
      const m = Math.abs(by) > 1e-9 ? moveTrunk(o, by, []) : undefined
      return m ? [m] : []
    })
  }
  // Each pad lets the band pass on either side of it: wholly to its right (a ceiling on the shift: its refused
  // lanes' highest below the pad's right edge) or wholly to its left (a floor). The smallest shift that every
  // pad allows wins; lanes the move brings onto other pads are refused on the next try, and slide again.
  const reach = o.width / 2 + o.clearance + EPS
  const byPad = new Map<string, { k: number; lo: number; hi: number; os: number[] }>()
  for (const h of hits) {
    const key = `${h.k}:${h.lo}:${h.hi}:${h.sEnd}`
    const e = byPad.get(key) ?? { k: h.k, lo: h.lo, hi: h.hi, os: [] }
    e.os.push(h.o)
    byPad.set(key, e)
  }
  const rules = [...byPad.values()].map((e) => ({ ceil: e.lo - reach - Math.max(...e.os), floor: e.hi + reach - Math.min(...e.os) }))
  const ok = (d: number) => rules.every((r) => d <= r.ceil + 1e-9 || d >= r.floor - 1e-9)
  // A slide too small for its jog back is taken a little further (it moves further from the pad that asked).
  const backMin = (BACK_MIN * o.lmin) / Math.SQRT2
  const bys = [...new Set(rules.flatMap((r) => [r.ceil, r.floor]))]
    .filter((d) => Math.abs(d) > 1e-9 && ok(d))
    .sort((a, b) => Math.abs(a) - Math.abs(b))
    .flatMap((d) => (Math.abs(d) < backMin && ok(Math.sign(d) * backMin) ? [Math.sign(d) * backMin, d] : [d]))
  // A pad inside the band asks for its own lane to line up with it: tried first when every other pad allows it.
  for (const a of aligns) if (Math.abs(a) > 1e-9 && ok(a) && !bys.includes(a)) bys.unshift(a)
  return bys.flatMap((by) => {
    const m = moveTrunk(o, by, hits)
    return m ? [m] : []
  })
}

function moveTrunk<T extends Pt>(o: SlideInput<T>, by: number, hits: Hit[]): SlideResult<T> | undefined {
  const P = o.path
  const n = P.length
  const shifted = offsetKeep(P, by)
  // Back onto the drawn line: one 45° jog on the last straight, past the last pad that asked for the move and
  // past every branch end there.
  const k = n - 2
  const A = P[k]!
  const B = P[k + 1]!
  const u = dir(A, B)
  const L = dist(A, B)
  let s0 = o.lmin
  for (const h of hits) if (h.k === k) s0 = Math.max(s0, h.sEnd + o.clearance + o.width)
  for (const br of o.branches ?? []) {
    const M = br[br.length - 1]!
    const t = dot(sub(M, A), u)
    if (Math.abs(dot(sub(M, A), perpLeft(u))) < 1e-6 && t > -1e-6 && t < L + 1e-6) s0 = Math.max(s0, t + o.width * 2 + o.lmin)
  }
  const jog = Math.abs(by)
  // As late as leaves room for the end: taps beside the last straight all join before it.
  s0 = Math.max(s0, L - jog - END_ROOM)
  let path: T[] = shifted
  let back: Pt | undefined
  let cut = Infinity
  // A jog too small to keep its lanes' diagonal above the minimum segment once corners are cut stays out: the
  // trunk then stays moved to its end, and the end stubs take up the offset.
  if (jog * Math.SQRT2 >= BACK_MIN * o.lmin && s0 > o.lmin && s0 + jog + o.lmin <= L + 1e-9) {
    const J0 = { ...B, ...add(add(A, mul(u, s0)), mul(perpLeft(u), by)) } as T
    const J1 = { ...B, ...add(A, mul(u, s0 + jog)) } as T
    path = [...shifted.slice(0, n - 1), J0, J1, B]
    back = J1
    cut = s0
  }
  // Every segment keeps its angle and stays a real segment.
  for (let i = 0; i < path.length - 1; i++) if (dist(path[i]!, path[i + 1]!) < 1e-6) return undefined
  // Branch ends on the moved stretch slide along their last straight onto it.
  const onMoved = (M: Pt): number | undefined => {
    for (let j = 0; j < n - 1; j++) {
      const a = P[j]!
      const uj = dir(a, P[j + 1]!)
      const t = dot(sub(M, a), uj)
      if (Math.abs(dot(sub(M, a), perpLeft(uj))) > 1e-6 || t < -1e-6 || t > dist(a, P[j + 1]!) + 1e-6) continue
      if (j === n - 2 && t > cut + 1e-9) return undefined
      return j
    }
    return undefined
  }
  const branches = o.branches?.map((br) => {
    const M = br[br.length - 1]!
    const j = onMoved(M)
    if (j === undefined) return br
    const prev = br[br.length - 2]!
    const dB = dir(prev, M)
    const a = add(shifted[j]!, mul(perpLeft(dir(P[j]!, P[j + 1]!)), 0))
    const x = lineIntersection(prev, dB, a, dir(P[j]!, P[j + 1]!))
    if (!x || dot(sub(x, prev), dB) < o.lmin) return undefined
    return [...br.slice(0, -1), { ...M, ...x }]
  })
  if (branches?.some((b) => !b)) return undefined
  const tapPoints = o.tapPoints && Object.fromEntries(
    Object.entries(o.tapPoints).map(([name, q]) => {
      const j = onMoved(q)
      return [name, j === undefined ? q : add(q, mul(perpLeft(dir(P[j]!, P[j + 1]!)), by))]
    }),
  )
  return { path, ...(branches ? { branches: branches as T[][] } : {}), ...(tapPoints ? { tapPoints } : {}), by, ...(back ? { back } : {}) }
}

/** The polyline offset sideways by d (+ left), keeping each point's other fields (its layer). */
function offsetKeep<T extends Pt>(pts: T[], d: number): T[] {
  const segs = pts.slice(0, -1).map((p, i) => ({ p: add(p, mul(perpLeft(dir(p, pts[i + 1]!)), d)), u: dir(p, pts[i + 1]!) }))
  const out: T[] = [{ ...pts[0]!, ...segs[0]!.p }]
  for (let i = 1; i < segs.length; i++) {
    const x = lineIntersection(segs[i - 1]!.p, segs[i - 1]!.u, segs[i]!.p, segs[i]!.u)
    out.push({ ...pts[i]!, ...(x ?? segs[i]!.p) })
  }
  const last = segs[segs.length - 1]!
  out.push({ ...pts[pts.length - 1]!, ...add(pts[pts.length - 1]!, mul(perpLeft(last.u), d)) })
  return out
}

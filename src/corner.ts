/**
 * Corner ends: a direct end whose pads face more than one way (pins on two or more sides of a chip, or one pin
 * peeling off to another side). No single exit suits all of them, so each pad that doesn't face along the path
 * (u) gets its own lead first, and its stub is then built from the lead's end (its virtual pad, facing along u)
 * as for any pad: straight, then one 45° jog onto its lane.
 *
 * - A pad facing 45° off u leaves along its exit and turns once onto u.
 * - A pad facing square to u (a side of the chip) leaves along its exit, turns 90° (two 45° turns) and runs
 *   along u beside the chip.
 * - A pad facing back (the chip's far side) leaves along its exit, turns to run along the far side, past the
 *   chip's corner, and turns again to run along u beside the chip: it wraps round the corner on its side.
 *
 * Each side of the bundle is a chain: its side pads, the one nearest the front first, then the far-side pads
 * that wrap round that corner, the one nearest the corner first. Each next lead runs at least a pitch further
 * out than the last, both beside the chip and along the far side, so the leads nest like rings and never
 * cross. Lanes are ordered by their virtual pads (router.ts step 3): the order round the chip.
 */
import { add, dot, isMultipleOf45, mul, norm, perpLeft, type Pt } from "./geometry"

export interface CornerPad<K> {
  key: K
  pos: Pt
  /** The pad's exit direction (unit, octilinear). */
  e: Pt
  /** How far the pad's copper reaches along e from its centre. */
  half: number
  /** How far the pad's copper reaches along a unit direction from its centre (default: half along ±e, else 0). */
  reach?: (d: Pt) => number
}

export interface CornerLead {
  /** Pad centre → virtual pad (last), the turns between. */
  pts: Pt[]
}

const oct = (d: Pt) => (((Math.round(Math.atan2(d.y, d.x) / (Math.PI / 4)) % 8) + 8) % 8)

/**
 * Leads for the pads at one end that don't face along u (unit, into the bundle). Undefined when the end's pads
 * all face one way (the usual stubs apply), or when a pad faces 135° off u or off the 45° grid.
 */
export function cornerLeads<K>(pads: CornerPad<K>[], u: Pt, pitch: number, lmin: number): Map<K, CornerLead> | undefined {
  if (pads.length < 2 || !isMultipleOf45(u, 1)) return undefined
  if (pads.some((q) => !isMultipleOf45(q.e, 1))) return undefined
  if (new Set(pads.map((q) => oct(q.e))).size < 2) return undefined
  const m = perpLeft(u)
  const kind = (q: CornerPad<K>) => {
    const c = dot(q.e, u)
    return c > 0.99 ? "front" : c > 0.7 ? "diag" : Math.abs(c) < 0.01 ? "side" : c < -0.99 ? "back" : "bad"
  }
  if (pads.some((q) => kind(q) === "bad")) return undefined
  const reach = (q: CornerPad<K>, d: Pt) => (q.reach ? q.reach(d) : Math.abs(dot(q.e, d)) > 0.99 ? q.half : 0)
  const lat = (q: Pt) => dot(q, m)
  const out = new Map<K, CornerLead>()
  const c45 = lmin / Math.SQRT2

  // Pads 45° off u: one class per exit, nested the same way (innermost run first, each next a pitch out).
  const diag = new Map<number, CornerPad<K>[]>()
  for (const q of pads) if (kind(q) === "diag") diag.set(oct(q.e), [...(diag.get(oct(q.e)) ?? []), q])
  for (const group of diag.values()) {
    const e = group[0]!.e
    const sigma = Math.sign(dot(e, m))
    const runLat = (q: CornerPad<K>, a: number) => lat(add(q.pos, mul(e, a)))
    const a0 = (q: CornerPad<K>) => q.half + lmin
    const order = group.map((q) => ({ q, s: sigma * runLat(q, a0(q)), front: dot(q.pos, u) })).sort((a, b) => (Math.abs(a.s - b.s) > 1e-6 ? a.s - b.s : b.front - a.front))
    let last = -Infinity
    for (const { q } of order) {
      let a = a0(q)
      const s = sigma * runLat(q, a)
      if (s < last + pitch - 1e-9) a += (last + pitch - s) / Math.abs(dot(e, m))
      last = sigma * runLat(q, a)
      out.set(q.key, { pts: [q.pos, add(q.pos, mul(e, a))] })
    }
  }

  // Side and back pads: one chain per side of the bundle.
  const sides = pads.filter((q) => kind(q) === "side")
  const backs = pads.filter((q) => kind(q) === "back")
  if (!sides.length && !backs.length) return out
  const mid = pads.reduce((s, q) => s + lat(q.pos), 0) / pads.length
  // The far side's first level: past every pad's copper behind the chip.
  const backBase = Math.max(...pads.map((q) => -dot(q.pos, u) + reach(q, mul(u, -1)))) + lmin
  for (const sigma of [1, -1]) {
    const sm = mul(m, sigma)
    const side = sides.filter((q) => Math.sign(dot(q.e, m)) === sigma).sort((a, b) => dot(b.pos, u) - dot(a.pos, u))
    const back = backs.filter((q) => (sigma > 0 ? lat(q.pos) >= mid : lat(q.pos) < mid)).sort((a, b) => sigma * (lat(b.pos) - lat(a.pos)))
    if (!side.length && !back.length) continue
    // The first run beside the chip: past every pad's copper on this side.
    let last = Math.max(...pads.map((q) => sigma * lat(q.pos) + reach(q, sm))) + lmin - pitch
    for (const q of side) {
      // Out along e to the run's lateral position (less the 45° cut), the cut, then along u.
      const want = Math.max(last + pitch, sigma * lat(q.pos) + q.half + lmin + c45)
      last = want
      const A = add(q.pos, mul(sm, want - sigma * lat(q.pos) - c45))
      out.set(q.key, { pts: [q.pos, A, add(A, mul(norm(add(sm, u)), lmin))] })
    }
    let depth = backBase - pitch
    for (const q of back) {
      depth = Math.max(depth + pitch, -dot(q.pos, u) + q.half + lmin)
      last += pitch
      // Out to the far side's level, cut, along the far side to the run (less two cuts), cut, along u.
      const P1b = add(q.pos, mul(u, -(depth + dot(q.pos, u))))
      const P2 = add(P1b, mul(norm(add(mul(u, -1), sm)), lmin))
      const run = last - c45 - sigma * lat(P2)
      if (run < lmin - 1e-9) return undefined
      const P3 = add(P2, mul(sm, run))
      out.set(q.key, { pts: [q.pos, P1b, P2, P3, add(P3, mul(norm(add(sm, u)), lmin))] })
    }
  }
  return out
}

/** The virtual pad of a lead: where its run along the path starts. */
export const leadEnd = (l: CornerLead): Pt => l.pts[l.pts.length - 1]!

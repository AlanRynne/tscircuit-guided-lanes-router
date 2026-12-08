/**
 * Stub tuning (W4, Phase 2): lengthen the shorter lanes of a bundle inside their stubs, the stretch between
 * the pad and where the lane joins the bundle, until the bundle meets its length rules as tscircuit's DRC
 * checks them: maxLengthSkew across the lanes (and its lengthMatchTo connections), and each lane's min/max
 * length (targetLength ± lengthTolerance arrives as min and max).
 *
 * Length goes in as meanders on a straight of the stub, each within the lane's maxUncoupled budget (the
 * stub's whole length, meanders included). Every candidate is put to the caller's `accept`, which reroutes
 * nothing and only checks: clearance, minimum segment, uncoupled length. Tuning only adds length, so it
 * never touches a lane that already meets the rules; the caller runs it only when a rule is broken.
 *
 * Pure geometry: no tscircuit types, so the pipeline (route, relax, tune, recheck) can run it on its own.
 */
import { count, stage } from "./perf"
import { add, dir, dist, mul, perpLeft, polylineLength, type Pt } from "./geometry"

/** One end of a lane: its stub as built, and longer variants (a longer straight exit) the meanders may use. */
export interface TuneEnd {
  /** Stub polylines from the pad centre to the join point J on the lane line. `variants[0]` is the stub as built. */
  variants: Pt[][]
  /** Segments of a stub before this index take no meander (runs to a tap's vias are on another layer). */
  from: number
  /** How far along the first segment the pad (and a minimum segment after it) reaches: no meander there. */
  keepOut: number
}

export interface TuneLane {
  name: string
  start: TuneEnd
  end: TuneEnd
  /** The lane's points between its two join points (exclusive): the lane length is stub + J…inner…J + stub. */
  inner: Pt[]
  /** Copper of the connection outside the lane that counts in its length (a fanout's trace from the pin to its exit), mm. */
  lead?: number
}

export interface TuneInput {
  lanes: TuneLane[]
  width: number
  clearance: number
  /** Stage 1's minimum segment for this width. */
  minSegment: number
  /** A stub, meanders included, may run this long (the bundle's maxUncoupled). */
  maxUncoupled: number
  /** tscircuit's rules, as the DRC checks them (pad to pad, planar). */
  skewLimit?: number
  minLength?: number
  maxLength?: number
  /** Lengths that can't change but count towards the skew: lengthMatchTo connections routed earlier. */
  fixed?: number[]
  /** Does the bundle stay valid with these stubs (one entry per lane: its start and end stub)? */
  accept: (stubs: { start: Pt[]; end: Pt[] }[]) => boolean
  /** Upper bound on `accept` calls (each is a full clearance check). */
  maxChecks?: number
  /**
   * Match by another measure than planar length (delay, Phase 4 R): each lane's measure with these stubs,
   * and what a mm of meander adds to it on each end (a layer's ps/mm). `skewLimit`, `minLength`, `maxLength`,
   * `fixed`, the window and `before`/`after` are then in `unit`. Default: planar length in mm.
   */
  measure?: TuneMeasure
}

export interface TuneMeasure {
  of: (lane: number, start: Pt[], end: Pt[]) => number
  perMm: (lane: number, end: "start" | "end") => number
  unit: string
}

export interface TuneLaneResult {
  name: string
  start: Pt[]
  end: Pt[]
  /** Length added (mm). */
  added: number
  /** With a `measure`: what it added in that measure's unit. */
  measured?: number
}

export interface TuneResult {
  lanes: TuneLaneResult[]
  /** The window every lane must land in, [lo, hi] (mm); absent when there are no length rules. */
  window?: [number, number]
  /** Lengths (or the measure) before and after. */
  before: number[]
  after: number[]
  /** Why a lane couldn't be tuned into the window (by lane name). */
  shortfall: { name: string; need: number; reason: string }[]
  checks: number
}

const EPS = 1e-6

export const laneLength = (l: TuneLane, start: Pt[], end: Pt[]) =>
  (l.lead ?? 0) + polylineLength(start) + polylineLength([start[start.length - 1]!, ...l.inner, end[end.length - 1]!]) + polylineLength(end)

/**
 * The window every lane's final length must land in. Lanes only get longer, so the window starts no lower
 * than the longest lane less the skew limit, and no higher than the shortest fixed connection plus it.
 */
export function lengthWindow(lengths: number[], r: Pick<TuneInput, "skewLimit" | "minLength" | "maxLength" | "fixed">): [number, number] | undefined {
  const s = r.skewLimit
  const fixed = r.fixed ?? []
  if (s === undefined && r.minLength === undefined && r.maxLength === undefined) return undefined
  const maxL = Math.max(...lengths)
  const lo = Math.max(r.minLength ?? -Infinity, s !== undefined ? Math.max(maxL, ...fixed) - s : -Infinity)
  const hi = Math.min(r.maxLength ?? Infinity, s !== undefined ? Math.min(lo + s, ...fixed.map((f) => f + s)) : Infinity)
  return [lo, hi]
}

/* ---- Meander shapes ---- */

/**
 * One meander (a bump to one side of a straight), 45° corners only. Low ones are trapezoids with 45° legs;
 * taller ones rise square between 45° cuts. `gain` is the length it adds over the straight it replaces.
 */
export interface Bump {
  h: number
  span: number
  gain: number
  /** Points, base start to base end, at (along, out) offsets. */
  shape: [number, number][]
}

export function bumpFor(gain: number, c: number, top: number, lmin: number): Bump {
  const trapGain = (h: number) => 2 * h * (Math.SQRT2 - 1)
  const tallMin = 2 * c + lmin
  const tallGain = (h: number) => 2 * h - 4 * c * (2 - Math.SQRT2)
  if (gain <= tallGain(tallMin) + EPS) {
    const h = Math.max(c, gain / (2 * (Math.SQRT2 - 1)))
    return { h, span: 2 * h + top, gain: trapGain(h), shape: [[0, 0], [h, h], [h + top, h], [2 * h + top, 0]] }
  }
  const h = (gain + 4 * c * (2 - Math.SQRT2)) / 2
  return {
    h,
    span: 4 * c + top,
    gain: tallGain(h),
    shape: [[0, 0], [c, c], [c, h - c], [2 * c, h], [2 * c + top, h], [3 * c + top, h - c], [3 * c + top, c], [4 * c + top, 0]],
  }
}

/** A stub with `k` meanders on segment `seg`, centred in its free stretch, on `side` (+1 left, -1 right, 0 alternating). */
interface Placement {
  pts: Pt[]
  gain: number
  h: number
  k: number
}

function placeMeanders(stub: Pt[], seg: number, lo: number, hi: number, gain: number, k: number, side: number, g: { c: number; top: number; spacing: number; lmin: number }): Placement | undefined {
  const A = stub[seg]!
  const B = stub[seg + 1]!
  const L = dist(A, B)
  if (L < EPS) return undefined
  const bump = bumpFor(gain / k, g.c, g.top, g.lmin)
  const span = k * bump.span + (k - 1) * g.spacing
  const free = L - hi - lo
  if (span > free + EPS) return undefined
  const t = dir(A, B)
  const n = perpLeft(t)
  let s = lo + (free - span) / 2
  const out: Pt[] = []
  for (let i = 0; i < k; i++) {
    const sd = side === 0 ? (i % 2 ? -1 : 1) : side
    for (const [a, o] of bump.shape) out.push(add(add(A, mul(t, s + a)), mul(n, sd * o)))
    s += bump.span + g.spacing
  }
  return { pts: [...stub.slice(0, seg + 1), ...out, ...stub.slice(seg + 1)], gain: k * bump.gain, h: bump.h, k }
}

/** Every way to add about `gain` to one end, lowest meanders first. */
function candidates(end: TuneEnd, gain: number, maxUncoupled: number, g: { c: number; top: number; spacing: number; lmin: number }): Placement[] {
  const out: Placement[] = []
  for (const stub of end.variants) {
    const budget = maxUncoupled - polylineLength(stub)
    for (let seg = end.from; seg < stub.length - 1; seg++) {
      const lo = seg === 0 ? end.keepOut : g.lmin
      for (let k = 1; k <= 12; k++)
        for (const side of k > 1 ? [1, -1, 0] : [1, -1]) {
          const p = placeMeanders(stub, seg, lo, g.lmin, gain, k, side, g)
          if (!p) continue
          // A longer exit moves J along the lane line: that length comes off the lane, so only the meander counts.
          if (polylineLength(p.pts) - polylineLength(stub) > budget + EPS) continue
          out.push(p)
        }
    }
  }
  // Fewest meanders first (a tidy stub), then the lowest, then the shortest stub.
  return out.sort((a, b) => a.k - b.k || a.h - b.h || a.pts.length - b.pts.length)
}

/**
 * Lengthen the lanes that fall short of the window, one lane at a time, shortest first. A lane's gain goes
 * on one end, the other, or half on each, whichever the caller accepts first with the lowest meanders.
 */
export function tuneStubs(input: TuneInput): TuneResult {
  return stage("tune", () => tuneStubsTimed(input))
}

function tuneStubsTimed(input: TuneInput): TuneResult {
  const { lanes, minSegment: lmin } = input
  const m = input.measure
  const unit = m?.unit ?? "mm"
  const measure = (i: number, start: Pt[], end: Pt[]) => (m ? m.of(i, start, end) : laneLength(lanes[i]!, start, end))
  const perMm = (i: number, end: "start" | "end") => (m ? m.perMm(i, end) : 1)
  const state = lanes.map((l) => ({ start: l.start.variants[0]!, end: l.end.variants[0]! }))
  const before = lanes.map((_, i) => measure(i, state[i]!.start, state[i]!.end))
  const window = lengthWindow(before, input)
  const shortfall: TuneResult["shortfall"] = []
  let checks = 0
  const maxChecks = input.maxChecks ?? 400
  const g = {
    lmin,
    c: lmin / Math.SQRT2 + 1e-4,
    top: Math.max(lmin, input.width + input.clearance),
    spacing: Math.max(lmin, input.width + input.clearance),
  }
  const added = lanes.map(() => 0)
  const measured = lanes.map(() => 0)
  if (window) {
    const [lo, hi] = window
    const maxL = Math.max(...before)
    // Aim for the middle of what's left: the longest lane (or the minimum, plus a little) caps it.
    const top = Math.min(hi, Math.max(maxL, lo + 0.1))
    const aim = (lo + top) / 2
    const order = lanes.map((_, i) => i).sort((a, b) => before[a]! - before[b]! || (lanes[a]!.name < lanes[b]!.name ? -1 : 1))
    if (hi < lo - EPS || maxL > hi + EPS) {
      for (const i of order)
        if (before[i]! < lo - EPS || before[i]! > hi + EPS)
          shortfall.push({ name: lanes[i]!.name, need: lo - before[i]!, reason: hi < lo ? "the rules leave no length that meets them all" : `the longest lane is already ${(maxL - hi).toFixed(3)} ${unit} over what the rules allow, and tuning only adds length` })
    } else
      for (const i of order) {
        const L0 = before[i]!
        if (L0 >= lo - EPS) continue
        const lane = lanes[i]!
        const need = aim - L0
        const ok = (L: number) => L >= lo + EPS && L <= hi - EPS
        let done = false
        // Split the gain: all at the start, all at the end, then half each.
        for (const [fs, fe] of [[1, 0], [0, 1], [0.5, 0.5]] as const) {
          if (done || checks >= maxChecks) break
          const sC = fs ? candidates(lane.start, (need * fs) / perMm(i, "start"), input.maxUncoupled, g).slice(0, 8) : [{ pts: state[i]!.start, gain: 0, h: 0, k: 0 }]
          for (const s of sC) {
            if (done || checks >= maxChecks) break
            const eC = fe ? candidates(lane.end, (need * fe) / perMm(i, "end"), input.maxUncoupled, g).slice(0, 8) : [{ pts: state[i]!.end, gain: 0, h: 0, k: 0 }]
            for (const e of eC) {
              if (checks >= maxChecks) break
              const L = measure(i, s.pts, e.pts)
              if (!ok(L)) continue
              const next = state.map((x, k) => (k === i ? { start: s.pts, end: e.pts } : x))
              checks++
              count("tuneChecks")
              if (!input.accept(next)) continue
              state[i] = next[i]!
              added[i] = laneLength(lane, s.pts, e.pts) - laneLength(lane, lane.start.variants[0]!, lane.end.variants[0]!)
              measured[i] = L - L0
              done = true
              break
            }
          }
        }
        if (!done) {
          const most = Math.max(
            0,
            ...[lane.start, lane.end].map((end) => Math.max(...end.variants.map((v) => input.maxUncoupled - polylineLength(v)))),
          )
          shortfall.push({
            name: lane.name,
            need: lo - L0,
            reason:
              checks >= maxChecks
                ? "tuning gave up after its check budget"
                : `no meander of ${(lo - L0).toFixed(3)} ${unit} or more fits its stubs clear of other copper (at most ${most.toFixed(2)} mm of maxUncoupled ${+input.maxUncoupled.toFixed(3)} mm left on a stub)`,
          })
        }
      }
  }
  const after = lanes.map((_, i) => measure(i, state[i]!.start, state[i]!.end))
  return {
    lanes: lanes.map((l, i) => ({ name: l.name, start: state[i]!.start, end: state[i]!.end, added: added[i]!, ...(m ? { measured: measured[i]! } : {}) })),
    ...(window ? { window } : {}),
    before,
    after,
    shortfall,
    checks,
  }
}

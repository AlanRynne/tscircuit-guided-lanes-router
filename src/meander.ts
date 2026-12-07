/**
 * Bus tuning zones (W4, Phase 4 N): where stub tuning (src/tune.ts) can't absorb a bus's skew, the bus fans
 * out to a wider pitch on one straight of its guide, each short lane gets accordion meanders sized to what
 * it lacks, and the bus closes back to its exact pitch. Lanes outside the zone are untouched.
 *
 * Pure geometry in a zone's own frame: `s` runs along the straight from the zone's start, `l` across it
 * (+ left, the lanes' offsets from the guide). The router places the zone on a straight and checks it.
 *
 * The fan: lanes keep their order. One lane (the longest, which needs no length) stays put; the others move
 * away from it, each gap growing to fit the meanders either side of it, so every lane moves out at least as
 * far as the one inside it. Each lane leaves with one 45° jog; a lane starts its jog (√2 − 1) × its gap to the
 * inner lane before that one does, which keeps the two diagonals exactly a gap apart. The fan's 45° jogs add
 * 2·|shift|·(√2 − 1) to each lane, and the lanes that move farthest are those that needed length anyway.
 *
 * Meanders are the same 45° bumps stub tuning uses (`bumpFor`), alternating sides, the same height on a lane,
 * spaced and topped at least a trace width plus clearance (or the minimum segment) so a lane's loops keep
 * clearance to each other; neighbours' gaps are sized so their loops keep it too.
 */
import { add, dir, dist, dot, mul, perpLeft, sub, type Pt } from "./geometry"
import { lengthWindow, bumpFor, type Bump } from "./tune"

export interface ZoneLaneIn {
  name: string
  /** Offset across the straight (+ left), as the lane runs into the zone. */
  offset: number
  /** The lane's pad-to-pad length before the zone. */
  length: number
}

export interface ZoneInput {
  lanes: ZoneLaneIn[]
  width: number
  clearance: number
  /** Stage 1's minimum segment for this width. */
  minSegment: number
  /** Highest a meander may rise from its lane (mm). */
  amplitude: number
  /** Least centre-to-centre distance between a lane's own neighbouring loops (mm); at least width + clearance. */
  spacing?: number
  /** Zone length along the straight, fan-out and fan-in included (mm). Default: as short as the meanders allow. */
  length?: number
  /** tscircuit's rules, as the DRC checks them (pad to pad, planar). */
  skewLimit?: number
  minLength?: number
  maxLength?: number
  /** Lengths that can't change but count towards the skew (lengthMatchTo connections). */
  fixed?: number[]
  /** The lane (by name) that stays put while the others fan out from it. Default the longest. */
  pivot?: string
  /** Shift the whole bus sideways by this much in the zone (mm, + left): every lane gains 2·|shift|·(√2 − 1) alike. */
  common?: number
}

export interface ZoneLanePlan {
  name: string
  offset: number
  /** The lane's offset inside the zone. */
  zoneOffset: number
  /** Meanders on the lane, and how high each rises (mm). */
  bumps: number
  amplitude: number
  /** Length the zone adds to the lane: its fan jogs and its meanders (mm). */
  added: number
  /** The lane's path through the zone, (s, l) in the zone's frame; empty when the zone leaves the lane straight. */
  pts: [number, number][]
}

export interface ZonePlan {
  /** The zone's length along the straight (mm). */
  length: number
  /** Where the meanders run, along the zone (mm from its start). */
  meanders: [number, number]
  lanes: ZoneLanePlan[]
  /** Every lane centre's extent across the zone where it is widest: lane centres and meander crests (mm). */
  envelope: number[]
  /** The length every lane must land in. */
  window?: [number, number]
  /** Lanes the zone can't bring into the window, and why. */
  shortfall: { name: string; need: number; reason: string }[]
}

const EPS = 1e-9
const K_MAX = 400

/** The meander geometry a zone uses, from the trace width, clearance and minimum segment. */
export function meanderGeometry(width: number, clearance: number, lmin: number, spacing?: number) {
  const s = Math.max(lmin, width + clearance, spacing ?? 0)
  return { lmin, c: lmin / Math.SQRT2 + 1e-4, top: s, spacing: s }
}
type Geo = ReturnType<typeof meanderGeometry>

const spanOf = (k: number, b: Bump, g: Geo) => k * b.span + (k - 1) * g.spacing

/** The least length one meander adds (a low trapezoid with legs of the minimum segment). */
export const minMeanderGain = (g: Geo) => bumpFor(0, g.c, g.top, g.lmin).gain

/** `k` equal bumps adding exactly `gain`, or undefined when a bump that small can't be drawn. */
function bumpsFor(gain: number, k: number, g: Geo): Bump | undefined {
  const b = bumpFor(gain / k, g.c, g.top, g.lmin)
  return Math.abs(b.gain * k - gain) < 1e-7 ? b : undefined
}

/** The shortest run that adds `gain` with bumps no higher than `cap` (Infinity when none does). */
function shortestRun(gain: number, cap: number, g: Geo): number {
  if (gain < EPS) return 0
  for (let k = 1; k <= K_MAX; k++) {
    const b = bumpsFor(gain, k, g)
    if (!b) return Infinity
    if (b.h <= cap + EPS) return spanOf(k, b, g)
  }
  return Infinity
}

/** The lowest bumps adding `gain` within a run of `M` (and no higher than `cap`). */
function lowestBumps(gain: number, M: number, cap: number, g: Geo): { k: number; bump: Bump } | undefined {
  let best: { k: number; bump: Bump } | undefined
  for (let k = 1; k <= K_MAX; k++) {
    const b = bumpsFor(gain, k, g)
    if (!b || spanOf(k, b, g) > M + EPS) break
    if (b.h <= cap + EPS) best = { k, bump: b }
  }
  return best
}

/**
 * The length every lane lands in, and each lane's gain. A meander adds at least `gMin`, so a lane just short
 * of the window can't be nudged into it; the window's top is then raised (within the rules) until every lane
 * either sits in it or is at least `gMin` below its top.
 */
function targets(lengths: number[], r: Pick<ZoneInput, "skewLimit" | "minLength" | "maxLength" | "fixed">, gMin: number) {
  const fixed = r.fixed ?? []
  const base = lengthWindow(lengths, r)
  if (!base) return undefined
  const maxL = Math.max(...lengths)
  const fits = (lo: number, hi: number) =>
    hi >= lo - EPS && fixed.every((f) => r.skewLimit === undefined || (f >= lo - 1e-8 && f <= hi + 1e-8)) && lengths.every((L) => L <= hi + EPS && (L >= lo - EPS || L <= hi - gMin - 1e-7))
  let window: [number, number] = base
  if (r.skewLimit !== undefined && !fits(...base)) {
    const s = r.skewLimit
    const T0 = Math.max(maxL, ...fixed)
    const Tmax = Math.min(r.maxLength ?? Infinity, ...fixed.map((f) => f + s))
    const cands = [T0, ...lengths.map((L) => L + gMin + 1e-6 + 1e-7).filter((T) => T > T0)].sort((a, b) => a - b)
    for (const T of cands) {
      if (T > Tmax + EPS) break
      const w: [number, number] = [Math.max(r.minLength ?? -Infinity, T - s), Math.min(r.maxLength ?? Infinity, T)]
      if (fits(...w)) {
        window = w
        break
      }
    }
  }
  const [lo, hi] = window
  const top = Math.min(hi, Math.max(maxL, lo + 0.1))
  const aim = (lo + Math.max(top, lo)) / 2
  const gains = lengths.map((L) => {
    if (L >= lo - EPS && L <= hi + EPS) return 0
    if (L > hi) return NaN
    const g = Math.min(Math.max(aim - L, gMin), hi - L - 1e-7)
    return g >= gMin - 1e-12 && L + g >= lo - EPS ? Math.max(g, gMin) : NaN
  })
  return { window, gains }
}

/** Lane offsets in the zone for these meander heights (lanes sorted by offset; `pivot` stays put). */
function layout(offsets: number[], heights: number[], pivot: number, g: Geo, width: number, clearance: number, common = 0) {
  const n = offsets.length
  const jogMin = g.lmin / Math.SQRT2 + 1e-6
  const extra = offsets.slice(0, -1).map((d, i) => {
    const gap = offsets[i + 1]! - d
    const want = heights[i]! + heights[i + 1]! + width + clearance
    const more = want - gap
    return more <= EPS ? 0 : Math.max(more, jogMin)
  })
  const D = offsets.slice()
  for (let i = pivot + 1; i < n; i++) D[i] = D[i - 1]! + (offsets[i]! - offsets[i - 1]!) + extra[i - 1]!
  for (let i = pivot - 1; i >= 0; i--) D[i] = D[i + 1]! - (offsets[i + 1]! - offsets[i]!) - extra[i]!
  // A common shift moves the whole bus sideways as a block: every lane gains the same length from it.
  for (let i = 0; i < n; i++) D[i]! += common
  const shift = D.map((x, i) => x - offsets[i]!)
  // A jog shorter than the minimum segment can't be drawn.
  const feasible = shift.every((x) => Math.abs(x) < EPS || Math.abs(x) >= jogMin - 1e-9)
  // Stagger: shifts only grow towards +, so of two neighbours moving the same way the one moving farther starts
  // its jog (√2 − 1) × their gap earlier, which keeps the two jogs a gap apart. Lanes moving + are chained
  // upwards, lanes moving − downwards.
  const lead = offsets.map(() => 0)
  let acc = 0
  for (let i = 0; i < n; i++) {
    if (shift[i]! <= EPS) continue
    acc = i > 0 && shift[i - 1]! > EPS ? acc + (Math.SQRT2 - 1) * (offsets[i]! - offsets[i - 1]!) + 1e-4 : 0
    lead[i] = acc
  }
  acc = 0
  for (let i = n - 1; i >= 0; i--) {
    if (shift[i]! >= -EPS) continue
    acc = i < n - 1 && shift[i + 1]! < -EPS ? acc + (Math.SQRT2 - 1) * (offsets[i + 1]! - offsets[i]!) + 1e-4 : 0
    lead[i] = acc
  }
  // The lanes that lead most start first: a lane's jog starts at (most lead) − its lead.
  const maxLead = Math.max(0, ...lead)
  const start = lead.map((x, i) => (Math.abs(shift[i]!) < EPS ? 0 : maxLead - x))
  const fan = feasible ? Math.max(0, ...shift.map((x, i) => (Math.abs(x) < EPS ? 0 : start[i]! + Math.abs(x)))) : Infinity
  const fanGain = shift.map((x) => 2 * Math.abs(x) * (Math.SQRT2 - 1))
  return { D, shift, start, fan, fanGain }
}

/**
 * Plan a tuning zone for lanes running parallel along one straight: the zone's length, each lane's path
 * through it, and the envelope it needs. Lane lengths after the zone land in the window the rules give
 * (`window`), or the lane is in `shortfall`.
 */
export function planZone(input: ZoneInput): ZonePlan {
  const g = meanderGeometry(input.width, input.clearance, input.minSegment, input.spacing)
  const gMin = minMeanderGain(g)
  const lmin = input.minSegment
  const order = input.lanes.map((_, i) => i).sort((a, b) => input.lanes[a]!.offset - input.lanes[b]!.offset)
  const lanes = order.map((i) => input.lanes[i]!)
  const offsets = lanes.map((l) => l.offset)
  const lengths = lanes.map((l) => l.length)
  const n = lanes.length
  // The pivot: the longest lane (it needs no length); of equals, the one nearest the middle.
  const maxL = Math.max(...lengths)
  let pivot = 0
  for (let i = 0; i < n; i++)
    if (lengths[i]! > maxL - 1e-6 && (lengths[pivot]! < maxL - 1e-6 || Math.abs(i - (n - 1) / 2) < Math.abs(pivot - (n - 1) / 2))) pivot = i
  if (input.pivot !== undefined && lanes.some((l) => l.name === input.pivot)) pivot = lanes.findIndex((l) => l.name === input.pivot)
  const cap = input.amplitude
  const shortfall: ZonePlan["shortfall"] = []

  const fixedLen = input.length
  const runFor = (gains: number[], heights: number[], fan: number) =>
    fixedLen !== undefined ? fixedLen - 2 * fan - 2 * lmin : Math.max(0, ...gains.map((x, i) => (Number.isNaN(x) ? 0 : shortestRun(x, heights[i]!, g))))

  // Fix the meander heights first (they only grow, so this settles), then the gains at that layout.
  let heights = offsets.map(() => 0)
  let lay = layout(offsets, heights, pivot, g, input.width, input.clearance, input.common ?? 0)
  for (let iter = 0; iter < 12; iter++) {
    const t = targets(lengths.map((L, i) => L + lay.fanGain[i]!), input, gMin)
    if (!t) break
    const M = runFor(t.gains, heights.map(() => cap), lay.fan)
    const next = t.gains.map((x, i) => {
      if (Number.isNaN(x) || x < EPS) return heights[i]!
      const b = lowestBumps(x, M, cap, g)
      return Math.max(heights[i]!, b ? b.bump.h : cap)
    })
    const same = next.every((h, i) => Math.abs(h - heights[i]!) < 1e-7)
    heights = next
    lay = layout(offsets, heights, pivot, g, input.width, input.clearance, input.common ?? 0)
    if (same) break
  }
  if (!Number.isFinite(lay.fan)) return { length: Infinity, meanders: [0, 0], lanes: [], envelope: [], shortfall: [] }
  const t = targets(lengths.map((L, i) => L + lay.fanGain[i]!), input, gMin)
  const gains = t?.gains ?? lengths.map(() => 0)
  const M = Math.max(0, runFor(gains, heights, lay.fan))
  const m0 = lay.fan + lmin
  const m1 = m0 + M
  const total = m1 + lmin + lay.fan

  const plans: ZoneLanePlan[] = lanes.map((lane, i) => {
    const d = offsets[i]!
    const D = lay.D[i]!
    const sh = Math.abs(lay.shift[i]!)
    let gain = gains[i]!
    let bumps: { k: number; bump: Bump } | undefined
    if (Number.isNaN(gain)) {
      const L = lengths[i]! + lay.fanGain[i]!
      shortfall.push({
        name: lane.name,
        need: t ? t.window[0] - L : 0,
        reason: t && L > t.window[1] ? "it is already longer than the rules allow, and tuning only adds length" : `no meander adds the ${t ? (t.window[0] - L).toFixed(3) : "?"} mm to ${t ? (t.window[1] - L).toFixed(3) : "?"} mm it needs (the least a meander adds is ${gMin.toFixed(3)} mm)`,
      })
      gain = 0
    } else if (gain > EPS) {
      bumps = Number.isFinite(M) ? lowestBumps(gain, M, heights[i]!, g) : undefined
      if (!bumps) {
        shortfall.push({
          name: lane.name,
          need: gain,
          reason: Number.isFinite(M)
            ? `${gain.toFixed(3)} mm of meanders don't fit a ${M.toFixed(2)} mm run at most ${heights[i]!.toFixed(2)} mm high${fixedLen !== undefined ? "; lengthen the zone" : ""}`
            : `no meanders at most ${heights[i]!.toFixed(2)} mm high add exactly ${gain.toFixed(3)} mm; raise tune.amplitude`,
        })
        gain = 0
      }
    }
    const pts: [number, number][] = []
    if (sh > EPS) pts.push([lay.start[i]!, d], [lay.start[i]! + sh, D])
    if (bumps) {
      const span = spanOf(bumps.k, bumps.bump, g)
      let s = m0 + (M - span) / 2
      for (let k = 0; k < bumps.k; k++) {
        const side = k % 2 ? -1 : 1
        for (const [a, o] of bumps.bump.shape) pts.push([s + a, D + side * o])
        s += bumps.bump.span + g.spacing
      }
    }
    if (sh > EPS) pts.push([total - lay.start[i]! - sh, D], [total - lay.start[i]!, d])
    return {
      name: lane.name,
      offset: d,
      zoneOffset: D,
      bumps: bumps?.k ?? 0,
      amplitude: bumps?.bump.h ?? 0,
      added: lay.fanGain[i]! + (bumps ? bumps.k * bumps.bump.gain : 0),
      pts,
    }
  })
  const envelope = plans.flatMap((p) => (p.bumps ? [p.zoneOffset - (p.bumps > 1 ? p.amplitude : 0), p.zoneOffset, p.zoneOffset + p.amplitude] : [p.zoneOffset]))
  // Back to the caller's lane order.
  const back = input.lanes.map((l) => plans.find((p) => p.name === l.name)!)
  return { length: total, meanders: [m0, m1], lanes: back, envelope, ...(t ? { window: t.window } : {}), shortfall }
}

/**
 * Plans for a zone at a few meander heights up to `input.amplitude`, best first: taller meanders make a shorter
 * run but a wider bus and a longer fan, so the best is the shortest zone plus its width. The router takes the
 * first that fits the board.
 */
export function planZones(input: ZoneInput): ZonePlan[] {
  const g = meanderGeometry(input.width, input.clearance, input.minSegment, input.spacing)
  const hs = [...new Set([1, 0.8, 0.65, 0.5, 0.4, 0.3, 0.22, 0.15].map((f) => Math.max(g.c, input.amplitude * f)).map((h) => +h.toFixed(4)))]
  const width = (p: ZonePlan) => Math.max(...p.envelope) - Math.min(...p.envelope)
  // Which lane stays put: the longest by default, but on a bus whose lanes need much the same, fanning out
  // from the middle adds less length the lanes don't need. On a wide bus a sample of lanes is tried.
  const names = input.lanes.map((l) => l.name)
  const sample = names.length <= 12 ? names : [...new Set([0, 1, 2, 3, 4, 6, 8].map((k) => names[Math.round((k / 8) * (names.length - 1))]!))]
  const pivots = input.pivot !== undefined ? [input.pivot] : sample
  // What every lane needs alike can go in as a block shift of the whole bus (no fan, no skew): try that too.
  const g0 = targets(input.lanes.map((l) => l.length), input, minMeanderGain(g))?.gains ?? []
  const least = g0.length && g0.every((x) => !Number.isNaN(x) && x > EPS) ? Math.min(...g0) : 0
  const block = least / (2 * (Math.SQRT2 - 1))
  const commons = input.common !== undefined ? [input.common] : block > g.lmin / Math.SQRT2 ? [0, block, -block] : [0]
  return hs
    .flatMap((amplitude) => commons.flatMap((common) => pivots.map((pivot) => planZone({ ...input, amplitude, pivot, common }))))
    .filter((p) => Number.isFinite(p.length))
    .filter((p, i, all) => all.findIndex((q) => q.length === p.length && width(q) === width(p)) === i)
    .sort((a, b) => a.shortfall.length - b.shortfall.length || a.length + width(a) - (b.length + width(b)))
}

/* ---- Placing a zone on a routed bundle ---- */

/** A stretch of one straight of the guide that every lane runs along straight, and each lane's offset there. */
export interface ZoneStraight {
  /** Index of the guide's straight (centerline segment). */
  k: number
  /** Its start and direction; `s` is measured from `origin` along `u`, offsets to its left. */
  origin: Pt
  u: Pt
  /** The free stretch, along the straight (mm), a minimum segment clear of each lane's bends, joins and vias. */
  from: number
  to: number
  /** Each lane's offset there, in the lanes' order. */
  offsets: number[]
}

/**
 * The stretches of the guide where every lane runs one straight, parallel to the guide: where a zone can go.
 * `cores` are the lanes between their join points (stubs excluded), so a zone never reaches a stub.
 */
export function zoneStraights(centerline: Pt[], cores: Pt[][], lmin: number, maxLateral: number): ZoneStraight[] {
  const out: ZoneStraight[] = []
  for (let k = 0; k < centerline.length - 1; k++) {
    const O = centerline[k]!
    const u = dir(O, centerline[k + 1]!)
    const n = perpLeft(u)
    const Lk = dist(O, centerline[k + 1]!)
    let pieces: { a: number; b: number; offs: number[] }[] = [{ a: 0, b: Lk, offs: [] }]
    for (const core of cores) {
      const ivs: { a: number; b: number; l: number }[] = []
      for (let j = 0; j < core.length - 1; j++) {
        const A = core[j]!
        const B = core[j + 1]!
        if (dist(A, B) < 1e-9 || dot(dir(A, B), u) < 1 - 1e-9) continue
        const l = dot(sub(A, O), n)
        if (Math.abs(l) > maxLateral) continue
        ivs.push({ a: dot(sub(A, O), u) + lmin, b: dot(sub(B, O), u) - lmin, l })
      }
      const next: typeof pieces = []
      for (const p of pieces)
        for (const iv of ivs) {
          const a = Math.max(p.a, iv.a)
          const b = Math.min(p.b, iv.b)
          if (b - a > 1e-6) next.push({ a, b, offs: [...p.offs, iv.l] })
        }
      pieces = next
      if (!pieces.length) break
    }
    for (const p of pieces) out.push({ k, origin: O, u, from: p.a, to: p.b, offsets: p.offs })
  }
  return out
}

/** World points of one lane's path through a zone starting `s0` along a straight. */
export const zoneToWorld = (st: Pick<ZoneStraight, "origin" | "u">, s0: number, pts: [number, number][]): Pt[] =>
  pts.map(([s, l]) => add(add(st.origin, mul(st.u, s0 + s)), mul(perpLeft(st.u), l)))

/** Splice a lane's zone points into its core: into the straight that holds both ends. Undefined when none does. */
export function spliceZone(core: Pt[], pts: Pt[]): Pt[] | undefined {
  if (!pts.length) return core
  const A = pts[0]!
  const B = pts[pts.length - 1]!
  const onSeg = (q: Pt, a: Pt, b: Pt) => Math.abs(dist(a, q) + dist(q, b) - dist(a, b)) < 1e-6
  const j = core.findIndex((a, i) => i < core.length - 1 && onSeg(A, a, core[i + 1]!) && onSeg(B, a, core[i + 1]!) && dist(a, A) < dist(a, B))
  if (j < 0) return undefined
  return [...core.slice(0, j + 1), ...pts, ...core.slice(j + 1)]
}

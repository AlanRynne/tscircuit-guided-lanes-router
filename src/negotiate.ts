import { GuidedLanesError } from "./errors"
import { type Pt, cross, dir, dist, dot, perpLeft, sub } from "./geometry"
import { bundleLabel, resolveBundle, type CopperSeg, type ResolvedBundle, type RoutedBundle } from "./bundle"
import { cleanPath } from "./path"
import type { BundleConfig, GuidedPt, NegotiationReport, SimpleRouteJsonInput } from "./types"
import { layerChanges } from "./viarow"

/**
 * Bundle-to-bundle negotiation (plan W6, Phase 4 Q).
 *
 * Bundles in one phase used to route one at a time in config order, each earlier one a fixed obstacle, so the
 * result depended on the order they were listed in. Here they route in a canonical order (the costliest first:
 * lanes × pad-to-pad length, then label), so listing them differently gives the same route; and when a bundle
 * can't route because of one already routed, the two negotiate:
 *
 *  0. a local shove first: a tap line whose lane runs into a pad tries tapping another straight of its guide;
 *  1. shove: push the cheaper bundle's guide sideways, off the other's copper (a straight of the guide moves
 *     square to itself, its neighbours keep their directions), and route it again through the whole pipeline
 *     (stage 1, relax, recheck); then the other bundle;
 *  2. rip-up: route the failing bundle without the blocker, then route the blocker again around it (a planned
 *     tree replans; a drawn guide may in turn negotiate).
 *
 * Rounds are bounded. Every route kept has passed stage 1's checks against everything routed with it, so a
 * negotiated result has no more errors than routing in order; when negotiation can't route every bundle the
 * solver falls back to routing in config order, as before, so it never routes fewer lines.
 *
 * Pure module: the route function is injected (the solver passes the relax pipeline).
 */

/** Route one bundle against `routed` (copper of the other bundles kept so far). Throws on failure. */
export type RouteOneFn = (cfg: BundleConfig, index: number, routed: CopperSeg[]) => RoutedBundle

export interface NegotiateInput {
  srj: SimpleRouteJsonInput
  bundles: BundleConfig[]
  route: RouteOneFn
  /** Negotiation actions allowed in all (default 3 per bundle, at least 4). */
  maxRounds?: number
}

export interface NegotiateResult {
  /** By config index. */
  routed: RoutedBundle[]
  /** By config index. */
  stats: NegotiationReport[]
  /** The order bundles were first routed in (config indices). */
  order: number[]
  /** Each bundle's config as routed (a shove changes its path or tap points). */
  cfgs: BundleConfig[]
}

/** How far past the clearance a shove moves, tried in turn (mm, and in pitches of the shoved bundle). */
const SHOVE_MARGINS = [0.02, 0.5, 1, 2]
/** Tap moves tried per failure, at most. */
const TAP_TRIES = 24

/** Lanes × mean pad-to-pad distance: what a rip-up costs to redo, and the canonical order's key. */
export function bundleCost(srj: SimpleRouteJsonInput, cfg: BundleConfig, index: number): number {
  let rb: ResolvedBundle
  try {
    rb = resolveBundle(srj, cfg, index)
  } catch {
    return 0
  }
  const lens = rb.connections.map((c) => {
    const p = c.pointsToConnect
    let best = 0
    for (let i = 0; i < p.length; i++) for (let j = i + 1; j < p.length; j++) best = Math.max(best, dist(p[i]!, p[j]!))
    return best
  })
  const mean = lens.reduce((s, l) => s + l, 0) / Math.max(1, lens.length)
  return rb.connections.length * mean
}

/**
 * The order bundles route in: saved routes replayed first (savedFirst), then costliest first, then by label, then by
 * config index, with `before` moving a bus ahead of those it names (D-031). Independent of listing order.
 */
export function canonicalOrder(srj: SimpleRouteJsonInput, bundles: BundleConfig[]): number[] {
  const keyed = bundles.map((b, i) => ({ i, cost: bundleCost(srj, b, i), label: bundleLabel(b, i) }))
  // Costs are rounded so a float wobble can't swap two equal bundles.
  keyed.sort((a, b) => Math.round(b.cost * 1e6) - Math.round(a.cost * 1e6) || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0) || a.i - b.i)
  return savedFirst(bundles, beforeHints(bundles, afterMatched(srj, bundles, keyed.map((k) => k.i))))
}

/**
 * A bus replayed from its saved routes (src/saved.ts) is fixed copper: it doesn't depend on what routes before it,
 * and everything else must route around it. So replayed buses go first (in the order given), and the rest keep theirs.
 */
export function savedFirst(bundles: BundleConfig[], order: number[]): number[] {
  const fixed = (i: number) => bundles[i]!.replay !== undefined
  return [...order.filter(fixed), ...order.filter((i) => !fixed(i))]
}

/**
 * `before` on a bus (brief D-031): it moves just ahead of the first bus it names (a part `BUS/2` counts as its bus).
 * A bus that names one already behind it stays where it is. Saved routes still go first (savedFirst).
 */
export function beforeHints(bundles: BundleConfig[], order: number[]): number[] {
  const out = order.slice()
  const label = (i: number) => bundleLabel(bundles[i]!, i)
  for (const i of order) {
    const names = bundles[i]!.before
    if (!names?.length || bundles[i]!.replay !== undefined) continue
    const at = out.indexOf(i)
    const first = Math.min(...out.flatMap((j, k) => (names.includes(label(j).replace(/\/\d+$/, "")) && bundles[j]!.replay === undefined ? [k] : [])))
    if (!Number.isFinite(first) || first > at) continue
    out.splice(at, 1)
    out.splice(first, 0, i)
  }
  return out
}

/**
 * A bus whose lengthMatchTo names another bundle's connections (a data bus and its strobe pair) is tuned to
 * their lengths, so it routes after that bundle: move each such bus just past the last bundle it matches.
 */
function afterMatched(srj: SimpleRouteJsonInput, bundles: BundleConfig[], order: number[]): number[] {
  const owns = bundles.map((b, i) => {
    try {
      return new Set(resolveBundle(srj, b, i).connections.map((c) => c.name))
    } catch {
      return new Set<string>()
    }
  })
  const label = (i: number) => bundleLabel(bundles[i]!, i)
  const deps = bundles.map((b, i) => {
    const bus = b.bus !== undefined ? (srj.buses ?? []).find((x) => x.busId === label(i) || x.name === label(i)) : undefined
    const names = bus?.lengthMatchToConnectionNames ?? []
    return owns.flatMap((set, j) => (j !== i && names.some((n) => set.has(n)) ? [j] : []))
  })
  const out = order.slice()
  for (let pass = 0; pass < bundles.length; pass++) {
    let moved = false
    for (const i of order) {
      const at = out.indexOf(i)
      const last = Math.max(-1, ...deps[i]!.map((j) => out.indexOf(j)))
      if (last > at) {
        out.splice(at, 1)
        out.splice(last, 0, i)
        moved = true
      }
    }
    if (!moved) break
  }
  return out
}

export function negotiate(input: NegotiateInput): NegotiateResult {
  const { srj, bundles, route } = input
  const n = bundles.length
  const maxRounds = input.maxRounds ?? Math.max(4, 3 * n)
  const order = canonicalOrder(srj, bundles)
  const cfgs = [...bundles]
  const routed = new Map<number, RoutedBundle>()
  const stats: NegotiationReport[] = bundles.map(() => ({ shoves: 0, ripUps: 0, tapShoves: 0, notes: [] }))
  const cost = bundles.map((b, i) => bundleCost(srj, b, i))
  const label = (i: number) => bundleLabel(bundles[i]!, i)
  const copperExcept = (...skip: number[]) => order.filter((j) => routed.has(j) && !skip.includes(j)).flatMap((j) => routed.get(j)!.copper)
  const tryRoute = (cfg: BundleConfig, i: number, copper: CopperSeg[]): RoutedBundle | GuidedLanesError | Error => {
    try {
      return route(cfg, i, copper)
    } catch (e) {
      return e instanceof Error ? e : new Error(String(e))
    }
  }
  const ok = (r: RoutedBundle | Error): r is RoutedBundle => !(r instanceof Error)
  const ripped = new Set<string>()
  let rounds = 0

  const queue = [...order]
  while (queue.length) {
    const i = queue.shift()!
    const first = tryRoute(cfgs[i]!, i, copperExcept(i))
    if (ok(first)) {
      routed.set(i, first)
      continue
    }
    if (rounds >= maxRounds) throw first
    rounds++

    // 0. Local shove: a tap line that runs into a pad taps another straight of its guide.
    const tapped = tapShove(srj, cfgs[i]!, i, first, (cfg) => tryRoute(cfg, i, copperExcept(i)))
    if (tapped) {
      cfgs[i] = tapped.cfg
      routed.set(i, tapped.routed)
      stats[i]!.tapShoves++
      stats[i]!.notes.push(tapped.note)
      continue
    }

    // Who blocks it: each bundle without whose copper it routes. A replayed bus (saved routes) is never shoved or
    // ripped up, so it is never asked about: for a path: "auto" bundle each question is a whole plan-and-route.
    const blockers: { j: number; alone: RoutedBundle }[] = []
    for (const j of order) {
      if (!routed.has(j) || cfgs[j]!.replay !== undefined) continue
      const r = tryRoute(cfgs[i]!, i, copperExcept(i, j))
      if (ok(r)) blockers.push({ j, alone: r })
    }
    if (!blockers.length) throw first

    let solved = false
    for (const { j, alone } of blockers) {
      // A bus routed first by `before` holds its place against the buses it names: they plan round it (D-031).
      if (cfgs[j]!.before?.includes(label(i).replace(/\/\d+$/, ""))) continue
      // 1. Shove the cheaper of the two first (its route is the cheaper to redo), then the other.
      const shoveI = () => {
        const moved = shoveAwayFromCopper(srj, cfgs[i]!, i, routed.get(j)!.copper)
        for (const cfg of moved) {
          const r = tryRoute(cfg, i, copperExcept(i))
          if (!ok(r)) continue
          cfgs[i] = cfg
          routed.set(i, r)
          stats[i]!.shoves++
          stats[i]!.notes.push(`guide shoved off ${label(j)}'s lanes`)
          return true
        }
        return false
      }
      const shoveJ = () => {
        const guide = guideCopper(srj, cfgs[i]!, i)
        if (!guide.length) return false
        const moved = shoveAwayFromCopper(srj, cfgs[j]!, j, guide)
        for (const cfg of moved) {
          // The failing bundle's guide is held as copper while the shoved one routes, so relaxing can't pull it back.
          const rj = tryRoute(cfg, j, [...copperExcept(i, j), ...guide])
          if (!ok(rj)) continue
          const keep = routed.get(j)!
          routed.set(j, rj)
          const ri = tryRoute(cfgs[i]!, i, copperExcept(i))
          if (ok(ri)) {
            cfgs[j] = cfg
            routed.set(i, ri)
            stats[j]!.shoves++
            stats[j]!.notes.push(`guide shoved off ${label(i)}'s guide`)
            return true
          }
          routed.set(j, keep)
        }
        return false
      }
      const tries = cost[i]! <= cost[j]! ? [shoveI, shoveJ] : [shoveJ, shoveI]
      if (tries.some((t) => t())) {
        solved = true
        break
      }
      // 2. Rip up the blocker: route this bundle without it, then route the blocker again around it.
      const pair = `${i}>${j}`
      if (ripped.has(pair)) continue
      ripped.add(pair)
      const keep = routed.get(j)!
      routed.delete(j)
      routed.set(i, alone)
      const rj = tryRoute(cfgs[j]!, j, copperExcept(j))
      stats[j]!.ripUps++
      stats[j]!.notes.push(`ripped up for ${label(i)}`)
      if (ok(rj)) {
        routed.set(j, rj)
        solved = true
        break
      }
      // The blocker routes again later (and may negotiate in turn), unless the budget is spent.
      if (rounds < maxRounds) {
        queue.unshift(j)
        solved = true
        break
      }
      routed.delete(i)
      routed.set(j, keep)
      stats[j]!.ripUps--
      stats[j]!.notes.pop()
    }
    if (!solved) throw first
  }

  return { routed: bundles.map((_, i) => routed.get(i)!), stats, order, cfgs }
}

/* ---- Shove ---- */

/** The bundle's guide as copper the width of its lanes (one segment per straight), for shoving another off it. */
function guideCopper(srj: SimpleRouteJsonInput, cfg: BundleConfig, index: number): CopperSeg[] {
  if (!cfg.path || cfg.tree) return []
  const rb = resolveBundle(srj, cfg, index)
  const path = cleanPath(cfg.path as GuidedPt[], rb, cfg.geometry)
  const layers = segmentLayers(path, rb)
  const half = halfWidth(rb)
  return path.slice(0, -1).flatMap((a, k) =>
    layers[k]!.map((layer): CopperSeg => ({ a: { x: a.x, y: a.y }, b: { x: path[k + 1]!.x, y: path[k + 1]!.y }, width: 2 * half, layer, connection: `(guide of ${rb.label})`, bundle: rb.label, role: "lane" })),
  )
}

/** The copper half width of a bundle's lanes on one layer. */
const halfWidth = (rb: ResolvedBundle) => (((rb.layers ? Math.ceil(rb.connections.length / 2) : rb.connections.length) - 1) * rb.pitch) / 2 + rb.width / 2

/** The layers each straight of the guide puts copper on (a split bundle: both of its layers). */
function segmentLayers(path: GuidedPt[], rb: ResolvedBundle): string[][] {
  const { layers } = layerChanges(path, rb.layer)
  return path.slice(0, -1).map((_, k) => (rb.layers ? [...rb.layers] : [layers[k]!]))
}

/**
 * Candidate configs with the bundle's guide shoved off `copper`: each straight between two inner vertices that
 * comes nearer the copper than the lanes' half width plus clearance moves square to itself, away from it, by
 * the shortfall plus a margin (larger each candidate); its neighbours keep their directions and lengthen or
 * shorten to meet it. Path ends never move. Empty when nothing can move (no drawn path, a planned tree, or
 * only end straights too close).
 */
export function shoveAwayFromCopper(srj: SimpleRouteJsonInput, cfg: BundleConfig, index: number, copper: CopperSeg[]): BundleConfig[] {
  if (!cfg.path || cfg.tree || cfg.path.length < 4) return []
  const rb = resolveBundle(srj, cfg, index)
  const path = cleanPath(cfg.path as GuidedPt[], rb, cfg.geometry)
  if (path.length < 4) return []
  const layers = segmentLayers(path, rb)
  const half = halfWidth(rb)
  // Per straight: the shortfall and the side to move to (+1 left, -1 right), from the nearest copper.
  const need: { k: number; by: number; side: number }[] = []
  for (let k = 1; k < path.length - 2; k++) {
    const a = path[k]!
    const b = path[k + 1]!
    const u = dir(a, b)
    const nrm = perpLeft(u)
    let worst: { by: number; side: number } | undefined
    for (const c of copper) {
      if (!layers[k]!.includes(c.layer)) continue
      const { d, p, q } = closest(a, b, c.a, c.b)
      const want = half + c.width / 2 + rb.clearance
      if (d >= want - 1e-9) continue
      let s = dot(sub(q, p), nrm)
      // Crossing: move away from the copper's middle.
      if (Math.abs(s) < 1e-9) s = dot(sub({ x: (c.a.x + c.b.x) / 2, y: (c.a.y + c.b.y) / 2 }, p), nrm)
      if (Math.abs(s) < 1e-9) continue
      const side = s > 0 ? -1 : 1
      if (!worst || want - d > worst.by) worst = { by: want - d, side }
    }
    if (worst) need.push({ k, ...worst })
  }
  if (!need.length) return []
  const out: BundleConfig[] = []
  for (const m of SHOVE_MARGINS) {
    const margin = m < 0.1 ? m : m * rb.pitch
    const shifts = new Map<number, number>()
    for (const x of need) shifts.set(x.k, x.side * (x.by + margin))
    const moved = shiftStraights(path, shifts)
    if (!moved) continue
    out.push({ ...cfg, path: moved })
  }
  return out
}

/** Move each straight k (path[k]→path[k+1]) square to itself by shifts[k] (left positive); recompute its ends. */
export function shiftStraights(path: GuidedPt[], shifts: Map<number, number>): GuidedPt[] | undefined {
  const lines = path.slice(0, -1).map((a, k) => {
    const u = dir(a, path[k + 1]!)
    const s = shifts.get(k) ?? 0
    const nrm = perpLeft(u)
    return { p: { x: a.x + nrm.x * s, y: a.y + nrm.y * s }, u }
  })
  const out: GuidedPt[] = path.map((v, i) => {
    if (i === 0 || i === path.length - 1) return v
    const A = lines[i - 1]!
    const B = lines[i]!
    const den = cross(A.u, B.u)
    if (Math.abs(den) < 1e-9) return v
    const t = cross(sub(B.p, A.p), B.u) / den
    const x = A.p.x + A.u.x * t
    const y = A.p.y + A.u.y * t
    return v.layer !== undefined ? { x, y, layer: v.layer } : { x, y }
  })
  // Every straight keeps its direction and a length.
  for (let k = 0; k < out.length - 1; k++) {
    const L = dist(out[k]!, out[k + 1]!)
    if (L < 1e-3 || dot(sub(out[k + 1]!, out[k]!), lines[k]!.u) <= 0) return undefined
  }
  return out
}

/** Closest points of two segments, and their distance. */
function closest(a: Pt, b: Pt, c: Pt, d: Pt): { d: number; p: Pt; q: Pt } {
  const cands: { p: Pt; q: Pt }[] = [
    { p: a, q: foot(a, c, d) },
    { p: b, q: foot(b, c, d) },
    { p: foot(c, a, b), q: c },
    { p: foot(d, a, b), q: d },
  ]
  // Crossing segments.
  const r = sub(b, a)
  const s = sub(d, c)
  const den = cross(r, s)
  if (Math.abs(den) > 1e-12) {
    const t = cross(sub(c, a), s) / den
    const w = cross(sub(c, a), r) / den
    if (t >= 0 && t <= 1 && w >= 0 && w <= 1) {
      const x = { x: a.x + r.x * t, y: a.y + r.y * t }
      return { d: 0, p: x, q: x }
    }
  }
  let best = cands[0]!
  let bd = Infinity
  for (const cand of cands) {
    const dd = dist(cand.p, cand.q)
    if (dd < bd) [best, bd] = [cand, dd]
  }
  return { d: bd, ...best }
}

function foot(p: Pt, a: Pt, b: Pt): Pt {
  const L = dist(a, b)
  if (L < 1e-12) return a
  const u = dir(a, b)
  const t = Math.max(0, Math.min(L, dot(sub(p, a), u)))
  return { x: a.x + u.x * t, y: a.y + u.y * t }
}

/* ---- Local shove: move a tap ---- */

/**
 * A tap bundle whose lane runs into a pad: the lane's line (and the line whose pad it hit, when that's in the
 * bundle) tries tapping each other straight of the guide in turn, nearest first. Returns the first that routes.
 */
function tapShove(
  srj: SimpleRouteJsonInput,
  cfg: BundleConfig,
  index: number,
  err: Error,
  routeWith: (cfg: BundleConfig) => RoutedBundle | Error,
): { cfg: BundleConfig; routed: RoutedBundle; note: string } | undefined {
  if (cfg.entry !== "taps" || cfg.tree || !cfg.path || !(err instanceof GuidedLanesError)) return undefined
  if (err.code !== "OBSTACLE_COLLISION" && err.code !== "ENTRY_PITCH_TOO_SMALL") return undefined
  let rb: ResolvedBundle
  try {
    rb = resolveBundle(srj, cfg, index)
  } catch {
    return undefined
  }
  const names = new Set(rb.connections.map((c) => c.name))
  // The lines involved: the lane's own, and the pad's owner when the refusal names one of the bundle's pads.
  const lines: string[] = []
  for (const e of [err, ...(err.also ?? [])]) {
    const m = /(?:lane|stub) of (\S+) near/.exec(e.at ?? "")
    if (m && names.has(m[1]!) && !lines.includes(m[1]!)) lines.push(m[1]!)
    const pad = e.refusal?.pad
    if (pad) {
      const owner = rb.connections.find((c) => c.pointsToConnect.some((p) => p.pcb_port_id === pad))
      if (owner && !lines.includes(owner.name)) lines.push(owner.name)
    }
  }
  if (!lines.length) return undefined
  const guide = [cleanPath(cfg.path as GuidedPt[], rb, cfg.geometry), ...(cfg.branches ?? []).map((b) => cleanPath(b as GuidedPt[], rb, cfg.geometry))]
  const straights = guide.flatMap((line) => line.slice(0, -1).map((a, k) => ({ a, b: line[k + 1]! })))
  let tries = 0
  for (const name of lines.slice(0, 3)) {
    const conn = rb.connections.find((c) => c.name === name)!
    const pads = conn.pointsToConnect
    // Nearest straights to the line's pads first; the one it taps now is tried by stage 1 already.
    const ranked = straights
      .map((s) => ({ s, d: Math.min(...pads.map((p) => distToSeg(p, s.a, s.b))) }))
      .sort((x, y) => x.d - y.d)
    for (const { s } of ranked) {
      if (tries++ >= TAP_TRIES) return undefined
      const mid = { x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2 }
      const cur = cfg.tapPoints?.[name]
      if (cur && distToSeg(cur, s.a, s.b) < 1e-6) continue
      const next: BundleConfig = { ...cfg, tapPoints: { ...(cfg.tapPoints ?? {}), [name]: mid } }
      const r = routeWith(next)
      if (!(r instanceof Error)) return { cfg: next, routed: r, note: `${name} taps the straight through (${mid.x.toFixed(3)}, ${mid.y.toFixed(3)}) instead` }
    }
  }
  return undefined
}

const distToSeg = (p: Pt, a: Pt, b: Pt) => dist(p, foot(p, a, b))

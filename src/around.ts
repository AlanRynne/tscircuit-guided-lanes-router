import { add, dir, dist, dot, lineIntersection, mul, perpLeft, polylineLength, sub, TAN_22_5, type Pt } from "./geometry"
import { bundleLabel, defaultCornerLength, padsOf, resolveBundle, type Pad } from "./bundle"
import { splitEnds } from "./autopath"
import { checkFit, stretchBlockers, type Blocker } from "./fit"
import type { GuidedLanesError } from "./errors"
import type { BundleConfig, BundleReport, GuidedPt, SimpleRouteJsonInput } from "./types"

/**
 * Round what's in a bus's way (`around`, on by default): when a bus doesn't fit its drawn guide, the router
 * plans the ways round it and routes the cheapest that works, so the guide can stay one simple line. It never
 * does so silently: each way round is a warning whose fix is the guide it was routed on (src/issues.ts).
 *
 * - detour: the whole bus jogs sideways round the obstacle, where the fit check finds room (its `shift`).
 * - fork: the lanes split in order, the first k on the guide's left and the rest on its right, and join again
 *   past it. Each part is its own bundle (`lines`), on the guide offset to its lanes' slots, jogging out only
 *   where it must; with no jog the two parts run as one bus at its own pitch.
 * - split (opt-in, `around: "split"`): 2, then 3, sub-buses of neighbouring lanes, each on its slots' offset of
 *   the guide (or its own `path: "auto"`). Tried only when the plans above, or the bus as drawn, can't be routed.
 *
 * Plans are ordered by planned copper: each part's lanes times its guide's length.
 */
export interface AroundPlan {
  kind: "detour" | "fork" | "split"
  parts: BundleConfig[]
  /** Planned copper, mm: each part's lanes times its guide's length. */
  cost: number
  why: string
}

/**
 * How far a jog's corners keep from what it goes round, along the guide, beyond the outer lanes' reach past a cut
 * corner (half the bus's width × tan 22.5°), mm; and the straight a jog keeps from a guide vertex.
 */
const JOG_CLEAR = 1
const END_CLEAR = 0.5
/** Shortest segment a lane may have, mm (stage 1's floor is 0.3 mm at default rules). */
const MIN_SEGMENT = 0.5
/** Straight a layer change's via row needs beside a jog, mm, beyond the corner length. */
const VIA_ROW_ROOM = 2
const MAX_JOGS = 6
/** Three-way forks are tried for buses up to this many lanes (every pair of cut points). */
const MAX_THREE_WAY = 24
/** Most sub-buses a bus splits into by its ends' pad groups. */
const MAX_GROUP_PARTS = 8

/** Refusals a narrower bus might not meet: on these, a bus moves to its next way round (src/solver.ts). */
export const SPLIT_ON = new Set(["BUNDLE_DOES_NOT_FIT", "OBSTACLE_COLLISION", "SEGMENT_TOO_SHORT"])
/** With `path: "auto"` also these: a sub-bus per pad group leaves its pads one way, and needs no swap. */
export const AUTO_SPLIT_ON = new Set([...SPLIT_ON, "AMBIGUOUS_PAD_EXIT", "UNCOUPLED_TOO_LONG", "SWAP_NO_ROOM", "LANE_ORDER_MISMATCH", "LAYER_MISMATCH", "TAP_OFF_PATH"])

/**
 * Whether sub-buses (`around: "split"`) are worth offering as a fix for a refusal, from the guide alone: a bus on a
 * direct guide (drawn or "auto") that around may take, not already allowed to split, refused with a code a
 * narrower bus might not meet.
 */
export function splitMayHelp(guide: Pick<BundleConfig, "around" | "bus" | "tree" | "branches" | "layers" | "entry" | "guardLanes" | "farRow" | "swaps" | "order" | "parts"> & { path?: unknown }, code: string): boolean {
  if (guide.around === "split" || guide.around === false || !guide.bus || !guide.path || guide.parts) return false
  if (guide.tree || guide.branches || guide.layers || (guide.entry ?? "direct") !== "direct" || guide.guardLanes || guide.farRow) return false
  if ((guide.swaps !== undefined && guide.swaps !== "off") || Array.isArray(guide.order)) return false
  return (guide.path === "auto" ? AUTO_SPLIT_ON : SPLIT_ON).has(code)
}

/** Whether `around` applies to the bundle: a bus on a drawn (or planned) direct guide, nothing that pins its lanes. */
export function aroundApplies(srj: SimpleRouteJsonInput, cfg: BundleConfig, index: number): boolean {
  if (cfg.around === false || cfg.lines || cfg.replay !== undefined || cfg.tree || cfg.branches || cfg.layers) return false
  if ((cfg.entry ?? "direct") !== "direct" || cfg.trace !== undefined || cfg.pair !== undefined) return false
  if (cfg.guardLanes || cfg.farRow || (cfg.swaps !== undefined && cfg.swaps !== "off") || Array.isArray(cfg.order)) return false
  if (!cfg.path && !cfg.autoPath) return false
  try {
    const rb = resolveBundle(srj, cfg, index)
    return rb.kind === "bus" && !rb.single && rb.connections.length >= 2
  } catch {
    return false
  }
}

/**
 * The bus's connections in lane order, leftmost first looking along the guide from its start: by where each
 * connection's pad nearest the guide's start sits across the guide's first stretch.
 */
export function laneOrder(srj: SimpleRouteJsonInput, cfg: BundleConfig, index: number, path?: Pt[]): string[] {
  const rb = resolveBundle(srj, cfg, index)
  const conns = rb.connections
  let P0: Pt
  let u: Pt
  if (path && path.length >= 2) {
    P0 = path[0]!
    u = dir(path[0]!, path[1]!)
  } else {
    // No guide yet (path: "auto"): across the line between the two ends' centres, from the first lane's first pad.
    const first = conns.map((c) => c.pointsToConnect[0]!)
    const other = conns.map((c) => c.pointsToConnect.at(-1)!)
    const cen = (ps: Pt[]) => mul(ps.reduce((s, p) => add(s, p), { x: 0, y: 0 }), 1 / ps.length)
    P0 = cen(first)
    u = dir(P0, cen(other))
  }
  const n = perpLeft(u)
  const across = conns.map((c) => {
    const near = c.pointsToConnect.reduce((b, p) => (dist(p, P0) < dist(b, P0) ? p : b))
    return { name: c.name, l: dot(sub(near, P0), n) }
  })
  return across.sort((a, b) => b.l - a.l).map((x) => x.name)
}

/** The guide moved `c` mm to its left (negative: right), vertices on the bisectors, layers kept. */
export function offsetPath(path: GuidedPt[], c: number): GuidedPt[] {
  if (Math.abs(c) < 1e-12) return path.map((q) => ({ ...q }))
  return path.map((q, i) => {
    const nIn = i > 0 ? perpLeft(dir(path[i - 1]!, q)) : undefined
    const nOut = i < path.length - 1 ? perpLeft(dir(q, path[i + 1]!)) : undefined
    let off: Pt
    if (nIn && nOut) {
      const m = add(nIn, nOut)
      const k = dot(m, nIn)
      off = k > 1e-9 ? mul(m, c / k) : mul(nIn, c)
    } else off = mul((nIn ?? nOut)!, c)
    return { ...q, x: q.x + off.x, y: q.y + off.y }
  })
}

/** The layer the guide runs on along stretch k (a vertex's `layer` holds until a later vertex names another). */
function layerOf(path: GuidedPt[], k: number, base: string): string {
  let l = base
  for (let i = 0; i <= k; i++) if (path[i]!.layer !== undefined) l = path[i]!.layer!
  return l
}

/**
 * How far across the stretch A→B (+ left) a part's lanes reach, between s0 and s1 along it: the part's guide
 * widened by its half width is not known here, so this is its guide's extent; callers add the half widths.
 */
function polylineAcross(poly: GuidedPt[], A: Pt, B: Pt, s0: number, s1: number): [number, number] | undefined {
  const u = dir(A, B)
  const n = perpLeft(u)
  let lo = Infinity
  let hi = -Infinity
  for (let i = 0; i + 1 < poly.length; i++) {
    const p = poly[i]!
    const q = poly[i + 1]!
    const sp = dot(sub(p, A), u)
    const sq = dot(sub(q, A), u)
    const a = Math.max(Math.min(sp, sq), s0)
    const b = Math.min(Math.max(sp, sq), s1)
    if (a > b) continue
    for (const s of [a, b]) {
      const t = Math.abs(sq - sp) < 1e-12 ? 0 : (s - sp) / (sq - sp)
      const l = dot(sub(add(p, mul(sub(q, p), t)), A), n)
      lo = Math.min(lo, l)
      hi = Math.max(hi, l)
    }
  }
  return lo <= hi ? [lo, hi] : undefined
}

/** The smallest shift (+ left) that puts lane centres spanning [lo, hi] in one free gap between `blockers`, on `side`. */
function shiftInto(blockers: Blocker[], lo: number, hi: number, side: 1 | -1 | 0): number | undefined {
  const iv = blockers.map((b) => [b.lo, b.hi] as [number, number]).sort((a, b) => a[0] - b[0])
  const gaps: [number, number][] = []
  let at = -Infinity
  for (const [a, z] of iv) {
    if (a > at) gaps.push([at, a])
    at = Math.max(at, z)
  }
  if (at < Infinity) gaps.push([at, Infinity])
  let best: number | undefined
  for (const [a, z] of gaps) {
    if (z - a < hi - lo - 1e-9) continue
    // The shift nearest 0 that lands the span in [a, z].
    const sMin = a - lo
    const sMax = z - hi
    let sh = Math.min(Math.max(0, sMin), sMax)
    if (side === 1 && sh < 0) sh = sMax >= 0 ? Math.max(0, sMin) : NaN
    if (side === -1 && sh > 0) sh = sMin <= 0 ? Math.min(0, sMax) : NaN
    if (Number.isNaN(sh) || Math.abs(sh) < 1e-9) continue
    if (best === undefined || Math.abs(sh) < Math.abs(best)) best = sh
  }
  return best
}

/**
 * Jog the guide sideways by `shift` between s0 and s1 along stretch k, with 45° jogs in and out. The jog may run
 * on through vertices that don't turn (layer changes): those between the jogs move with it. Undefined when the
 * jogs don't fit on that straight, or a vertex would sit on one, or a straight would come out under `minStraight`.
 */
function jog(path: GuidedPt[], k: number, s0: number, s1: number, shift: number, clear: number, minStraight: number): GuidedPt[] | undefined {
  // The straight run through stretch k: neighbouring stretches heading the same way.
  const u = dir(path[k]!, path[k + 1]!)
  let i0 = k
  let i1 = k + 1
  while (i0 > 0 && dot(dir(path[i0 - 1]!, path[i0]!), u) > 1 - 1e-9) i0--
  while (i1 < path.length - 1 && dot(dir(path[i1]!, path[i1 + 1]!), u) > 1 - 1e-9) i1++
  const A = path[i0]!
  const n = perpLeft(u)
  const L = dist(A, path[i1]!)
  const base = dot(sub(path[k]!, A), u)
  const a = Math.abs(shift)
  let start = base + s0 - clear - a
  let end = base + s1 + clear
  // A vertex that doesn't turn (a layer change: its via row needs straight on both sides) moves the jog past it.
  const keep = minStraight + VIA_ROW_ROOM
  for (const q of path.slice(i0 + 1, i1)) {
    const s = dot(sub(q, A), u)
    if (s > start - keep && s < start + a + keep && s < (start + end) / 2) start = s - keep - a
    if (s > end - keep && s < end + a + keep && s >= (start + end) / 2) end = s + keep
  }
  if (start < minStraight || end + a > L - minStraight || end - start - a < minStraight) return undefined
  const P = (s: number, l: number): GuidedPt => {
    const q = add(add(A, mul(u, s)), mul(n, l))
    return { x: q.x, y: q.y }
  }
  const inner = path.slice(i0 + 1, i1).map((q) => ({ q, s: dot(sub(q, A), u) }))
  const out: GuidedPt[] = [...path.slice(0, i0 + 1)]
  for (const { q } of inner.filter((v) => v.s < start - 1e-9)) out.push(q)
  if (inner.some((v) => (v.s >= start - 1e-9 && v.s <= start + a + 1e-9) || (v.s >= end - 1e-9 && v.s <= end + a + 1e-9))) return undefined
  out.push(P(start, 0), P(start + a, shift))
  for (const { q } of inner.filter((v) => v.s > start + a && v.s < end)) out.push({ ...q, x: q.x + n.x * shift, y: q.y + n.y * shift })
  out.push(P(end, shift), P(end + a, 0))
  for (const { q } of inner.filter((v) => v.s > end + a + 1e-9)) out.push(q)
  out.push(...path.slice(i1))
  return out
}

/**
 * Slide stretch k of the guide sideways by `shift` (when what's in the way is too near its ends for a jog): its
 * ends move along the stretches either side, so every angle holds. An end of the guide moves straight across.
 */
function slide(path: GuidedPt[], k: number, shift: number, minStraight: number): GuidedPt[] | undefined {
  const A = path[k]!
  const B = path[k + 1]!
  const u = dir(A, B)
  const off = mul(perpLeft(u), shift)
  const A2 = add(A, off)
  const out = path.map((q) => ({ ...q }))
  const meet = (i: number, j: number) => {
    // Where the moved stretch's line meets stretch i→j's line.
    const p = path[i]!
    const d = dir(p, path[j]!)
    const q = lineIntersection(A2, u, p, d)
    return q ?? undefined
  }
  // The guide's ends stay where they are: its stubs fan in to them from the pads.
  if (k === 0 || k + 2 >= path.length) return undefined
  const a = meet(k - 1, k)
  const b = meet(k + 2, k + 1)
  if (!a || !b || dot(sub(b, a), u) < minStraight) return undefined
  out[k] = { ...out[k]!, x: a.x, y: a.y }
  out[k + 1] = { ...out[k + 1]!, x: b.x, y: b.y }
  // A neighbouring stretch that would reverse means the slide eats it.
  for (let i = 0; i + 1 < out.length; i++) if (dot(sub(out[i + 1]!, out[i]!), sub(path[i + 1]!, path[i]!)) <= 0) return undefined
  return out
}

/**
 * Move a part's guide round what's in its way until it fits: along the guide, the first cluster of blockers its
 * lanes run into gets a jog (or, too near a vertex, a slide of that stretch) by the smallest shift that clears the
 * cluster, on `side` when given (+1 left, -1 right). Clusters are handled one at a time, so the part comes back
 * between them. Undefined when some cluster can't be cleared that way.
 */
function fitByJogs(
  srj: SimpleRouteJsonInput,
  cfg: BundleConfig,
  index: number,
  side: 1 | -1 | 0,
  ownNets: string[],
  /** Parts already planned either side (left, right): a shift may not take this part past them. */
  between?: [{ path: GuidedPt[]; half: number }, { path: GuidedPt[]; half: number }],
  /**
   * A part already planned beside this one (D-043): where it jogs towards this part, this part makes room, jogging
   * away from it as from anything else in its way, so the two keep the bus's pitch.
   */
  neighbour?: { path: GuidedPt[]; half: number },
): BundleConfig | undefined {
  let cur = cfg
  const rb = resolveBundle(srj, cfg, index)
  const n = rb.connections.length
  const lo = -((n - 1) * rb.pitch) / 2
  const hi = -lo
  const clear = JOG_CLEAR + (hi + rb.width / 2) * TAN_22_5
  // Every straight a jog leaves keeps room to cut its corners (stage 1's default corner length) and a bit.
  const minStraight = defaultCornerLength(hi, rb.width) + END_CLEAR
  for (let t = 0; t <= MAX_JOGS; t++) {
    const fit = checkFit(srj, cur, index)
    if (fit.skipped !== undefined) return t === 0 ? undefined : cur
    // A neighbour jogging into this part's lanes is in its way too (the fit check doesn't see other parts).
    const crowded = () => {
      const P = cur.path!
      for (let k = 0; k + 1 < P.length; k++)
        if (neighbourBlockers(neighbour!, P[k]!, P[k + 1]!, rb.pitch).some((b) => b.hi > lo + 1e-6 && b.lo < hi - 1e-6)) return true
      return false
    }
    if (!fit.misfits.length && !(neighbour && crowded())) return cur
    if (t === MAX_JOGS) return undefined
    const path = cur.path!
    let next: GuidedPt[] | undefined
    let found = false
    for (let k = 0; k + 1 < path.length && !found; k++) {
      const bl = stretchBlockers(srj, cur, index, path[k]!, path[k + 1]!, [layerOf(path, k, rb.layer)], ownNets)
      if (neighbour) bl.push(...neighbourBlockers(neighbour, path[k]!, path[k + 1]!, rb.pitch))
      const hits = bl.filter((b) => b.hi > lo + 1e-6 && b.lo < hi - 1e-6 && Number.isFinite(b.lo) && Number.isFinite(b.hi)).sort((a, b) => a.s0 - b.s0)
      if (!hits.length) continue
      found = true
      // The first cluster: blockers whose jogs would overlap.
      let s0 = hits[0]!.s0
      let s1 = hits[0]!.s1
      for (const b of hits.slice(1)) if (b.s0 < s1 + 2 * clear + 2 * minStraight + (hi - lo)) s1 = Math.max(s1, b.s1)
      const near = bl.filter((b) => b.s1 > s0 - clear && b.s0 < s1 + clear)
      if (between) {
        // Keep the bus's pitch to the neighbours' outer lanes.
        const [l, r] = between.map((q) => polylineAcross(q.path, path[k]!, path[k + 1]!, s0 - clear, s1 + clear))
        if (l) near.push({ lo: l[0] - between[0].half - rb.pitch, hi: Infinity, s0, s1, label: "the part to the left" })
        if (r) near.push({ lo: -Infinity, hi: r[1] + between[1].half + rb.pitch, s0, s1, label: "the part to the right" })
      }
      let sh = shiftInto(near, lo, hi, side)
      if (sh === undefined) return undefined
      // A jog's diagonal must outlast the corner cuts of the outer lanes on both its bends.
      const minJog = (2 * (hi + rb.width / 2) * TAN_22_5 + MIN_SEGMENT) / Math.SQRT2
      if (Math.abs(sh) < minJog) {
        const big = Math.sign(sh) * minJog
        if (near.every((b) => b.hi <= lo + big + 1e-9 || b.lo >= hi + big - 1e-9)) sh = big
      }
      next = jog(path, k, s0, s1, sh, clear, minStraight) ?? slide(path, k, sh, minStraight)
    }
    if (!next) return undefined
    cur = { ...cur, path: next }
  }
  return undefined
}

/**
 * A neighbouring part as things in the way along stretch A→B (D-043): each piece of its guide, widened by its half
 * width and the bus's pitch, where no lane centre of this part may go. Where the two run side by side at the bus's
 * pitch, the interval ends exactly at this part's nearest lane, which isn't a hit.
 */
function neighbourBlockers(nb: { path: GuidedPt[]; half: number }, A: Pt, B: Pt, pitch: number): Blocker[] {
  const u = dir(A, B)
  const n = perpLeft(u)
  const L = dist(A, B)
  const out: Blocker[] = []
  for (let i = 0; i + 1 < nb.path.length; i++) {
    const p = nb.path[i]!
    const q = nb.path[i + 1]!
    const sp = dot(sub(p, A), u)
    const sq = dot(sub(q, A), u)
    const s0 = Math.max(Math.min(sp, sq), 0)
    const s1 = Math.min(Math.max(sp, sq), L)
    if (s1 - s0 < 1e-9) continue
    const lp = dot(sub(p, A), n)
    const lq = dot(sub(q, A), n)
    const at = (s: number) => (Math.abs(sq - sp) < 1e-12 ? lp : lp + ((lq - lp) * (s - sp)) / (sq - sp))
    const [a, b] = [at(s0), at(s1)].sort((x, y) => x - y)
    out.push({ lo: a! - nb.half - pitch + 1e-6, hi: b! + nb.half + pitch - 1e-6, s0, s1, label: "the neighbouring part" })
  }
  return out
}

const costOf = (parts: BundleConfig[]) => parts.reduce((s, p) => s + (p.lines?.length ?? 0) * polylineLength(p.path ?? []), 0)

/**
 * The parts of a bus on offsets of its guide: `groups` are runs of lanes in lane order (`order`, leftmost first),
 * each centred on its lanes' slots in the whole bus.
 */
function partsOn(cfg: BundleConfig, order: string[], groups: number[], pitch: number): BundleConfig[] {
  const N = order.length
  const parts: BundleConfig[] = []
  let i = 0
  for (const [g, size] of groups.entries()) {
    const lines = order.slice(i, i + size)
    // Lane j's slot: ((N - 1) / 2 - j) * pitch to the guide's left; the part's centre is its slots' mean.
    const c = ((N - 1) / 2 - (i + (size - 1) / 2)) * pitch
    const base = { ...cfg, lines, part: String(g + 1) }
    parts.push(cfg.autoPath ? { ...base, path: undefined } : { ...base, path: offsetPath(cfg.path!, c) })
    i += size
  }
  return parts
}

/**
 * An end's pads in groups: pads chained within 2.5× the end's typical pitch (so a row with skipped pins stays one
 * group) whose long axes run the same way (pads on two sides of a chip's corner are two groups). Coincident pads
 * (a line listed twice) share a group. Returns each pad's group number.
 */
export function padGroups(pads: Pad[]): number[] {
  const n = pads.length
  const axis = (q: Pad) => {
    const s = q.shape
    if (!s || s.circle || Math.max(s.width, s.height) / Math.max(1e-9, Math.min(s.width, s.height)) < 1.25) return -1
    const deg = ((s.rotation ?? 0) + (s.width >= s.height ? 0 : 90)) % 180
    return Math.round((deg < 0 ? deg + 180 : deg) / 45) % 4
  }
  const nn = pads
    .map((q, i) => Math.min(...pads.map((r, j) => (j === i || dist(q.pos, r.pos) < 1e-6 ? Infinity : dist(q.pos, r.pos)))))
    .filter(Number.isFinite)
    .sort((a, b) => a - b)
  const pitch = nn.length ? nn[Math.floor(nn.length / 2)]! : 0
  const parent = pads.map((_, i) => i)
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)))
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      const d = dist(pads[i]!.pos, pads[j]!.pos)
      if (d < 1e-6 || (d <= 2.5 * pitch + 1e-6 && axis(pads[i]!) === axis(pads[j]!))) parent[find(i)] = find(j)
    }
  const ids = new Map<number, number>()
  return pads.map((_, i) => {
    const r = find(i)
    if (!ids.has(r)) ids.set(r, ids.size)
    return ids.get(r)!
  })
}

/** The bus's lines in parts by the pad groups they join at each end (start group, far group), in lane order. */
export function groupParts(srj: SimpleRouteJsonInput, cfg: BundleConfig, index: number, order: string[]): string[][] {
  const rb = resolveBundle(srj, cfg, index)
  const pads = rb.connections.map((c) => padsOf(srj, c, rb, "direct", false))
  if (pads.some((ps) => ps.length !== 2)) return []
  const [A, B] = splitEnds(pads)
  const gA = padGroups(A)
  const gB = padGroups(B)
  const byKey = new Map<string, string[]>()
  rb.connections.forEach((c, k) => {
    const key = `${gA[k]}/${gB[k]}`
    byKey.set(key, [...(byKey.get(key) ?? []), c.name])
  })
  const rank = new Map(order.map((n, i) => [n, i]))
  return [...byKey.values()].map((ls) => ls.sort((a, b) => rank.get(a)! - rank.get(b)!)).sort((a, b) => rank.get(a[0]!)! - rank.get(b[0]!)!)
}

/** Lanes split as evenly as they go into `k` runs. */
const evenGroups = (n: number, k: number) => Array.from({ length: k }, (_, g) => Math.floor(((g + 1) * n) / k) - Math.floor((g * n) / k))

/**
 * The ways round, cheapest first. "fit": the bus doesn't fit its drawn guide (detour and fork, then splits).
 * "route": it fits or has no drawn guide but couldn't be routed (splits only).
 */
export function aroundPlans(srj: SimpleRouteJsonInput, cfg: BundleConfig, index: number, why: "fit" | "route", reason: string, spine?: GuidedLanesError["spine"]): AroundPlan[] {
  if (!aroundApplies(srj, cfg, index)) return []
  const rb = resolveBundle(srj, cfg, index)
  // path: "auto" with no corridor for the whole bus (D-042): the planner's spine through the islands in its way is
  // the guide the lanes fork round, as round a drawn guide that doesn't fit.
  const spun = spine && cfg.autoPath ? spineGuide(cfg, spine) : undefined
  const drawn = spun ?? cfg
  const order = laneOrder(srj, drawn, index, drawn.path)
  const N = order.length
  const plans: AroundPlan[] = []
  const all = (parts: (BundleConfig | undefined)[]) => (parts.every((p) => p !== undefined) ? (parts as BundleConfig[]) : undefined)
  if ((why === "fit" || spun) && drawn.path) {
    const cfg = drawn
    if (spun) reason = `${reason}; planned through ${spine!.forks.map((f) => f.what).join(" and ")}`
    const whole = fitByJogs(srj, { ...cfg, lines: order }, index, 0, order)
    if (whole) plans.push({ kind: "detour", parts: [whole], cost: costOf([whole]), why: reason })
    // Forks: the lanes in 2 runs (left part goes left, right part right), or 3 (the middle one through the gap
    // between two things in the way). Every split is tried; the cheapest wins.
    let fork: AroundPlan | undefined
    const tryFork = (sizes: number[]) => {
      const sides: (1 | -1 | 0)[] = sizes.length === 2 ? [1, -1] : [1, 0, -1]
      const parts = partsOn(cfg, order, sizes, rb.pitch)
      // The outer parts first (each only moves outward); a middle part may not move past them.
      const fitted: BundleConfig[] = []
      for (const i of sizes.length === 2 ? [0, 1] : [0, 2, 1]) {
        const half = (s: number) => ((s - 1) * rb.pitch) / 2
        const between = i === 1 && sizes.length === 3 ? ([{ path: fitted[0]!.path!, half: half(sizes[0]!) }, { path: fitted[2]!.path!, half: half(sizes[2]!) }] as const) : undefined
        const f = fitByJogs(srj, parts[i]!, index, sides[i]!, order, between as any)
        if (!f) return
        fitted[i] = f
      }
      const cost = costOf(fitted)
      if (!fork || cost < fork.cost - 1e-6) fork = { kind: "fork", parts: fitted, cost, why: reason }
    }
    // Three ways, the other order (D-043): the middle part first, round what's in its way, then each outer part
    // round that and whatever is in its own way, making room where the middle jogs towards it. So the lanes can
    // split differently at two things in the way (8 | 8 at one, 3 | 13 at the next: 3 + 5 + 8).
    const tryMiddleFirst = (sizes: number[]) => {
      const parts = partsOn(cfg, order, sizes, rb.pitch)
      const half = (s: number) => ((s - 1) * rb.pitch) / 2
      const mid = fitByJogs(srj, parts[1]!, index, 0, order)
      if (!mid) return
      const nb = { path: mid.path!, half: half(sizes[1]!) }
      const left = fitByJogs(srj, parts[0]!, index, 1, order, undefined, nb)
      const right = left && fitByJogs(srj, parts[2]!, index, -1, order, undefined, nb)
      if (!left || !right) return
      const fitted = [left, mid, right]
      const cost = costOf(fitted)
      if (!fork || cost < fork.cost - 1e-6) fork = { kind: "fork", parts: fitted, cost, why: reason }
    }
    for (let k = 1; k < N; k++) tryFork([k, N - k])
    if (N >= 3 && N <= MAX_THREE_WAY) for (let k1 = 1; k1 < N - 1; k1++) for (let k2 = 1; k1 + k2 < N; k2++) tryFork([k1, k2, N - k1 - k2])
    if (!fork && N >= 3 && N <= MAX_THREE_WAY) for (let k1 = 1; k1 < N - 1; k1++) for (let k2 = 1; k1 + k2 < N; k2++) tryMiddleFirst([k1, k2, N - k1 - k2])
    if (fork) plans.push(fork)
    plans.sort((a, b) => a.cost - b.cost)
  }
  if (cfg.around !== "split") return plans
  // A split where no part keeps two lines together isn't a bus any more: its lines would each take their own way,
  // which is the autorouter's job (D-001). Such splits aren't tried; the bus is refused instead (brief D-030).
  // A planned guide whose ends are several groups of pads (rows on different parts, or on two sides of a chip):
  // one sub-bus per pair of groups, each planning its own guide.
  if (cfg.autoPath) {
    const groups = groupParts(srj, cfg, index, order)
    if (groups.length > 1 && groups.length <= MAX_GROUP_PARTS && groups.some((g) => g.length >= 2)) {
      // First, a line alone in its pad group rides with its neighbour in lane order (the smaller one, where it has
      // two): a sub-bus of one line is a lone trace taking its own way, which a bus is there to avoid (D-030).
      const joined = groups.map((g) => [...g])
      for (let k = 0; k < joined.length && joined.length > 1; ) {
        if (joined[k]!.length !== 1) {
          k++
          continue
        }
        const prev = joined[k - 1]
        const next = joined[k + 1]
        const into = prev && (!next || prev.length <= next.length) ? k - 1 : k + 1
        joined[into] = into < k ? [...joined[into]!, ...joined[k]!] : [...joined[k]!, ...joined[into]!]
        joined.splice(k, 1)
        k = 0
      }
      const partsOf = (gs: string[][]) => gs.map((lines, g) => ({ ...cfg, path: undefined, lines, part: String(g + 1) }))
      if (joined.length > 1 && joined.length < groups.length)
        plans.push({ kind: "split", parts: partsOf(joined), cost: -2, why: `${reason}; split by the pad groups at its ends, a line alone in its group with its neighbour` })
      plans.push({ kind: "split", parts: partsOf(groups), cost: -1, why: `${reason}; split by the pad groups at its ends` })
    }
  }
  for (const k of [2, 3]) {
    if (!evenGroups(N, k).some((n) => n >= 2)) continue
    const parts = partsOn(cfg, order, evenGroups(N, k), rb.pitch)
    const fitted = cfg.autoPath ? parts : all(parts.map((p) => fitByJogs(srj, p, index, 0, order)))
    if (fitted) plans.push({ kind: "split", parts: fitted, cost: cfg.autoPath ? Infinity : costOf(fitted), why: reason })
  }
  return plans
}

/** A planned bus's spine as its guide (D-042): the plan's path, layer and exit mode, no longer planned. */
function spineGuide(cfg: BundleConfig, spine: NonNullable<GuidedLanesError["spine"]>): BundleConfig {
  const { autoPath: _a, ...rest } = cfg
  return { ...rest, path: spine.path, ...(spine.layer !== (cfg.layer ?? "top") ? { layer: spine.layer } : {}), ...(spine.inward ? { inwardExits: true } : {}) }
}

/** The report's `around` for each part of a plan. */
export function aroundReport(plan: AroundPlan, cfg: BundleConfig, index: number): NonNullable<BundleReport["around"]>[] {
  const of = bundleLabel(cfg, index)
  // A split's share of lines that stay in a sub-bus of 2 or more (D-030); a lone line takes its own way.
  const all = plan.parts.reduce((n, p) => n + (p.lines?.length ?? 0), 0)
  const kept = plan.parts.reduce((n, p) => n + ((p.lines?.length ?? 0) >= 2 ? p.lines!.length : 0), 0)
  const together = plan.kind === "split" && all ? { together: Math.round((kept / all) * 100) / 100 } : {}
  return plan.parts.map((p, i) => ({ kind: plan.kind, of, part: i + 1, parts: plan.parts.length, lines: p.lines ?? [], ...(p.path ? { path: p.path } : {}), why: plan.why, ...together }))
}

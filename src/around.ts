import { add, dir, dist, dot, mul, perpLeft, pointSegDist, polylineLength, sub, TAN_22_5, type Pt } from "./geometry"
import { bundleLabel, resolveBundle } from "./bundle"
import { checkFit, type FitSpot } from "./fit"
import type { BundleConfig, BundleReport, GuidedPt, SimpleRouteJsonInput } from "./types"

/**
 * Round what's in a bus's way (`around`, on by default): when a bus doesn't fit its drawn guide, the router
 * plans the ways round it and routes the cheapest that works, so the guide can stay one simple line.
 *
 * - detour: the whole bus jogs sideways round the obstacle, where the fit check finds room (its `shift`).
 * - fork: the lanes split in order, the first k on the guide's left and the rest on its right, and join again
 *   past it. Each part is its own bundle (`lines`), on the guide offset to its lanes' slots, jogging out only
 *   where it must; with no jog the two parts run as one bus at its own pitch.
 * - split: 2, then 3, sub-buses of neighbouring lanes, each on its slots' offset of the guide (or its own
 *   `path: "auto"`). Tried only when the plans above, or the bus as drawn, can't be routed.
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
const MAX_JOGS = 6

/** Whether `around` applies to the bundle: a bus on a drawn (or planned) direct guide, nothing that pins its lanes. */
export function aroundApplies(srj: SimpleRouteJsonInput, cfg: BundleConfig, index: number): boolean {
  if (cfg.around === false || cfg.lines || cfg.lock !== undefined || cfg.tree || cfg.branches || cfg.layers) return false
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

/**
 * Jog the guide stretch that `m` names sideways by `shift` (+ left) beside what it runs into, with 45° jogs in
 * and out. Undefined when the jogs don't fit on that stretch of the guide.
 */
function jog(path: GuidedPt[], m: FitSpot, shift: number, halfWidth: number): GuidedPt[] | undefined {
  // The drawn stretch the fit check's (corner-cut) stretch lies on.
  let k = -1
  let best = Infinity
  for (let i = 0; i + 1 < path.length; i++) {
    const d = pointSegDist(m.near, path[i]!, path[i + 1]!)
    const along = Math.abs(dot(dir(path[i]!, path[i + 1]!), dir(m.from, m.to)))
    if (along > 0.999 && d < best - 1e-9) {
      best = d
      k = i
    }
  }
  if (k < 0 || best > 1e-3) return undefined
  const A = path[k]!
  const B = path[k + 1]!
  const u = dir(A, B)
  const n = perpLeft(u)
  const L = dist(A, B)
  const [s0, s1] = m.along ?? [dist(m.from, m.near), dist(m.from, m.near)]
  const at = (s: number) => dot(sub(add(m.from, mul(dir(m.from, m.to), s)), A), u)
  const a = Math.abs(shift)
  const clear = JOG_CLEAR + halfWidth * TAN_22_5
  const start = at(s0) - clear - a
  const end = at(s1) + clear
  if (start < END_CLEAR || end + a > L - END_CLEAR) return undefined
  const P = (s: number, l: number): GuidedPt => {
    const p = add(add(A, mul(u, s)), mul(n, l))
    return { x: p.x, y: p.y }
  }
  return [...path.slice(0, k + 1), P(start, 0), P(start + a, shift), P(end, shift), P(end + a, 0), ...path.slice(k + 1)]
}

/**
 * Jog a part's guide until it fits (each misfit's own shift, one jog per misfit), keeping to one side when `side`
 * is given (+1 left, -1 right). Undefined when some stretch has no room, or only on the other side.
 */
function fitByJogs(srj: SimpleRouteJsonInput, cfg: BundleConfig, index: number, side: 1 | -1 | 0): BundleConfig | undefined {
  let cur = cfg
  const rb = resolveBundle(srj, cfg, index)
  const halfWidth = ((rb.connections.length - 1) * rb.pitch + rb.width) / 2
  for (let t = 0; t <= MAX_JOGS; t++) {
    const fit = checkFit(srj, cur, index)
    if (fit.skipped !== undefined) return t === 0 ? undefined : cur
    const m = fit.misfits[0]
    if (!m) return cur
    if (t === MAX_JOGS || m.shift === undefined || Math.abs(m.shift) < 1e-9) return undefined
    if (side !== 0 && Math.sign(m.shift) !== side) return undefined
    const path = jog(cur.path!, m, m.shift, halfWidth)
    if (!path) return undefined
    cur = { ...cur, path }
  }
  return undefined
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

/** Lanes split as evenly as they go into `k` runs. */
const evenGroups = (n: number, k: number) => Array.from({ length: k }, (_, g) => Math.floor(((g + 1) * n) / k) - Math.floor((g * n) / k))

/**
 * The ways round, cheapest first. "fit": the bus doesn't fit its drawn guide (detour and fork, then splits).
 * "route": it fits or has no drawn guide but couldn't be routed (splits only).
 */
export function aroundPlans(srj: SimpleRouteJsonInput, cfg: BundleConfig, index: number, why: "fit" | "route", reason: string): AroundPlan[] {
  if (!aroundApplies(srj, cfg, index)) return []
  const rb = resolveBundle(srj, cfg, index)
  const order = laneOrder(srj, cfg, index, cfg.path)
  const N = order.length
  const plans: AroundPlan[] = []
  const all = (parts: (BundleConfig | undefined)[]) => (parts.every((p) => p !== undefined) ? (parts as BundleConfig[]) : undefined)
  if (why === "fit" && cfg.path) {
    const whole = fitByJogs(srj, { ...cfg, lines: order }, index, 0)
    if (whole) plans.push({ kind: "detour", parts: [whole], cost: costOf([whole]), why: reason })
    let fork: AroundPlan | undefined
    for (let k = 1; k < N; k++) {
      const [left, right] = partsOn(cfg, order, [k, N - k], rb.pitch)
      const parts = all([fitByJogs(srj, left!, index, 1), fitByJogs(srj, right!, index, -1)])
      if (!parts) continue
      const cost = costOf(parts)
      if (!fork || cost < fork.cost - 1e-6) fork = { kind: "fork", parts, cost, why: reason }
    }
    if (fork) plans.push(fork)
    plans.sort((a, b) => a.cost - b.cost)
  }
  for (const k of [2, 3]) {
    if (N < k) continue
    const parts = partsOn(cfg, order, evenGroups(N, k), rb.pitch)
    const fitted = cfg.autoPath ? parts : all(parts.map((p) => fitByJogs(srj, p, index, 0)))
    if (fitted) plans.push({ kind: "split", parts: fitted, cost: cfg.autoPath ? Infinity : costOf(fitted), why: reason })
  }
  return plans
}

/** The report's `around` for each part of a plan. */
export function aroundReport(plan: AroundPlan, cfg: BundleConfig, index: number): NonNullable<BundleReport["around"]>[] {
  const of = bundleLabel(cfg, index)
  return plan.parts.map((p, i) => ({ kind: plan.kind, of, part: i + 1, parts: plan.parts.length, lines: p.lines ?? [], ...(p.path ? { path: p.path } : {}), why: plan.why }))
}

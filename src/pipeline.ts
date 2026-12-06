import { GuidedLanesError } from "./errors"
import { type Pt, type RectShape, dir, dist, dot, perpLeft, pointSegDist, segSegDist, sub } from "./geometry"
import { cleanPath, minSegmentLength, netMatcher, obstacleShape, resolveBundle, routeBundle, routePlan, type ResolvedBundle, type RouteContext, type RoutedBundle } from "./router"
import type { BundleConfig, RelaxConfig, RelaxReport, SrjWire } from "./types"

/**
 * Phase 2's pipeline for one bundle: route (stage 1), relax, tune, recheck.
 *
 * Stage 1 routes the bundle on its drawn (or planned) guide, as before. The relaxer then pulls that guide taut
 * and smooth in the same homotopy class; tune may change the bundle config the recheck routes with; and the
 * recheck is stage 1 again, on the relaxed guide, so every route the pipeline keeps has passed the same checks
 * as stage 1's. A recheck that fails, or comes out longer or with more bends, backs off: first by pinning the
 * guide's stage-1 vertices nearest the failure, then by pulling the whole guide back towards stage 1's with a
 * rising stiffness, and in the end by keeping stage 1's route. So relaxing never makes a valid route invalid,
 * longer, or bendier.
 *
 * The relaxer and tuner are injected. The types below mirror `relaxTree` in src/relax.ts (Phase 2 brief B)
 * structurally, so it plugs in as the default with one line once it merges; until then the default relaxer
 * returns its input and the pipeline keeps stage 1's route.
 */

/* ---- The relaxer's interface (brief B). Declared here so the pipeline builds without src/relax.ts. ---- */

export interface RelaxPt {
  x: number
  y: number
  layer?: string
}
export interface RelaxObstacle {
  shape: RectShape
  clearance: number
  layers: string[]
  net?: string[]
}
export interface RelaxInput {
  /** Trunk, start to end, as stage 1 used it (after cleanPath, before corner cuts). */
  path: RelaxPt[]
  /** Each ends on the trunk or another branch (merge point). */
  branches: RelaxPt[][]
  /** Points that may not move: path ends, pad-side branch starts, and vertices the pipeline pins when it backs off. */
  pinned: RelaxPt[]
  /** Envelope half-width: lanes on that segment × pitch / 2 + clearance. `part` is "path" or a branch index. */
  halfWidth: (part: "path" | number, segment: number) => number
  /** Other nets only; own-net copper is open. */
  obstacles: RelaxObstacle[]
  outline?: Pt[]
  boardEdge: number
  /** Soft pull to a guide (the drawn one, or stage 1's when backing off); 0 = free. */
  guide?: { path: RelaxPt[]; branches: RelaxPt[][]; stiffness: number }
  geometry: "45" | "any-angle"
  minSegment: number
  /** Iteration cap (the `relax.maxIterations` option). Not in brief B's interface; a relaxer may ignore it. */
  maxIterations?: number
}
export interface RelaxResult {
  path: RelaxPt[]
  branches: RelaxPt[][]
  iterations: number
  lengthBefore: number
  lengthAfter: number
}
export type RelaxFn = (input: RelaxInput) => RelaxResult

/** The tune step: given the relaxed bundle config, return the one the recheck routes. */
export interface TuneInput {
  ctx: RouteContext
  /** The bundle config with the relaxed guide (for a planned tree: the plan, flattened into a config). */
  cfg: BundleConfig
  index: number
  /** Stage 1's route. */
  stage1: RoutedBundle
}
export type TuneFn = (t: TuneInput) => BundleConfig

const polyLength = (pts: Pt[]) => pts.slice(1).reduce((s, q, i) => s + dist(pts[i]!, q), 0)

/** Until src/relax.ts lands: hands the guide back unchanged, so the pipeline keeps stage 1's route. */
export const identityRelax: RelaxFn = (input) => {
  const len = polyLength(input.path) + input.branches.reduce((s, b) => s + polyLength(b), 0)
  return { path: input.path, branches: input.branches, iterations: 0, lengthBefore: len, lengthAfter: len }
}

/** Until stub tuning (brief F) lands: routes the relaxed config as it is. */
export const identityTune: TuneFn = (t) => t.cfg

/** Leaves room for later length tuning before relaxing (as GridLess reserves meander room). No zones yet. */
export const reserveTuningRoom = (input: RelaxInput, _stage1: RoutedBundle): RelaxInput => input

export interface PipelineOptions {
  relax?: RelaxFn
  tune?: TuneFn
}

export interface ResolvedRelaxOptions {
  guideStiffness: number
  geometry: "45" | "any-angle"
  maxIterations: number
}

/** The bundle's relax options (its own `relax`, else the phase's), or undefined when relaxing is off. */
export function relaxOptions(own: RelaxConfig | undefined, phase: RelaxConfig | undefined, label = "(config)"): ResolvedRelaxOptions | undefined {
  const v = own ?? phase
  if (!v) return undefined
  const o = v === true ? {} : v
  const bad = (what: string) => {
    throw new GuidedLanesError("UNKNOWN_BUNDLE", label, `relax.${what}`)
  }
  if (typeof o !== "object") bad(`must be true, false or an options object`)
  if (o.guideStiffness !== undefined && !(Number.isFinite(o.guideStiffness) && o.guideStiffness >= 0)) bad(`guideStiffness must be a number ≥ 0`)
  if (o.geometry !== undefined && o.geometry !== "45" && o.geometry !== "any-angle") bad(`geometry must be "45" or "any-angle"`)
  if (o.maxIterations !== undefined && !(Number.isInteger(o.maxIterations) && o.maxIterations > 0)) bad(`maxIterations must be a whole number above 0`)
  return { guideStiffness: o.guideStiffness ?? 0, geometry: o.geometry ?? "45", maxIterations: o.maxIterations ?? 200 }
}

/** Stiffnesses the back-off tries, pulling the guide back towards stage 1's (lowest that rechecks wins). */
const BACKOFF_STIFFNESS = [1, 4, 16]
/** Stage-1 vertices within this many envelope widths of a failure are pinned on the first back-off. */
const PIN_REACH = 1.5

/**
 * Route one bundle: stage 1, then (with `relax` on) relax, tune and recheck, keeping the best route that
 * passes. Stage 1's own failures throw as before; nothing after stage 1 can make the bundle fail.
 */
export function routeBundleRelaxed(ctx: RouteContext, cfg: BundleConfig, index: number, relax: ResolvedRelaxOptions | undefined, opts: PipelineOptions = {}): RoutedBundle {
  const stage1 = routeBundle(ctx, cfg, index)
  if (!relax) return stage1
  const relaxFn = opts.relax ?? identityRelax
  const tuneFn = opts.tune ?? identityTune
  const before = { length: stage1.report.totalLength, bends: stage1.report.bends }
  const report: RelaxReport = { lengthBefore: before.length, lengthAfter: before.length, bendsBefore: before.bends, bendsAfter: before.bends, iterations: 0, rechecks: 0, backedOff: false, kept: "stage1" }
  const keep = (r: RoutedBundle, extra: Partial<RelaxReport> = {}): RoutedBundle => {
    const rep = { ...report, ...extra, lengthAfter: r.report.totalLength, bendsAfter: r.report.bends }
    return { ...r, report: { ...r.report, relax: rep } }
  }

  const rb = resolveBundle(ctx.srj, cfg, index)
  const guide = stage1Guide(cfg, stage1, rb)
  if ("skip" in guide) return keep(stage1, { reason: guide.skip })
  const base = reserveTuningRoom(relaxInput(ctx, cfg, rb, stage1, guide, relax), stage1)

  /** One relax → tune → recheck round. Returns the route, or why it can't be kept. */
  const attempt = (input: RelaxInput): { routed: RoutedBundle } | { fail: string; error?: GuidedLanesError; unchanged?: boolean } => {
    let res: RelaxResult
    try {
      res = relaxFn(input)
    } catch (e) {
      return { fail: `the relaxer failed: ${e instanceof Error ? e.message : String(e)}` }
    }
    report.iterations += res.iterations
    if (res.branches.length !== guide.branches.length) return { fail: `the relaxer returned ${res.branches.length} branches for ${guide.branches.length}` }
    if (samePolyline(res.path, guide.path) && res.branches.every((b, i) => samePolyline(b, guide.branches[i]!))) return { fail: "the relaxer left the guide as it was", unchanged: true }
    const path = res.path.map(xy)
    const branches = res.branches.map((b) => b.map(xy))
    report.rechecks++
    let routed: RoutedBundle
    try {
      routed = recheck(ctx, cfg, index, stage1, guide, path, branches, tuneFn)
    } catch (e) {
      if (e instanceof GuidedLanesError) return { fail: `the recheck failed: ${e.message}`, error: e }
      return { fail: `the recheck failed: ${e instanceof Error ? e.message : String(e)}` }
    }
    const loose = looseJoin(ctx, routed)
    if (loose) return { fail: loose }
    if (routed.report.totalLength > before.length + 1e-6) return { fail: `the relaxed route is longer (${routed.report.totalLength.toFixed(3)} mm, stage 1 ${before.length.toFixed(3)} mm)` }
    if (routed.report.bends > before.bends) return { fail: `the relaxed route has more bends (${routed.report.bends}, stage 1 ${before.bends})` }
    return { routed }
  }

  const first = attempt(base)
  if ("routed" in first) return keep(first.routed, { kept: "relaxed" })
  if (first.unchanged) return keep(stage1, { reason: first.fail })
  report.backedOff = true
  let last = first.fail

  // Back-off 1: pin the stage-1 vertices nearest the failure where stage 1 had them.
  const spots = failureSpots(first.error)
  if (spots.length) {
    const reach = PIN_REACH * Math.max(rb.pitch, ...guide.path.slice(1).map((_, k) => base.halfWidth("path", k)))
    const near = [guide.path, ...guide.branches].flatMap((line) => line.slice(1, -1)).filter((v) => spots.some((s) => dist(s, v) <= reach))
    if (near.length) {
      const r = attempt({ ...base, pinned: [...base.pinned, ...near] })
      if ("routed" in r) return keep(r.routed, { kept: "relaxed" })
      last = r.fail
    }
  }
  // Back-off 2: pull the guide back towards stage 1's, a little harder each time; the first that passes wins.
  for (const stiffness of BACKOFF_STIFFNESS) {
    if (stiffness <= relax.guideStiffness) continue
    const r = attempt({ ...base, guide: { path: guide.path, branches: guide.branches, stiffness } })
    if ("routed" in r) return keep(r.routed, { kept: "relaxed" })
    last = r.fail
    if (r.unchanged) break
  }
  return keep(stage1, { reason: last })
}

/* ---- Relax input from stage 1 ---- */

interface Stage1Guide {
  path: Pt[]
  branches: Pt[][]
  /** The drawn guide (as the user drew it), for the soft pull. */
  drawn: { path: Pt[]; branches: Pt[][] }
}

/** The guide stage 1 routed on: the plan's tree, or the drawn path and branches after cleanPath. */
function stage1Guide(cfg: BundleConfig, stage1: RoutedBundle, rb: ResolvedBundle): Stage1Guide | { skip: string } {
  if (stage1.tree) {
    const drawn = { path: cfg.path ? cleanPath(cfg.path, rb) : stage1.tree.path, branches: (cfg.branches ?? []).map((b) => cleanPath(b, rb)) }
    return { path: stage1.tree.path.map(xy), branches: stage1.tree.branches.map((b) => b.map(xy)), drawn }
  }
  if (!cfg.path) return { skip: "no path drawn: stage 1 ran straight between the pad groups, which is already taut" }
  const path = cleanPath(cfg.path, rb)
  const branches = (cfg.branches ?? []).map((b) => cleanPath(b, rb))
  if (path.length < 3 && !branches.length) return { skip: "the path is one straight: nothing to relax" }
  return { path, branches, drawn: { path, branches } }
}

function relaxInput(ctx: RouteContext, cfg: BundleConfig, rb: ResolvedBundle, stage1: RoutedBundle, guide: Stage1Guide, opts: ResolvedRelaxOptions): RelaxInput {
  const { srj } = ctx
  const sameNet = netMatcher(srj)
  const own = rb.connections.map((c) => c.name)
  const mine = (n: string) => own.some((o) => sameNet(n, o))
  const holeClear = rb.rules.traceToHole
  const obstacles: RelaxObstacle[] = []
  for (const o of srj.obstacles) {
    if (o.isCopperPour || o.connectedTo.some(mine)) continue
    if (!o.layers.includes(rb.layer) && !o.isNonPlatedHole) continue
    obstacles.push({ shape: obstacleShape(o), clearance: o.isNonPlatedHole ? holeClear : rb.clearance, layers: o.layers, net: o.connectedTo })
  }
  // Earlier phases' traces and earlier bundles' copper, as thin rotated rectangles.
  const segs: { a: Pt; b: Pt; width: number; layer: string; connection: string }[] = [...ctx.routed]
  for (const t of srj.traces ?? []) {
    const w = t.route.filter((r): r is SrjWire => r.route_type === "wire")
    for (let i = 0; i < w.length - 1; i++) if (w[i]!.layer === w[i + 1]!.layer) segs.push({ a: w[i]!, b: w[i + 1]!, width: w[i]!.width, layer: w[i]!.layer, connection: t.connection_name ?? t.pcb_trace_id })
  }
  for (const s of segs) {
    if (s.layer !== rb.layer || mine(s.connection)) continue
    obstacles.push({ shape: segmentShape(s.a, s.b, s.width), clearance: rb.clearance, layers: [s.layer], net: [s.connection] })
  }
  // Lanes per straight, counted where stage 1's lanes cross the straight's midpoint square to it.
  const lines = [guide.path, ...guide.branches]
  const lanes = stage1.copper.filter((c) => c.role === "lane" && c.layer === rb.layer)
  const N = rb.connections.length
  const reach = ((N - 1) * rb.pitch) / 2 + rb.pitch / 2
  const counts = lines.map((line) =>
    line.slice(0, -1).map((a, k) => {
      const b = line[k + 1]!
      const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
      const n = perpLeft(dir(a, b))
      const p = { x: m.x + n.x * reach, y: m.y + n.y * reach }
      const q = { x: m.x - n.x * reach, y: m.y - n.y * reach }
      return new Set(lanes.filter((c) => segSegDist(c.a, c.b, p, q) < 1e-9).map((c) => c.connection)).size
    }),
  )
  // A straight no lane crosses at its midpoint (a corner cut took it) carries what its neighbours do.
  for (const c of counts) for (let k = 0; k < c.length; k++) if (!c[k]) c[k] = Math.max(c[k - 1] ?? 0, c[k + 1] ?? 0, 1)
  const halfWidth = (part: "path" | number, segment: number) => {
    const n = counts[part === "path" ? 0 : part + 1]?.[segment] ?? N
    return (n * rb.pitch) / 2 + rb.clearance
  }
  const pinned: Pt[] = [guide.path[0]!, guide.path[guide.path.length - 1]!, ...guide.branches.map((b) => b[0]!)]
  return {
    path: guide.path.map((p) => ({ ...p, layer: rb.layer })),
    branches: guide.branches.map((b) => b.map((p) => ({ ...p, layer: rb.layer }))),
    pinned,
    halfWidth,
    obstacles,
    outline: rb.rules.outline,
    boardEdge: rb.rules.boardEdge,
    guide: { path: guide.drawn.path, branches: guide.drawn.branches, stiffness: opts.guideStiffness },
    geometry: opts.geometry,
    minSegment: minSegmentLength(rb.width),
    maxIterations: opts.maxIterations,
  }
}

/** A trace segment as a rotated rectangle. */
function segmentShape(a: Pt, b: Pt, width: number): RectShape {
  const l = dist(a, b)
  const ang = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI
  return { center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, width: l + width, height: width, rotation: ang }
}

/* ---- Recheck ---- */

function recheck(ctx: RouteContext, cfg: BundleConfig, index: number, stage1: RoutedBundle, guide: Stage1Guide, path: Pt[], branches: Pt[][], tune: TuneFn): RoutedBundle {
  const oldLines = [guide.path, ...guide.branches]
  const newLines = [path, ...branches]
  if (stage1.tree) {
    const plan = { ...stage1.tree, path, branches, tapPoints: remapTaps(stage1.tree.tapPoints, oldLines, newLines) }
    return routePlan(ctx, cfg, plan, index, (inner) => tune({ ctx, cfg: inner, index, stage1 }))
  }
  const relaxed: BundleConfig = {
    ...cfg,
    path,
    ...(cfg.branches ? { branches } : {}),
    ...(cfg.tapPoints ? { tapPoints: remapTaps(cfg.tapPoints, oldLines, newLines) } : {}),
  }
  return routeBundle(ctx, tune({ ctx, cfg: relaxed, index, stage1 }), index)
}

/** Each tap point moves to the nearest point of the same line (trunk or branch) on the relaxed guide. */
function remapTaps(taps: Record<string, Pt>, oldLines: Pt[][], newLines: Pt[][]): Record<string, Pt> {
  const out: Record<string, Pt> = {}
  for (const [name, p] of Object.entries(taps)) {
    const node = oldLines.findIndex((l) => l.slice(0, -1).some((a, k) => pointSegDist(p, a, l[k + 1]!) < 1e-6))
    out[name] = node < 0 ? p : nearestOn(newLines[node]!, p)
  }
  return out
}

function nearestOn(line: Pt[], p: Pt): Pt {
  let best = line[0]!
  let bd = Infinity
  for (let k = 0; k < line.length - 1; k++) {
    const a = line[k]!
    const b = line[k + 1]!
    const L = dist(a, b)
    if (L < 1e-12) continue
    const u = dir(a, b)
    const t = Math.max(0, Math.min(L, dot(sub(p, a), u)))
    const q = { x: a.x + u.x * t, y: a.y + u.y * t }
    const d = dist(p, q)
    if (d < bd) [best, bd] = [q, d]
  }
  return best
}

/** A same-net join (guides planner, mergeNets) starts on its net's copper; a moved lane can leave it loose. */
function looseJoin(ctx: RouteContext, routed: RoutedBundle): string | undefined {
  const joins = routed.tree?.joins
  if (!joins) return undefined
  const sameNet = netMatcher(ctx.srj)
  for (const [name, lines] of Object.entries(joins))
    for (const l of lines) {
      const start = l[0]!
      const on = routed.copper.some((c) => c.role !== "extra" && c.role !== "via" && sameNet(c.connection, name) && pointSegDist(start, c.a, c.b) <= c.width / 2 + 1e-6)
      if (!on) return `the same-net join of ${name} at (${start.x.toFixed(3)}, ${start.y.toFixed(3)}) no longer meets its lane`
    }
  return undefined
}

/* ---- Back-off ---- */

/** Where a recheck failed: the coordinates its error names (a lane segment, an obstacle, a pad). */
function failureSpots(err?: GuidedLanesError): Pt[] {
  if (!err) return []
  const out: Pt[] = []
  for (const e of [err, ...(err.also ?? [])]) {
    if (e.refusal?.kind === "near-pad") out.push(...e.refusal.lane)
    for (const m of `${e.message} ${e.at ?? ""}`.matchAll(/\((-?\d+(?:\.\d+)?), (-?\d+(?:\.\d+)?)\)/g)) out.push({ x: Number(m[1]), y: Number(m[2]) })
  }
  return out
}

const xy = (p: { x: number; y: number }): Pt => ({ x: p.x, y: p.y })

function samePolyline(a: { x: number; y: number }[], b: { x: number; y: number }[]) {
  return a.length === b.length && a.every((p, i) => dist(p, b[i]!) < 1e-9)
}

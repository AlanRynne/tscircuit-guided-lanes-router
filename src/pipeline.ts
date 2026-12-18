import { stage } from "./perf"
import { GuidedLanesError } from "./errors"
import { relaxTree, type RelaxInput, type RelaxObstacle, type RelaxPt, type RelaxResult } from "./relax"
import { type Pt, type RectShape, dir, dist, dot, perpLeft, pointSegDist, segSegDist, sub } from "./geometry"
import { parseLength } from "./units"
import { defaultCornerLength, minSegmentLength, netMatcher, obstacleShape, padsOf, resolveBundle, type Pad, type ResolvedBundle, type RoutedBundle } from "./bundle"
import { cleanPath } from "./path"
import { QUALITY_BOUNDS, measureQuality } from "./quality"
import { routeBundle, routePlan, type RouteContext } from "./router"
import type { BundleConfig, GuidedPt, RelaxConfig, RelaxReport, SrjWire, ViaRowReport } from "./types"
import { layerChanges } from "./viarow"
import { replaySaved } from "./saved"
import { type AutoPathResult, type EndGroup, type PlanCache, endVariants, planDirectPath, splitEnds } from "./autopath"
import { padGroups } from "./around"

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
 * The relaxer and tuner are injected: the default relaxer is `relaxTree` (src/relax.ts), the default tuner
 * routes the relaxed config as it is until stub tuning (Phase 2 brief F) lands.
 */

export type { RelaxPt, RelaxObstacle, RelaxInput, RelaxResult } from "./relax"
export type RelaxFn = (input: RelaxInput) => RelaxResult

/** The tune step: given the relaxed bundle config, return the one the recheck routes. */
export interface TuneStepInput {
  ctx: RouteContext
  /** The bundle config with the relaxed guide (for a planned tree: the plan, flattened into a config). */
  cfg: BundleConfig
  index: number
  /** Stage 1's route. */
  stage1: RoutedBundle
}
export type TuneStep = (t: TuneStepInput) => BundleConfig

const polyLength = (pts: Pt[]) => pts.slice(1).reduce((s, q, i) => s + dist(pts[i]!, q), 0)

/** Hands the guide back unchanged, so the pipeline keeps stage 1's route (for comparisons and tests). */
export const identityRelax: RelaxFn = (input) => {
  const len = polyLength(input.path) + input.branches.reduce((s, b) => s + polyLength(b), 0)
  return { path: input.path, branches: input.branches, iterations: 0, lengthBefore: len, lengthAfter: len }
}

/** Until stub tuning (brief F) lands: routes the relaxed config as it is. */
export const identityTune: TuneStep = (t) => t.cfg

/** Leaves room for later length tuning before relaxing (as GridLess reserves meander room). No zones yet. */
export const reserveTuningRoom = (input: RelaxInput, _stage1: RoutedBundle): RelaxInput => input

export interface PipelineOptions {
  relax?: RelaxFn
  tune?: TuneStep
  /** Places split bundles' via rows (src/split.ts). Default `placeViaRow` (src/viarow.ts). */
  viaRow?: import("./split").ViaRowFn
  /** Delay per mm of trace on a layer (ps/mm), for delay matching and lane delays. Default: the impedance solver's (src/impedance.ts), at the lane's width on each layer. */
  delayPerMm?: import("./delay").DelayPerMmFn
  /** tscircuit port selectors by pcb_port_id (`.U1 > port.pin3`), for saved routes (src/saved.ts); read from `circuit`. */
  selectors?: Map<string, string>
  /** How guide quality is graded; `path: "auto"` avoids what its courtesy term counts. */
  quality?: import("./types").QualityOptions
}

export interface ResolvedRelaxOptions {
  guideStiffness: number
  /** Unset: the bundle's own `geometry`. */
  geometry?: "45" | "any-angle"
  maxIterations: number
}

/** The bundle's relax options (its own `relax`, else the phase's), or undefined when relaxing is off. */
export function relaxOptions(own: RelaxConfig | undefined, phase: RelaxConfig | undefined, label = "(config)"): ResolvedRelaxOptions | undefined {
  // On unless turned off (Phase 2 G): relaxing never makes a valid route invalid, and never longer.
  const v = own ?? phase ?? true
  if (!v) return undefined
  const o = v === true ? {} : v
  const bad = (what: string) => {
    throw new GuidedLanesError("CONFIG_INVALID", label, `relax.${what}`)
  }
  if (typeof o !== "object") bad(`must be true, false or an options object`)
  if (o.guideStiffness !== undefined && !(Number.isFinite(o.guideStiffness) && o.guideStiffness >= 0)) bad(`guideStiffness must be a number ≥ 0`)
  if (o.geometry !== undefined && o.geometry !== "45" && o.geometry !== "any-angle") bad(`geometry must be "45" or "any-angle"`)
  if (o.maxIterations !== undefined && !(Number.isInteger(o.maxIterations) && o.maxIterations > 0)) bad(`maxIterations must be a whole number above 0`)
  return { guideStiffness: o.guideStiffness ?? 0, geometry: o.geometry, maxIterations: o.maxIterations ?? 200 }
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
  // A bus whose saved routes still match (src/saved.ts) replays them: no stage 1, relax or tune, only the recheck.
  // When they no longer fit the board, the bus is routed again from its guide, with a note (SAVED_CLASH).
  if (cfg.replay !== undefined) {
    const { replay, ...rest } = cfg
    try {
      return stage("stage1", () => replaySaved(ctx, rest, index, replay, opts.selectors))
    } catch (err) {
      if (!(err instanceof GuidedLanesError)) throw err
      const savedMiss = { code: "SAVED_CLASH" as const, why: err.message.replace(/ \[guided-lanes:[^\]]*\]$/, "") }
      const routed = routeBundleRelaxed(ctx, { ...rest, savedMiss }, index, relax, opts)
      return routed
    }
  }
  // path: "auto" (src/autopath.ts): plan the guide, then route on it as on a drawn one; if that route fails in a
  // way another plan may avoid, plan again with other exits or stand-offs (planAndRoute).
  if (cfg.autoPath) {
    let result: ReturnType<typeof planAndRoute>
    try {
      result = planAndRoute(ctx, cfg, index, relax, opts)
    } catch (e) {
      if (!(e instanceof GuidedLanesError)) throw e
      // An end whose pads sit in separate rows: one trunk, and the rows tap it (D-025).
      const tree = treeFromRows(ctx, cfg, index, relax, opts, e)
      if (!tree) throw e
      const report = { ...tree.routed.report, autoPath: { path: tree.path, layer: tree.planned.layer, step: tree.planned.step, standoff: tree.planned.standoff, expanded: tree.planned.expanded, tree: true, tries: [`direct: ${e.code}`] } }
      return { ...tree.routed, report: { ...report, ...(cfg.savedMiss ? { savedMiss: cfg.savedMiss } : {}) } }
    }
    const { routed, planned, cfg: used, tries } = result
    const report = { ...routed.report, autoPath: { path: planned.path, layer: planned.layer, step: planned.step, standoff: planned.standoff, expanded: planned.expanded, ...(tries.length ? { tries } : {}), ...(used.inwardExits ? { inward: true } : {}) } }
    return { ...routed, report: { ...report, ...(cfg.savedMiss ? { savedMiss: cfg.savedMiss } : {}) } }
  }
  const routed = routeAndRelax(ctx, cfg, index, relax, opts)
  const report = routed.report
  return cfg.savedMiss ? { ...routed, report: { ...report, savedMiss: cfg.savedMiss } } : routed
}

/** At most this many plans per bundle leaving outward, and this many leaving inward; no new one after this long (ms). */
const MAX_TRIES = 6
const INWARD_TRIES = 4
/** The dip cost of the second plan made when a route dips far (AutoPathOptions.dipCost). */
const ALT_DIP_COST = 1
const TRY_BUDGET_MS = 15_000

/**
 * path: "auto": one search over every way to leave each end (src/autopath.ts endVariants: each direction its pads
 * face, outward and inward, at a few stand-offs), scored by guide quality (D-021), then stage 1 on the guide it
 * found. When stage 1 refuses, the variants it refused (the end its refusal names, else both) are banned and the
 * search runs again on the same board field. The first route that passes wins; if none does, the first refusal is
 * thrown (the plan a user would get without the retries).
 */
function planAndRoute(ctx: RouteContext, cfg: BundleConfig, index: number, relax: ResolvedRelaxOptions | undefined, opts: PipelineOptions) {
  const rb = resolveBundle(ctx.srj, cfg, index)
  if ((cfg.entry ?? "direct") !== "direct" || cfg.tree || cfg.branches?.length || rb.layers)
    throw new GuidedLanesError("CONFIG_INVALID", rb.label, 'path: "auto" plans direct-entry bundles only (no taps, fanout, tree, branches or split layers); draw a path for this one')
  const t0 = performance.now()
  const variants = endVariants(ctx.srj, rb)
  const banned = new Set<string>()
  const cache: PlanCache = new Map()
  const tries: string[] = []
  let first: unknown
  // After a refusal, the next plan leaves the other way (outward/inward) when it can: stage 1 refuses the two for
  // different reasons, and the tries shouldn't all go to one.
  let mode: boolean | undefined
  const lastMessage = new Map<boolean, string>()
  // A variant's exit without its stand-off: "← offset +1" → "← offset".
  const family = (id: string) => id.replace(/ \+\d+$/, "")
  // Each way of leaving has its own budget of plans, so one that stage 1 keeps refusing can't starve the other.
  const plans = new Map<boolean, number>([[false, 0], [true, 0]])
  const budget = (inward: boolean) => (inward ? INWARD_TRIES : MAX_TRIES)
  const canLeave = (inward: boolean) => plans.get(inward)! < budget(inward) && ([0, 1] as const).every((k) => variants[k].some((v) => v.inward === inward && !banned.has(`${k}:${v.id}`)))
  while ((canLeave(false) || canLeave(true)) && (tries.length === 0 || performance.now() - t0 < TRY_BUDGET_MS)) {
    let planned: AutoPathResult
    try {
      const m = mode !== undefined && canLeave(mode) ? mode : !canLeave(false) ? true : !canLeave(true) ? false : undefined
      planned = stage("autopath", () => planDirectPath(ctx.srj, rb, { copper: ctx.routed, variants, banned, cache, quality: opts.quality, mode: m }))
    } catch (e) {
      if (!(e instanceof GuidedLanesError)) throw e
      first ??= e
      break
    }
    const key = `${planned.variants[0]} / ${planned.variants[1]}`
    plans.set(planned.inward, plans.get(planned.inward)! + 1)
    try {
      const used: BundleConfig = { ...cfg, autoPath: false, path: planned.path, ...(planned.layer !== rb.layer ? { layer: planned.layer } : {}), ...(planned.inward ? { inwardExits: true } : {}) }
      const routed = routeAndRelax(ctx, used, index, relax, opts)
      if (planned.inward && !endsOnPadLayers(ctx, routed)) throw new GuidedLanesError("LAYER_MISMATCH", rb.label, "a lane ends on the wrong layer at its pad")
      // A long dip onto another layer: plan once more with dips costing as much as the length they save, and keep
      // whichever route grades better (D-021). One cost can't do both: a dive under a big part is often worth it,
      // a long run beside the parts on the other layer rarely is.
      const q = measureQuality(ctx.srj, { report: routed.report, traces: routed.traces, guide: planned.path }, opts.quality)
      if (q.dip > QUALITY_BOUNDS.dip.good) {
        try {
          const alt = stage("autopath", () => planDirectPath(ctx.srj, rb, { copper: ctx.routed, variants, banned, cache, quality: opts.quality, dipCost: ALT_DIP_COST }))
          const altCfg: BundleConfig = { ...cfg, autoPath: false, path: alt.path, ...(alt.layer !== rb.layer ? { layer: alt.layer } : {}), ...(alt.inward ? { inwardExits: true } : {}) }
          const altRouted = routeAndRelax(ctx, altCfg, index, relax, opts)
          const qa = measureQuality(ctx.srj, { report: altRouted.report, traces: altRouted.traces, guide: alt.path }, opts.quality)
          if (qa.score > q.score && (!alt.inward || endsOnPadLayers(ctx, altRouted))) return { routed: altRouted, planned: alt, cfg: altCfg, tries }
        } catch (e) {
          if (!(e instanceof GuidedLanesError)) throw e
        }
      }
      return { routed, planned, cfg: used, tries }
    } catch (e) {
      if (!(e instanceof GuidedLanesError)) throw e
      first ??= e
      tries.push(`${key}: ${e.code}`)
      // Stubs that join the lane past the guide's first (or last) bend: stage 1 says how much longer that straight
      // must be. The same end is planned again with a lead at least that long, before anything is banned.
      if (e.lengthen && planned.path.length >= 2) {
        const k = e.lengthen.end
        const P = planned.path
        const seg = k === 0 ? dist(P[0]!, P[1]!) : dist(P[P.length - 2]!, P[P.length - 1]!)
        const v = variants[k].find((x) => x.id === planned.variants[k])
        const need = seg + e.lengthen.by
        if (v && need > (v.minLead ?? 0) + 1e-3) {
          // The stubs join at the same place whatever the stand-off: every stand-off of this exit learns it (less
          // the extra stand-off it starts with).
          for (const x of variants[k]) if (family(x.id) === family(v.id)) x.minLead = Math.max(x.minLead ?? 0, need - (x.extra - v.extra))
          mode = planned.inward
          continue
        }
      }
      // Ban what the refusal names: the far end's variant, the start's, or both. When the same refusal comes back
      // after a change at one end, that end wasn't the cause: ban the other end's too. When the named end has
      // nothing left to try, try the other.
      const named = refusedEnd(e.message, variants[0][0]!.group, variants[1][0]!.group)
      const same = e.message === lastMessage.get(planned.inward)
      lastMessage.set(planned.inward, e.message)
      // (Not when the refusal names its end outright: a stub that can't leave the start is the start's problem.)
      const explicit = /end stub|far end|start stub|start end/.test(e.message)
      const ends: (0 | 1)[] = named === -1 || (same && !explicit) ? [0, 1] : [named]
      const before = banned.size
      // A stub that can't take the exit (AMBIGUOUS_PAD_EXIT) won't take it at another stand-off either: ban the
      // direction at every stand-off. Other refusals ban just the variant tried.
      const ban = (k: 0 | 1) => {
        const id = planned.variants[k]!
        const hit = e.code === "AMBIGUOUS_PAD_EXIT" ? variants[k]!.filter((v) => family(v.id) === family(id)).map((v) => v.id) : [id]
        if (variants[k]!.some((v) => !hit.includes(v.id) && !banned.has(`${k}:${v.id}`))) for (const b of hit) banned.add(`${k}:${b}`)
      }
      for (const k of ends) ban(k)
      if (banned.size === before && ends.length === 1) ban(ends[0] === 0 ? 1 : 0)
      if (banned.size === before) break
      mode = !planned.inward
    }
  }
  throw first
}

/**
 * The end whose pads sit in two or more separate rows (parallel pad groups of 2+ pads each, src/around.ts
 * `padGroups`), when the other end is one group: that end's pads, and which end it is. Else undefined.
 */
export function rowsEnd(srj: RouteContext["srj"], rb: ResolvedBundle): { pads: Pad[]; k: 0 | 1 } | undefined {
  const pads = rb.connections.map((c) => padsOf(srj, c, rb, "direct", false))
  if (pads.some((p) => p.length !== 2)) return undefined
  const ends = splitEnds(pads)
  const groups = ends.map((E) => padGroups(E))
  const count = groups.map((g) => new Set(g).size)
  const k = count[0]! > 1 && count[1] === 1 ? 0 : count[1]! > 1 && count[0] === 1 ? 1 : undefined
  if (k === undefined) return undefined
  const E = ends[k]!
  const g = groups[k]!
  const sizes = new Map<number, number>()
  for (const x of g) sizes.set(x, (sizes.get(x) ?? 0) + 1)
  if ([...sizes.values()].some((n) => n < 2)) return undefined
  // Rows: every pad's long axis the same way (pads on two sides of a chip are corner pins, src/corner.ts).
  const axis = (q: Pad) => (q.shape ? Math.round(((((q.shape.rotation ?? 0) + (q.shape.width >= q.shape.height ? 0 : 90)) % 180) + 180) % 180) : -1)
  if (new Set(E.map(axis)).size !== 1) return undefined
  return { pads: E, k }
}

/**
 * path: "auto" for an end whose pads sit in separate rows (D-025): the direct planner plans the trunk for the
 * whole bus, the trunk is run back along the rows past the farthest pad, and the bus is routed as a tap tree on it
 * (`entry: "taps"`, `tree: "auto"`: the comb gives each row a branch). Undefined when the bus has no such end or
 * the tree doesn't route either.
 */
function treeFromRows(ctx: RouteContext, cfg: BundleConfig, index: number, relax: ResolvedRelaxOptions | undefined, opts: PipelineOptions, why: GuidedLanesError) {
  if (why.code === "CONFIG_INVALID") return undefined
  const rb = resolveBundle(ctx.srj, cfg, index)
  const rows = rowsEnd(ctx.srj, rb)
  if (!rows) return undefined
  let planned: AutoPathResult
  try {
    // The other end is entered straight, centred on its pads: no lateral offset there (the rows' end may take one;
    // the trunk is run back along the rows anyway).
    const variants = endVariants(ctx.srj, rb)
    const k = (1 - rows.k) as 0 | 1
    variants[k] = variants[k].map((v) => ({ ...v, group: { ...v.group, offsets: [0, 0] as [number, number] } }))
    planned = stage("autopath", () => planDirectPath(ctx.srj, rb, { copper: ctx.routed, quality: opts.quality, variants }))
  } catch (e) {
    if (!(e instanceof GuidedLanesError)) throw e
    return undefined
  }
  if (planned.path.length < 2) return undefined
  // The trunk starts in front of the rows.
  const c = { x: rows.pads.reduce((s, q) => s + q.pos.x, 0) / rows.pads.length, y: rows.pads.reduce((s, q) => s + q.pos.y, 0) / rows.pads.length }
  const P = dist(planned.path[0]!, c) <= dist(planned.path[planned.path.length - 1]!, c) ? [...planned.path] : [...planned.path].reverse()
  // Back along the rows, square to the trunk's first straight, past the farthest pad on the side with more of them.
  const ex = dir(P[0]!, P[1]!)
  const along = perpLeft(ex)
  const proj = rows.pads.map((q) => dot(sub(q.pos, P[0]!), along))
  const lo = Math.min(...proj)
  const hi = Math.max(...proj)
  const reach = Math.abs(lo) > Math.abs(hi) ? lo - ROW_TRUNK_PAST : hi + ROW_TRUNK_PAST
  const path: GuidedPt[] = [{ x: P[0]!.x + along.x * reach, y: P[0]!.y + along.y * reach }, ...P]
  try {
    const used: BundleConfig = { ...cfg, autoPath: false, path, entry: "taps", tree: "auto", ...(planned.layer !== rb.layer ? { layer: planned.layer } : {}) }
    return { routed: routeAndRelax(ctx, used, index, relax, opts), planned, path }
  } catch (e) {
    if (!(e instanceof GuidedLanesError)) throw e
      return undefined
  }
}

/** How far past the farthest pad of the rows a row trunk starts (mm). */
const ROW_TRUNK_PAST = 1.5

/**
 * Which end a stage 1 refusal is about: the one it names, else the one whose pad it names, else the one nearer the
 * point it gives (`near (x, y)`), else -1 (both).
 */
function refusedEnd(message: string, ga: EndGroup, gb: EndGroup): 0 | 1 | -1 {
  if (/end stub|far end/.test(message)) return 1
  if (/start stub|start end/.test(message)) return 0
  const names = (g: EndGroup) => g.pads.some((q) => [q.label, q.point.pcb_port_id].some((n) => n && new RegExp(`\\b${n}\\b`).test(message)))
  const na = names(ga)
  const nb = names(gb)
  if (na !== nb) return na ? 0 : 1
  const [a, b] = [ga.c, gb.c]
  const m = /near \((-?[\d.]+), (-?[\d.]+)\)/.exec(message)
  if (!m) return -1
  const q = { x: Number(m[1]), y: Number(m[2]) }
  const da = Math.hypot(q.x - a.x, q.y - a.y)
  const db = Math.hypot(q.x - b.x, q.y - b.y)
  return da < db / 2 ? 0 : db < da / 2 ? 1 : -1
}

/** Every trace starts and ends on its pads' layers (a via row too near a pad can leave a lane on the other layer). */
function endsOnPadLayers(ctx: RouteContext, r: RoutedBundle): boolean {
  type P = { x: number; y: number; layer?: string }
  for (const t of r.traces as { connection_name?: string; route: P[] }[]) {
    const conn = ctx.srj.connections.find((c) => c.name === t.connection_name || (t.connection_name ?? "").startsWith(`${c.name}_`))
    if (!conn || t.route.length < 2) continue
    for (const q of [t.route[0]!, t.route[t.route.length - 1]!]) {
      let best: P | undefined
      let d = Infinity
      for (const p of conn.pointsToConnect as P[]) {
        const dd = Math.hypot(p.x - q.x, p.y - q.y)
        if (dd < d) [d, best] = [dd, p]
      }
      if (!best || d > 1e-3 || !best.layer || !q.layer || best.layer === q.layer) continue
      // A through-hole pad is on every layer it lists.
      const onPad = ctx.srj.obstacles.some((o) => o.layers?.includes(q.layer!) && Math.abs(o.center.x - q.x) <= o.width / 2 + 1e-6 && Math.abs(o.center.y - q.y) <= o.height / 2 + 1e-6)
      if (!onPad) return false
    }
  }
  return true
}


function routeAndRelax(ctx: RouteContext, cfg: BundleConfig, index: number, relax: ResolvedRelaxOptions | undefined, opts: PipelineOptions): RoutedBundle {
  const stage1 = stage("stage1", () => routeBundle(ctx, cfg, index))
  if (!relax) return stage1
  // A relaxed guide that keeps its angles is routed with geometry: "any-angle" (a 45° one routes either way).
  const geometry = relax.geometry ?? cfg.geometry ?? "45"
  if (geometry === "any-angle") cfg = { ...cfg, geometry }
  relax = { ...relax, geometry }
  const relaxFn = opts.relax ?? relaxTree
  const tuneFn = opts.tune ?? identityTune
  const viasOf = (r: RoutedBundle) => r.traces.reduce((k, t) => k + t.route.filter((q) => q.route_type === "via").length, 0)
  const before = { length: stage1.report.totalLength, bends: stage1.report.bends, vias: viasOf(stage1) }
  const report: RelaxReport = { lengthBefore: before.length, lengthAfter: before.length, bendsBefore: before.bends, bendsAfter: before.bends, iterations: 0, rechecks: 0, backedOff: false, kept: "stage1" }
  const keep = (r: RoutedBundle, extra: Partial<RelaxReport> = {}): RoutedBundle => {
    const rep = { ...report, ...extra, lengthAfter: r.report.totalLength, bendsAfter: r.report.bends }
    return { ...r, report: { ...r.report, relax: rep } }
  }

  const rb = resolveBundle(ctx.srj, cfg, index)
  const found = stage1Guide(cfg, stage1, rb)
  if ("skip" in found) return keep(stage1, { reason: found.skip })
  // Lines tap into their straights where stage 1 joined them: first try with those points held (withTapPins), so
  // the straights lines tap into stay put; if that doesn't route, relax the guide as it is.
  const pinnedGuide = cfg.entry === "taps" ? withTapPins(found, stage1, rb) : found
  const guides = pinnedGuide.taps.length ? [pinnedGuide, found] : [found]

  /** One relax → tune → recheck round. Returns the route, or why it can't be kept. */
  const attempt = (input: RelaxInput, guide: Stage1Guide): { routed: RoutedBundle } | { fail: string; error?: GuidedLanesError; unchanged?: boolean } => {
    let res: RelaxResult
    try {
      res = stage("relax", () => relaxFn(input))
    } catch (e) {
      return { fail: `the relaxer failed: ${e instanceof Error ? e.message : String(e)}` }
    }
    report.iterations += res.iterations
    if (res.branches.length !== guide.branches.length) return { fail: `the relaxer returned ${res.branches.length} branches for ${guide.branches.length}` }
    if (samePolyline(res.path, guide.path) && res.branches.every((b, i) => samePolyline(b, guide.branches[i]!))) return { fail: "the relaxer left the guide as it was", unchanged: true }
    // Layers stay on the vertices: the recheck places a via row wherever the layer changes.
    const layered = res.path.some((p) => p.layer !== undefined && p.layer !== rb.layer)
    const path = res.path.map((p): GuidedPt => (layered && p.layer !== undefined ? { x: p.x, y: p.y, layer: p.layer } : xy(p)))
    const branches = res.branches.map((b) => b.map(xy))
    report.rechecks++
    let routed: RoutedBundle
    try {
      routed = stage("recheck", () => recheck(ctx, cfg, index, stage1, guide, path, branches, tuneFn))
    } catch (e) {
      if (e instanceof GuidedLanesError) return { fail: `the recheck failed: ${e.message}`, error: e }
      return { fail: `the recheck failed: ${e instanceof Error ? e.message : String(e)}` }
    }
    const loose = looseJoin(ctx, routed)
    if (loose) return { fail: loose }
    if (routed.report.totalLength > before.length + 1e-6) return { fail: `the relaxed route is longer (${routed.report.totalLength.toFixed(3)} mm, stage 1 ${before.length.toFixed(3)} mm)` }
    if (routed.report.bends > before.bends) return { fail: `the relaxed route has more bends (${routed.report.bends}, stage 1 ${before.bends})` }
    // A shorter guide can make lanes cross (a swap block, with its vias): not worth the length it saves.
    const vias = viasOf(routed)
    if (vias > before.vias) return { fail: `the relaxed route needs more vias (${vias}, stage 1 ${before.vias})` }
    return { routed }
  }

  /** Relax one guide, backing off on failure. */
  const run = (guide: Stage1Guide): { routed: RoutedBundle } | { fail: string; unchanged?: boolean } => {
    const base = reserveTuningRoom(relaxInput(ctx, cfg, rb, stage1, guide, relax), stage1)
    const first = attempt(base, guide)
    if ("routed" in first || first.unchanged) return first
    report.backedOff = true
    let last = first.fail
    // Back-off 1: pin the stage-1 vertices nearest the failure where stage 1 had them.
    const spots = failureSpots(first.error)
    if (spots.length) {
      const reach = PIN_REACH * Math.max(rb.pitch, ...guide.path.slice(1).map((_, k) => base.halfWidth("path", k)))
      const near = [guide.path, ...guide.branches].flatMap((line) => line.slice(1, -1)).filter((v) => spots.some((s) => dist(s, v) <= reach))
      if (near.length) {
        const r = attempt({ ...base, pinned: [...base.pinned, ...near] }, guide)
        if ("routed" in r) return r
        last = r.fail
      }
    }
    // Back-off 2: pull the guide back towards stage 1's, a little harder each time; the first that passes wins.
    for (const stiffness of BACKOFF_STIFFNESS) {
      if (stiffness <= relax.guideStiffness) continue
      const r = attempt({ ...base, guide: { path: guide.path, branches: guide.branches, stiffness } }, guide)
      if ("routed" in r) return r
      last = r.fail
      if (r.unchanged) break
    }
    return { fail: last }
  }

  let last: { fail: string; unchanged?: boolean } | undefined
  for (const [i, guide] of guides.entries()) {
    // The free guide after a pinned one that failed counts as backing off.
    if (i > 0 && !last?.unchanged) report.backedOff = true
    const r = run(guide)
    if ("routed" in r) return keep(r.routed, { kept: "relaxed", tapsHeld: guide.taps.length })
    last = r
  }
  return keep(stage1, { reason: last!.fail })
}

/* ---- Relax input from stage 1 ---- */

interface Stage1Guide {
  path: Pt[]
  branches: Pt[][]
  /** Where lines tap into the guide: vertices of `path`/`branches`, pinned while relaxing. */
  taps: Pt[]
  /** The drawn guide (as the user drew it), for the soft pull. */
  drawn: { path: Pt[]; branches: Pt[][] }
}

/** The guide stage 1 routed on: the plan's tree, or the drawn path and branches after cleanPath. */
function stage1Guide(cfg: BundleConfig, stage1: RoutedBundle, rb: ResolvedBundle): Stage1Guide | { skip: string } {
  if (stage1.tree) {
    const drawn = { path: cfg.path ? cleanPath(cfg.path, rb, cfg.geometry) : stage1.tree.path, branches: (cfg.branches ?? []).map((b) => cleanPath(b, rb, cfg.geometry)) }
    return { path: stage1.tree.path.map(xy), branches: stage1.tree.branches.map((b) => b.map(xy)), taps: [], drawn }
  }
  if (!cfg.path) return { skip: "no path drawn: stage 1 ran straight between the pad groups, which is already taut" }
  const path = cleanPath(cfg.path, rb, cfg.geometry)
  const branches = (cfg.branches ?? []).map((b) => cleanPath(b, rb, cfg.geometry))
  const { changes } = layerChanges(path, rb.layer)
  if (path.length - changes.length < 3 && !branches.length) return { skip: "the path is one straight: nothing to relax" }
  const rows = stage1.report.viaRows ?? []
  if (!rows.length) return { path, branches, taps: [], drawn: { path, branches } }
  const pinned = withRowPins(path, rows, rowMargin(cfg, rb))
  return { path: pinned.path, branches, taps: pinned.pins, drawn: { path, branches } }
}

/** The straight a via row needs either side of its row, past the row itself: a corner cut there would eat into it. */
const rowMargin = (cfg: BundleConfig, rb: ResolvedBundle) =>
  cfg.cornerLength !== undefined ? Math.max(parseLength(cfg.cornerLength, "cornerLength"), minSegmentLength(rb.width)) : defaultCornerLength(((rb.connections.length - 1) * rb.pitch) / 2, rb.width)

/**
 * A via row sits on a straight of the guide: the relaxer keeps a layer change where it is, and pinning a vertex
 * either side of the row (half its length plus a corner cut out) keeps the straight through it straight, so the
 * recheck can place the row again.
 */
function withRowPins(path: GuidedPt[], rows: ViaRowReport[], margin: number): { path: GuidedPt[]; pins: Pt[] } {
  const out = [...path]
  const pins: Pt[] = []
  for (const r of rows) {
    const i = out.findIndex((q) => dist(q, r.at) < 1e-6)
    if (i <= 0 || i >= out.length - 1) continue
    pins.push(xy(out[i]!))
    const reach = r.length / 2 + margin
    // After the change first (indices before it stay put), then before it.
    const B = out[i + 1]!
    if (dist(out[i]!, B) > reach + 1e-6) {
      const q = { ...xy(out[i]!), layer: r.to }
      const u = dir(out[i]!, B)
      const p = { x: q.x + u.x * reach, y: q.y + u.y * reach, layer: r.to }
      out.splice(i + 1, 0, p)
      pins.push(xy(p))
    }
    const A = out[i - 1]!
    if (dist(A, out[i]!) > reach + 1e-6) {
      const u = dir(out[i]!, A)
      const p = { x: out[i]!.x + u.x * reach, y: out[i]!.y + u.y * reach, layer: r.from }
      out.splice(i, 0, p)
      pins.push(xy(p))
    }
  }
  return { path: out, pins }
}

/**
 * A tap line joins its straight square to it, beside its pad, with a short stub; move that straight and the
 * pad no longer sits beside it (TAP_OFF_PATH) or its stub gets too short. So each point where stage 1 joined a
 * tap line to its lane, dropped square onto the guide, becomes a pinned vertex of the guide: the relaxer keeps
 * it, and the direction of the guide for `minSegment` either side, and straightens what lies between taps.
 */
function withTapPins(guide: Stage1Guide, stage1: RoutedBundle, rb: ResolvedBundle): Stage1Guide {
  const joins = tapJoins(stage1, rb)
  if (!joins.length) return guide
  const lines = [guide.path, ...guide.branches].map((l) => [...l])
  const taps: Pt[] = []
  for (const J of joins) {
    // The straight it joins: the nearest whose square foot lands on it.
    let best: { line: number; k: number; foot: Pt; d: number } | undefined
    lines.forEach((line, li) => {
      for (let k = 0; k < line.length - 1; k++) {
        const a = line[k]!
        const b = line[k + 1]!
        const L = dist(a, b)
        if (L < 1e-9) continue
        const u = dir(a, b)
        const t = dot(sub(J, a), u)
        if (t < -1e-6 || t > L + 1e-6) continue
        const foot = { x: a.x + u.x * t, y: a.y + u.y * t }
        const d = dist(J, foot)
        if (!best || d < best.d) best = { line: li, k, foot, d }
      }
    })
    if (!best || best.d > ((rb.connections.length - 1) * rb.pitch) / 2 + 1e-6) continue
    const line = lines[best.line]!
    const near = line.find((v) => dist(v, best!.foot) < 1e-6)
    if (near) {
      if (!taps.some((q) => dist(q, near) < 1e-9)) taps.push(near)
      continue
    }
    line.splice(best.k + 1, 0, best.foot)
    taps.push(best.foot)
  }
  return { ...guide, path: lines[0]!, branches: lines.slice(1), taps: [...guide.taps, ...taps] }
}

/** Where stage 1 joined each tap line to its lane: the end of its start stub, where its lane begins. */
function tapJoins(stage1: RoutedBundle, rb: ResolvedBundle): Pt[] {
  const out: Pt[] = []
  const bundleEnd = stage1.centerline[stage1.centerline.length - 1]!
  for (const c of rb.connections) {
    const mine = stage1.copper.filter((s) => s.connection === c.name && s.layer === rb.layer)
    const lanes = mine.filter((s) => s.role === "lane")
    if (!lanes.length) continue
    // The lane's first point, and only where a stub leads into it (a tap); the far end is pinned anyway.
    const first = lanes.reduce((m, s) => ((s.s0 ?? 0) < (m.s0 ?? 0) ? s : m)).a
    if (!mine.some((s) => s.role === "stub" && dist(s.b, first) < 1e-6)) continue
    if (dist(first, bundleEnd) < 1e-6) continue
    out.push(first)
  }
  return out
}

function relaxInput(ctx: RouteContext, cfg: BundleConfig, rb: ResolvedBundle, stage1: RoutedBundle, guide: Stage1Guide, opts: ResolvedRelaxOptions): RelaxInput {
  const { srj } = ctx
  const sameNet = netMatcher(srj)
  const own = rb.connections.map((c) => c.name)
  const mine = (n: string) => own.some((o) => sameNet(n, o))
  const holeClear = rb.rules.traceToHole
  const obstacles: RelaxObstacle[] = []
  // The layers the guide runs on (a via row changes it); each obstacle blocks only the segments on its layers.
  const pathLayers = layerChanges(guide.path, rb.layer).layers
  const used = new Set([rb.layer, ...pathLayers, ...(rb.layers ?? [])])
  // A split bundle (layers) runs the whole guide on both of its layers: what blocks either blocks every segment.
  const blocksOn = (ls: string[]) => (rb.layers && ls.some((l) => rb.layers!.includes(l)) ? [...new Set([...ls, ...rb.layers])] : ls)
  for (const o of srj.obstacles) {
    if (o.isCopperPour || o.connectedTo.some(mine)) continue
    if (!o.layers.some((l) => used.has(l)) && !o.isNonPlatedHole) continue
    obstacles.push({ shape: obstacleShape(o), clearance: o.isNonPlatedHole ? holeClear : rb.clearance, layers: blocksOn(o.layers), net: o.connectedTo })
  }
  // Earlier phases' traces and earlier bundles' copper, as thin rotated rectangles.
  const segs: { a: Pt; b: Pt; width: number; layer: string; connection: string }[] = [...ctx.routed]
  for (const t of srj.traces ?? []) {
    const w = t.route.filter((r): r is SrjWire => r.route_type === "wire")
    for (let i = 0; i < w.length - 1; i++) if (w[i]!.layer === w[i + 1]!.layer) segs.push({ a: w[i]!, b: w[i + 1]!, width: w[i]!.width, layer: w[i]!.layer, connection: t.connection_name ?? t.pcb_trace_id })
  }
  for (const s of segs) {
    if (!used.has(s.layer) || mine(s.connection)) continue
    obstacles.push({ shape: segmentShape(s.a, s.b, s.width), clearance: rb.clearance, layers: blocksOn([s.layer]), net: [s.connection] })
  }
  // Lanes per straight, counted where stage 1's lanes cross the straight's midpoint square to it.
  const lines = [guide.path, ...guide.branches]
  const lanes = stage1.copper.filter((c) => c.role === "lane")
  // Counted per layer: a split bundle's halves overlap, one on each layer.
  const laneSets = [...new Set(lanes.map((c) => c.layer))].map((l) => lanes.filter((c) => c.layer === l))
  const N = rb.connections.length
  const reach = ((N - 1) * rb.pitch) / 2 + rb.pitch / 2
  const counts = lines.map((line) =>
    line.slice(0, -1).map((a, k) => {
      const b = line[k + 1]!
      const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
      const n = perpLeft(dir(a, b))
      const p = { x: m.x + n.x * reach, y: m.y + n.y * reach }
      const q = { x: m.x - n.x * reach, y: m.y - n.y * reach }
      // Per layer: a split bundle's halves overlap, each on its own layer.
      return Math.max(0, ...laneSets.map((lanes) => new Set(lanes.filter((c) => segSegDist(c.a, c.b, p, q) < 1e-9).map((c) => c.connection)).size))
    }),
  )
  // A straight no lane crosses at its midpoint (a corner cut took it) carries what its neighbours do.
  for (const c of counts) for (let k = 0; k < c.length; k++) if (!c[k]) c[k] = Math.max(c[k - 1] ?? 0, c[k + 1] ?? 0, 1)
  // A via row's segments (either side of its layer change) carry the row's own half width (its vias, its fan-out).
  const rowHalf = new Map<number, number>()
  for (const r of stage1.report.viaRows ?? []) {
    const i = guide.path.findIndex((q) => dist(q, r.at) < 1e-6)
    if (i > 0) for (const k of [i - 1, i]) rowHalf.set(k, Math.max(rowHalf.get(k) ?? 0, r.halfWidth))
  }
  const halfWidth = (part: "path" | number, segment: number) => {
    const n = counts[part === "path" ? 0 : part + 1]?.[segment] ?? N
    // The copper's half width; each obstacle carries its own clearance, which relaxTree adds (so it isn't counted twice).
    const copper = ((n - 1) * rb.pitch) / 2 + rb.width / 2
    return part === "path" ? Math.max(copper, rowHalf.get(segment) ?? 0) : copper
  }
  const pinned: Pt[] = [guide.path[0]!, guide.path[guide.path.length - 1]!, ...guide.branches.map((b) => b[0]!), ...guide.taps]
  return {
    path: guide.path.map((p, i) => ({ x: p.x, y: p.y, layer: pathLayers[i]! })),
    branches: guide.branches.map((b) => b.map((p) => ({ ...p, layer: rb.layer }))),
    pinned,
    halfWidth,
    obstacles,
    outline: rb.rules.outline,
    boardEdge: rb.rules.boardEdge,
    guide: { path: guide.drawn.path, branches: guide.drawn.branches, stiffness: opts.guideStiffness },
    geometry: opts.geometry ?? cfg.geometry ?? "45",
    // Every straight of the guide must stay long enough for the innermost lane after two 45° turns, as stage 1's
    // corner cut is: a shorter one leaves a lane segment under the minimum (SEGMENT_TOO_SHORT on the recheck).
    minSegment: cfg.cornerLength !== undefined ? Math.max(parseLength(cfg.cornerLength, "cornerLength"), minSegmentLength(rb.width)) : defaultCornerLength(((rb.layers ? Math.ceil(rb.connections.length / 2) - 1 : rb.connections.length - 1) * rb.pitch) / 2, rb.width),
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

function recheck(ctx: RouteContext, cfg: BundleConfig, index: number, stage1: RoutedBundle, guide: Stage1Guide, path: GuidedPt[], branches: Pt[][], tune: TuneStep): RoutedBundle {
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

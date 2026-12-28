import { stage } from "./perf"
import { GuidedLanesError, orderWords } from "./errors"
import { relaxTree, type RelaxInput, type RelaxObstacle, type RelaxPt, type RelaxResult } from "./relax"
import { type Pt, type RectShape, dir, dist, dot, perpLeft, pointSegDist, segSegDist, sub } from "./geometry"
import { parseLength } from "./units"
import { defaultCornerLength, minSegmentLength, netMatcher, obstacleShape, resolveBundle, type ResolvedBundle, type RoutedBundle } from "./bundle"
import { cleanPath } from "./path"
import { QUALITY_BOUNDS, measureQuality } from "./quality"
import { planBundle, routeBundle, routePlan, type RouteContext } from "./router"
import type { BundleConfig, BundleQuality, GuidedPt, RelaxConfig, RelaxReport, SrjWire, ViaRowReport } from "./types"
import { layerChanges } from "./viarow"
import { replaySaved } from "./saved"
import { type AutoPathResult, type EndGroup, type PlanCache, endVariants, laneOrderCrossings, planDirectPath } from "./autopath"
import { type TapEnds, guessTapTree, tapEnds } from "./tap-guess"
import { channelGuess, simpleGuess } from "./channel-guess"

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
  /**
   * Design time (D-025): with `path: "auto"`, also route up to this many other plans (the other way out of the pads,
   * other exits, the dip-averse plan) and return those that pass, graded, as `candidates`. Default 0 (none).
   */
  candidates?: number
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
    // A tap tree (one end a row of pads on one part, the other pads spread over several parts): guess the tree.
    const ends = tapTreeEnds(ctx, cfg, index)
    if (ends) {
      const { routed, guess, tries } = guessAndRoute(ctx, cfg, index, relax, opts, ends)
      const report = { ...routed.report, autoPath: { path: guess.path, branches: guess.branches, layer: routed.report.layer ?? cfg.layer ?? "top", step: 0, standoff: [0, 0] as [number, number], expanded: 0, ...(tries.length ? { tries } : {}) } }
      return { ...routed, report: { ...report, ...(cfg.savedMiss ? { savedMiss: cfg.savedMiss } : {}) } }
    }
    const { routed, planned, cfg: used, tries, candidates } = planAndRoute(ctx, cfg, index, relax, opts)
    const report = { ...routed.report, autoPath: { path: planned.path, layer: planned.layer, step: planned.step, standoff: planned.standoff, expanded: planned.expanded, ...(tries.length ? { tries } : {}), ...(used.inwardExits ? { inward: true } : {}) } }
    return { ...routed, report: { ...report, ...(cfg.savedMiss ? { savedMiss: cfg.savedMiss } : {}) }, ...(candidates.length ? { candidates } : {}) }
  }
  const routed = routeAndRelax(ctx, cfg, index, relax, opts)
  const report = routed.report
  return cfg.savedMiss ? { ...routed, report: { ...report, savedMiss: cfg.savedMiss } } : routed
}

/**
 * path: "auto" on a tap tree: the ends, when the bus is one (no branches drawn, entry unset or "taps"). Undefined
 * for a bus between two rows, which the direct planner plans. `entry: "taps"` with no row end is refused here.
 */
function tapTreeEnds(ctx: RouteContext, cfg: BundleConfig, index: number): TapEnds | undefined {
  if (cfg.branches?.length || (cfg.entry !== undefined && cfg.entry !== "taps")) return undefined
  const rb = resolveBundle(ctx.srj, cfg, index)
  if (rb.kind !== "bus") return undefined
  const ends = tapEnds(ctx.srj, rb)
  if (!ends && cfg.entry === "taps")
    throw new GuidedLanesError("AUTO_NO_ROW", rb.label, 'path: "auto" plans a tap tree from a row of pads on one part (where the trunk ends) to pads on other parts, and no part holds one pad of every line')
  return ends
}

/** Guesses of one tap tree, at most: each refusal that names a pad gives that pad a run of its own in the next (a plan check each, well under a second). */
const GUESS_TRIES = process.env.GUESS === "channel" ? 40 : 12

/**
 * path: "auto" on a tap tree (D-0xx): guess the tree as a designer would sketch it (src/tap-guess.ts), then route it
 * with the guides planner as a drawn tree. When the guides planner can't tap a pad, the next guess gives that pad a
 * run of its own. A refusal carries the last guess (`guess`), so the designer starts from it instead of nothing.
 */
function guessAndRoute(ctx: RouteContext, cfg: BundleConfig, index: number, relax: ResolvedRelaxOptions | undefined, opts: PipelineOptions, ends: TapEnds) {
  const rb = resolveBundle(ctx.srj, { ...cfg, entry: "taps" }, index)
  const tree = typeof cfg.tree === "object" ? cfg.tree : {}
  const forced: number[] = []
  // Where the planner said a forced pad can leave, when it said.
  const exits = new Map<number, Pt>()
  const tries: string[] = []
  let first: GuidedLanesError | undefined
  let last: { path: GuidedPt[]; branches: GuidedPt[][] } | undefined
  const padOf = (e: GuidedLanesError) => {
    const pad = e.hint?.pad ?? e.at
    return rb.connections.findIndex((cn) => cn.name === pad || cn.pointsToConnect.some((p) => (p as { pcb_port_id?: string }).pcb_port_id === pad))
  }
  for (let k = 0; k < GUESS_TRIES; k++) {
    const channel = process.env.GUESS === "channel"
    const g = stage("autopath", () => (process.env.GUESS === "simple" ? simpleGuess(ctx.srj, rb, ends, rb.maxUncoupled, forced) : channel ? channelGuess(ctx.srj, rb, ends, rb.maxUncoupled, process.env.CT_BEND ? +process.env.CT_BEND : typeof tree.bendCost === "number" ? tree.bendCost : undefined, forced) : guessTapTree(ctx.srj, rb, ends, forced, cfg.maxUncoupled !== undefined ? rb.maxUncoupled : undefined, exits)))
    if (!g) break
    last = { path: g.path, branches: g.branches }
    // The guides planner routes the guess as drawn; a bus whose vias the planner places (vias: "auto") keeps its tree
    // setting, as the guides planner places none.
    const c: BundleConfig = { ...cfg, autoPath: false, entry: "taps", path: g.path, branches: g.branches, tree: cfg.vias === "auto" ? (cfg.tree ?? "auto") : { ...tree, planner: tree.planner ?? "guides" } }
    // First the tree alone, with the lines free to take any pin of the row: does every pad get a tap? A pad that
    // doesn't gets a run of its own in the next guess. Cheaper than stage 1, and the row's wiring can't spoil it.
    try {
      stage("autopath", () => planBundle(ctx.srj, { ...c, tree: { ...(typeof c.tree === "object" ? c.tree : {}), pins: "free" } } as BundleConfig, index, ctx.routed))
    } catch (e) {
      if (!(e instanceof GuidedLanesError)) throw e
      first ??= e
      if (process.env.CT_TRACE) console.error("TRY", k, forced.join(","), e.message.slice(0, 600))
      tries.push(e.message.replace(/ \[guided-lanes:[^\]]*\]$/, "").slice(0, 200))
      const i = padOf(e)
      if (e.code !== "TREE_NO_ROUTE" || i < 0) break
      if (!forced.includes(i)) forced.push(i)
      // Forced already and still refused: once more, its run reaching the clear exit the planner names.
      else if (e.hint?.exit && !exits.has(i)) exits.set(i, e.hint.exit)
      else break
      continue
    }
    // The tree taps every pad: route it as wired.
    try {
      return { routed: routeAndRelax(ctx, c, index, relax, opts), guess: last, tries }
    } catch (e) {
      if (!(e instanceof GuidedLanesError)) throw e
      // A pad the wired tree can't tap gets a run of its own, as above.
      const i = padOf(e)
      if (e.code === "TREE_NO_ROUTE" && i >= 0 && !forced.includes(i) && k + 1 < GUESS_TRIES) {
        tries.push(e.message.replace(/ \[guided-lanes:[^\]]*\]$/, "").slice(0, 200))
        forced.push(i)
        continue
      }
      // With its pins free the tree plans; as wired it doesn't. Rewiring the row is one way (a stand-in row's
      // order is the designer's to change), editing the guess the other.
      e.guess = last
      if (tree.pins !== "free") e.guessRewire = true
      throw e
    }
  }
  const err = first ?? new GuidedLanesError("AUTO_NO_ROW", rb.label, "the tree guess found no way across the board to some of the pads")
  if (last) err.guess = last
  throw err
}

/** One planned and routed guide of a `path: "auto"` bundle, graded. */
interface Routed {
  routed: RoutedBundle
  planned: AutoPathResult
  cfg: BundleConfig
  quality: BundleQuality
}
type Candidate = NonNullable<RoutedBundle["candidates"]>[number]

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
  if ((cfg.entry ?? "direct") !== "direct" || cfg.tree || cfg.branches?.length)
    throw new GuidedLanesError("CONFIG_INVALID", rb.label, 'path: "auto" plans direct-entry bundles only (no taps, fanout, tree or branches); draw a path for this one')
  const t0 = performance.now()
  const variants = endVariants(ctx.srj, rb)
  // Ends wired in different orders (D-033): lanes must cross, which only lane swaps do on the way. Where they can't
  // (swaps off, guard lanes, one layer), no plan routes: say so now, as the designer's question, not after the search.
  const order = laneOrderCrossings(ctx.srj, rb, variants)
  const swappable = cfg.swaps !== "off" && rb.kind === "bus" && !rb.guards && rb.rules.layerCount >= 2
  if (order && order.crossings > 0 && !swappable) {
    const why = cfg.swaps === "off" ? "lane swaps are off" : rb.rules.layerCount < 2 ? "a one-layer board has no layer to cross under on" : "lane swaps don't take guard lanes yet"
    const e = new GuidedLanesError("LANE_ORDER_MISMATCH", rb.label, `the two ends are wired in different orders: ${orderWords(order)}, and ${why}`)
    e.laneOrder = order
    throw e
  }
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
  // Plan with these bans (and mode, dip cost) and route it; undefined when the plan or its route is refused.
  let lastPlan: AutoPathResult | undefined
  const routeOther = (o: { banned: Set<string>; mode?: boolean; dipCost?: number; avoid?: GuidedPt[][] }): Routed | undefined => {
    try {
      lastPlan = undefined
      const p = stage("autopath", () => planDirectPath(ctx.srj, rb, { copper: ctx.routed, variants, banned: o.banned, cache, quality: opts.quality, mode: o.mode, ...(o.dipCost !== undefined ? { dipCost: o.dipCost } : {}), ...(o.avoid ? { avoid: o.avoid } : {}) }))
      lastPlan = p
      const c: BundleConfig = { ...cfg, autoPath: false, path: p.path, ...(p.layer !== rb.layer ? { layer: p.layer } : {}), ...(p.inward ? { inwardExits: true } : {}) }
      const r = routeAndRelax(ctx, c, index, relax, opts)
      if (p.inward && !endsOnPadLayers(ctx, r)) return undefined
      return { routed: r, planned: p, cfg: c, quality: measureQuality(ctx.srj, { report: r.report, traces: r.traces, guide: p.path }, opts.quality) }
    } catch (e) {
      if (!(e instanceof GuidedLanesError)) throw e
      return undefined
    }
  }
  // Design time (opts.candidates): the runners-up. Plans already routed and passed over come first; then the best
  // plan leaving the other way (inward/outward) when the pads allow both, and plans that keep away from every guide
  // found so far (AutoPathOptions.avoid), one per runner-up asked for. Those that route, each a different guide,
  // best grade first.
  const candidatesOf = (win: Routed, others: Routed[], bans: Set<string>): Candidate[] => {
    const n = opts.candidates ?? 0
    if (n <= 0) return []
    const sig = (x: Routed) => JSON.stringify(x.planned.path)
    const pool = [...others]
    const other = !win.planned.inward
    if (([0, 1] as const).every((k) => variants[k].some((v) => v.inward === other && !bans.has(`${k}:${v.id}`)))) {
      const r = routeOther({ banned: bans, mode: other })
      if (r) pool.push(r)
    }
    // A plan that stage 1 refuses is avoided too, so the next one differs; at most one refusal per runner-up asked for.
    const avoid = [win, ...pool].map((x) => x.planned.path)
    for (let k = 0, found = 0; k < 2 * n && found < n; k++) {
      const r = routeOther({ banned: bans, avoid })
      if (r) found++, pool.push(r)
      if (!lastPlan) break
      avoid.push(lastPlan.path)
    }
    const seen = new Set([sig(win)])
    return pool
      .filter((x) => !seen.has(sig(x)) && (seen.add(sig(x)), true))
      .sort((a, b) => b.quality.score - a.quality.score)
      .slice(0, n)
      .map((x) => ({ used: x.cfg, quality: x.quality }))
  }
  while ((canLeave(false) || canLeave(true)) && (tries.length === 0 || performance.now() - t0 < TRY_BUDGET_MS)) {
    let planned: AutoPathResult
    try {
      const m = mode !== undefined && canLeave(mode) ? mode : !canLeave(false) ? true : !canLeave(true) ? false : undefined
      planned = stage("autopath", () => planDirectPath(ctx.srj, rb, { copper: ctx.routed, variants, banned, cache, quality: opts.quality, mode: m }))
    } catch (e) {
      if (!(e instanceof GuidedLanesError)) throw e
      // No corridor for the whole bus at all: a guide through the small things in its way, for the lanes to fork
      // round (src/around.ts, D-042). Only before any plan was routed: stage 1's refusals aren't about room.
      if (!first && e.code === "BUNDLE_DOES_NOT_FIT" && cfg.around !== false && !cfg.layers && rb.kind === "bus" && !rb.single) {
        const spine = forkSpine(ctx, rb, variants, opts)
        if (spine) e.spine = spine
      }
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
      let win: Routed = { routed, planned, cfg: used, quality: q }
      const others: Routed[] = []
      if (q.dip > QUALITY_BOUNDS.dip.good) {
        const alt = routeOther({ banned, dipCost: ALT_DIP_COST })
        if (alt && alt.quality.score > q.score) [win, others[0]] = [alt, win]
        else if (alt) others.push(alt)
      }
      return { ...win, tries, candidates: candidatesOf(win, others, banned) }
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
  // Whatever stopped it, lanes that must cross are part of the story: the refusal carries the order (D-033).
  if (first instanceof GuidedLanesError && order && order.crossings > 0) first.laneOrder ??= order
  throw first
}

/** A bus in a refused bus's way (D-031), and where its copper sits in that way (D-041). */
export interface Blocker {
  bus: string
  /**
   * The stretch of this bus's copper that the refused bus, routed without it, would have run into: the layer it is
   * on and its two ends. Moving that stretch to another layer (via rows at both ends) would leave room. Known when
   * the refused bus routed once every blocker's copper was left out.
   */
  stretch?: { layer: string; from: Pt; to: Pt }
}

/**
 * A fork's spine (D-042): the planner's guide when it may run through small islands in the bus's way, at the default
 * lattice step only (the fine retry already ran for the plain plan). Undefined when it finds none, or runs through
 * no island (a corridor the plain plan missed is not a fork).
 */
function forkSpine(ctx: RouteContext, rb: ResolvedBundle, variants: ReturnType<typeof endVariants>, opts: PipelineOptions): GuidedLanesError["spine"] {
  try {
    const N = rb.connections.length
    const step = Math.min(0.5, Math.max(0.2, defaultCornerLength(((N - 1) * rb.pitch) / 2, rb.width) / 3))
    const p = stage("autopath", () => planDirectPath(ctx.srj, rb, { copper: ctx.routed, variants, quality: opts.quality, fork: true, step, maxExpand: 12_000_000 }))
    return p.forks?.length ? { path: p.path, layer: p.layer, inward: p.inward, forks: p.forks } : undefined
  } catch (e) {
    if (!(e instanceof GuidedLanesError)) throw e
    return undefined
  }
}

/**
 * Every bus in a failed bus's way (brief D-031, D-041), worked out once the phase is done (not on every try
 * negotiation makes): `routed` is the copper of every bus the phase kept, saved replays included. `retry` routes the
 * bus again against other copper (the phase's own routing, without relax): with it, the blockers found are left
 * out and the bus is routed again, and whoever is in its way next is added, until it routes or no other bus is named.
 */
export function blameFor(srj: RouteContext["srj"], routed: RouteContext["routed"], cfg: BundleConfig, index: number, err: GuidedLanesError, quality?: PipelineOptions["quality"], retry?: Retry): Blocker[] {
  let rb: ResolvedBundle
  try {
    rb = resolveBundle(srj, cfg, index)
  } catch {
    return []
  }
  const ctx = { srj, routed }
  const variants = cfg.autoPath ? endVariants(srj, rb) : undefined
  const plans = variants
    ? (copper: RouteContext["routed"]) => {
        try {
          planDirectPath(srj, rb, { copper, variants, quality })
          return true
        } catch (e) {
          if (!(e instanceof GuidedLanesError)) throw e
          return false
        }
      }
    : undefined
  const { names, routed: through } = everyBlocker(ctx, rb, err, plans, retry)
  return names.map((bus) => {
    const stretch = through && stretchOf(routed.filter((c) => busOfLabel(c.bundle) === bus), through.copper, rb.clearance)
    return stretch ? { bus, stretch } : { bus }
  })
}

/** Route a bus (every part of a bus in parts) again against other copper: its copper, or the refusal it gets. */
export type Retry = (copper: RouteContext["routed"]) => { copper: RouteContext["routed"] } | GuidedLanesError

/** Most times a refused bus is routed again, each time without one more set of blockers (D-041). */
const MAX_BLAME_ROUNDS = 4

/**
 * Every bus in a refused bus's way (D-041): the first blockers (blockersOf), then, with `retry`, the bus routed again
 * without them, adding whoever it runs into next, until it routes (`routed`: that route) or nobody new is named.
 * Stage 1 names only the first copper it runs into, so one blocker at a time sent the fix loop round once per blocker
 * (srj13 example-20: U_AUX8_U3 named J13_U3, then J2_U2).
 */
export function everyBlocker(ctx: Pick<RouteContext, "srj" | "routed">, rb: ResolvedBundle, err: GuidedLanesError, plans?: (copper: RouteContext["routed"]) => boolean, retry?: Retry): { names: string[]; routed?: { copper: RouteContext["routed"] } } {
  const names = blockersOf(ctx, rb, err, plans)
  if (!retry || !names.length) return { names }
  const without = (bs: string[]) => ctx.routed.filter((c) => !bs.includes(busOfLabel(c.bundle)))
  for (let k = 0; k < MAX_BLAME_ROUNDS; k++) {
    const r = retry(without(names))
    if (!(r instanceof GuidedLanesError)) return { names, routed: r }
    const more = blockersOf({ ...ctx, routed: without(names) }, rb, r, plans).filter((b) => !names.includes(b))
    if (!more.length) break
    names.push(...more)
  }
  return { names }
}

/**
 * The stretch of a blocker's copper that a route (made without it) comes too close to, on the route's layers: the
 * layer with the most such copper, and the two farthest-apart ends of it along that copper's run. Undefined when
 * none comes close (the blocker was only in the way of a plan, not of this route).
 */
export function stretchOf(blocker: RouteContext["routed"], route: RouteContext["routed"], clearance: number): Blocker["stretch"] {
  const hits = blocker.filter((c) => c.role !== "via" && route.some((r) => r.layer === c.layer && segSegDist(c.a, c.b, r.a, r.b) < (c.width + r.width) / 2 + clearance - 1e-6))
  if (!hits.length) return undefined
  const count = new Map<string, number>()
  for (const h of hits) count.set(h.layer, (count.get(h.layer) ?? 0) + 1)
  const layer = [...count.entries()].sort((a, b) => b[1] - a[1])[0]![0]
  const mine = hits.filter((h) => h.layer === layer)
  const longest = mine.reduce((a, b) => (dist(b.a, b.b) > dist(a.a, a.b) ? b : a))
  const d = dist(longest.a, longest.b) > 1e-9 ? dir(longest.a, longest.b) : { x: 1, y: 0 }
  const pts = mine.flatMap((h) => [h.a, h.b])
  const along = (p: Pt) => p.x * d.x + p.y * d.y
  const round = (p: Pt) => ({ x: Math.round(p.x * 1000) / 1000, y: Math.round(p.y * 1000) / 1000 })
  const from = pts.reduce((a, b) => (along(b) < along(a) ? b : a))
  const to = pts.reduce((a, b) => (along(b) > along(a) ? b : a))
  return { layer, from: round(from), to: round(to) }
}

/** Most other buses the planner is tried without, one at a time, to find which one is in the way. */
const MAX_BLAME = 3
/** The bus a bundle label names: a part `BUS/2` is its bus's. */
export const busOfLabel = (label: string) => label.replace(/\/\d+$/, "")

/** The buses whose copper a stage 1 refusal names (`passes … from a trace of C (BUS); needs …`). */
export function namedBlockers(err: GuidedLanesError): string[] {
  return [...new Set([err, ...(err.also ?? [])].flatMap((e) => [...e.message.matchAll(/ of \S+ \(([^)]+)\); needs/g)].map((m) => busOfLabel(m[1]!))))]
}

/**
 * Which other buses' copper (routed earlier in the phase, or replayed from saved routes) is in a refused bus's way
 * (brief D-031). Stage 1 names the bus whose copper it ran into; a planner refusal (no room to leave an end, no
 * corridor) is planned again without each nearby bus's copper, nearest first: a bus whose copper alone was in the
 * way is named; if none alone, the nearby buses together, when the planner finds room without all of them.
 * `plans(copper)`: whether the planner finds a guide against that copper.
 */
export function blockersOf(ctx: Pick<RouteContext, "srj" | "routed">, rb: ResolvedBundle, err: GuidedLanesError, plans?: (copper: RouteContext["routed"]) => boolean): string[] {
  const own = busOfLabel(rb.label)
  const others = [...new Set(ctx.routed.map((c) => busOfLabel(c.bundle)))].filter((b) => b !== own)
  if (!others.length) return []
  const named = namedBlockers(err).filter((b) => b !== own && others.includes(b))
  if (named.length) return named
  if (!plans || err.code !== "BUNDLE_DOES_NOT_FIT" || !/path: "auto"/.test(err.message)) return []
  // Nearest first: by how close each bus's copper comes to either end's pads.
  const ends = rb.connections.flatMap((c) => [c.pointsToConnect[0]!, c.pointsToConnect.at(-1)!])
  const near = (b: string) => Math.min(...ctx.routed.filter((c) => busOfLabel(c.bundle) === b).flatMap((c) => ends.map((p) => pointSegDist(p, c.a, c.b))))
  const tried = others.map((b) => ({ b, d: near(b) })).sort((x, y) => x.d - y.d).slice(0, MAX_BLAME).map((x) => x.b)
  const without = (bs: string[]) => ctx.routed.filter((c) => !bs.includes(busOfLabel(c.bundle)))
  const alone = tried.filter((b) => plans(without([b])))
  if (alone.length) return alone
  return tried.length > 1 && plans(without(tried)) ? tried : []
}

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

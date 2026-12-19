import { stage } from "./perf"
import type { Stackup } from "./stackup"
import { BaseSolver } from "@tscircuit/solver-utils"
import type { GraphicsObject } from "graphics-debug"
import { GuidedLanesError } from "./errors"
import { checkFit, fitError, type FitResult } from "./fit"
import { AUTO_SPLIT_ON, aroundApplies, aroundPlans, aroundReport, SPLIT_ON, type AroundPlan } from "./around"
import { guideOf as rawGuideOf, partsGuideOf as rawPartsGuideOf, partsOf } from "./guide"
import { labelLines, namesOf } from "./line-names"
import { canonical, guideHash, hash, replaySaved, routesOf, savedKey, savedMatch, type SavedBus } from "./saved"
import { errorIssue, IssueList, WARNING_CODES, routedIssues, type BlockedBy, type LaneIssue } from "./issues"
import { routedLengths } from "./measure"
import { measureQuality } from "./quality"
import { withFanoutExits } from "./fanout"
import { designCandidates } from "./capture"
import { beforeHints, negotiate, savedFirst } from "./negotiate"
import { blameFor, relaxOptions, routeBundleRelaxed, type PipelineOptions } from "./pipeline"
import { crosstalkCheck, referencePlaneCheck } from "./guard"
import { applyLaneWidths, bundleLabel, resolveBundle, type CopperSeg, type RoutedBundle } from "./bundle"
import type { BundleConfig, BundleInput, BundleQuality, BundleReport, BusOptions, CrosstalkConfig, QualityOptions, CrosstalkReport, GuidedLanesConfig, GuidedLanesReport, MatchGroupReport, NegotiationReport, RelaxConfig, SimpleRouteJsonInput, SrjTrace } from "./types"

/** Everything the solver takes: the routing data, the bundles, and the phase's options. */
export interface GuidedLanesSolverParams {
  srj: SimpleRouteJsonInput
  bundles: BundleConfig[]
  unguided?: "error" | "pass"
  checkFit?: boolean
  relax?: RelaxConfig
  pipeline?: PipelineOptions
  stackup?: Stackup
  negotiate?: boolean
  maxParallel?: CrosstalkConfig
  /** All or nothing: the first bundle that can't be routed fails the phase (as before partial results). Default false. */
  strict?: boolean
  /** Part and port names by pcb_port_id (`J5.pin3`), from the circuit: how returned guides name lines (src/line-names.ts). */
  ports?: Map<string, string>
  /** Saved routes by bus name (src/saved.ts). */
  saved?: Record<string, SavedBus>
  /** How guide quality is graded (D-021). */
  quality?: QualityOptions
  /** Design time (D-025): runners-up per `path: "auto"` bus, in `report.bundles[i].candidates`. Default 0. */
  candidates?: number
}

/** The phase options of a guidedLanes() config, as the solver takes them. */
export const phaseOptions = (config: GuidedLanesConfig, stackup?: Stackup, selectors?: Map<string, string>): Omit<GuidedLanesSolverParams, "srj" | "bundles"> => ({
  unguided: config.unguided,
  checkFit: config.checkFit,
  relax: config.relax,
  pipeline: selectors ? { ...config.pipeline, selectors } : config.pipeline,
  stackup,
  negotiate: config.negotiate,
  maxParallel: config.maxParallel,
  strict: config.strict,
  saved: config.saved,
  quality: config.quality,
  candidates: config.candidates ?? designCandidates(),
})

const COLORS = ["#e6194b", "#3cb44b", "#4363d8", "#f58231", "#911eb4", "#46f0f0", "#f032e6", "#9a6324"]

/**
 * Routes the phase's bundles. With `negotiate` on (the default) the first step routes them all together
 * (src/negotiate.ts): in a fixed order, shoving or ripping up where two meet. Off, it routes one bundle per
 * step in config order, like tscircuit's own solvers. Never returns a partial route.
 */
/** Sort order of two grades, best first: the letter, then the score (as the lanes file ranks a bus's parts). */
const better = (a: BundleQuality, b: BundleQuality) => a.grade.localeCompare(b.grade) || b.score - a.score

export class GuidedLanesSolver extends BaseSolver {
  /** The routing data as routed: tscircuit's, with its fanout regions read (see withFanoutExits). */
  readonly srj: SimpleRouteJsonInput
  private readonly input: SimpleRouteJsonInput
  readonly bundles: BundleConfig[]
  routed: RoutedBundle[] = []
  routingError: GuidedLanesError | Error | null = null
  /** The pre-route fit check of each bundle, by index (empty with `checkFit: false`). */
  fits: FitResult[] = []
  readonly checkFit: boolean
  /** With `unguided: "pass"`: the phase's connections that belong to no bundle, left for tscircuit's default autorouter. */
  unguided: string[] = []
  readonly unguidedMode: "error" | "pass"
  /** The phase's `relax` (each bundle's own wins), and the relaxer and tuner the pipeline runs (src/pipeline.ts). */
  readonly relax?: RelaxConfig
  readonly pipeline: PipelineOptions
  /** The phase's stackup, when known (the planners' via cost counts the barrel). */
  readonly stackup?: Stackup
  /** The phase's crosstalk budget between bundles, and its result once every bundle is routed. */
  readonly maxParallel?: CrosstalkConfig
  crosstalk?: CrosstalkReport
  /** Negotiate between bundles (default true); false routes them in config order, one per step. */
  readonly negotiate: boolean
  /** With `negotiate` on: per bundle (by index), what negotiation did. */
  negotiation: NegotiationReport[] = []
  private next = 0
  private readonly params: GuidedLanesSolverParams
  /**
   * Each configured bundle and how it is routed (src/around.ts): as drawn (`at` -1), or by its plans[at].
   * `plans` is undefined until needed. `active` is what is routed, `activeGroup[i]` the bundle it comes from.
   */
  private groups: { cfg: BundleConfig; index: number; plans?: AroundPlan[]; at: number; given?: boolean }[] = []
  active: BundleConfig[] = []
  private activeGroup: number[] = []
  /** How many times a plan's failing part was moved to the front (see nextPlan). */
  private moved = new Map<AroundPlan, number>()
  private aroundOf: (BundleReport["around"] | undefined)[] = []
  /** Why a bus's part couldn't be tuned to match its siblings (matchParts), by group. */
  private partsWhy = new Map<number, string>()
  /** All or nothing (`strict`): the first failure fails the phase. */
  readonly strict: boolean
  /**
   * What couldn't be routed: a configured bundle (`group`, by index) and its error, or an error about the phase as
   * a whole (no group: connections that belong to no bundle). Without `strict`, the rest of the phase is routed.
   */
  failures: { group?: number; bus: string; error: Error }[] = []

  constructor(params: GuidedLanesSolverParams) {
    super()
    this.params = params
    this.input = params.srj
    this.srj = withFanoutExits(params.srj)
    namesOf(this.srj, params.ports)
    this.bundles = params.bundles
    this.checkFit = params.checkFit ?? true
    this.unguidedMode = params.unguided ?? "error"
    this.relax = params.relax
    this.pipeline = { ...params.pipeline, ...(params.quality ? { quality: params.quality } : {}), ...(params.candidates ? { candidates: params.candidates } : {}) }
    this.stackup = params.stackup
    this.maxParallel = params.maxParallel
    this.negotiate = params.negotiate ?? true
    this.strict = params.strict ?? false
    this.MAX_ITERATIONS = params.bundles.length + 2
  }

  /**
   * A bundle's guide as handed back (src/guide.ts), its lines named by pin rather than by trace id (src/line-names.ts),
   * so it still means the same lines after traces are added to or taken off the board.
   */
  guideOf(cfg: BundleConfig, used?: BundleConfig): BundleInput {
    return labelLines(rawGuideOf(cfg, used), namesOf(this.srj))
  }

  private partsGuideOf(cfg: BundleConfig, parts: Parameters<typeof rawPartsGuideOf>[1]): BundleInput {
    return labelLines(rawPartsGuideOf(cfg, parts), namesOf(this.srj))
  }

  override getConstructorParams() {
    return [this.params] as any
  }

  override _setup() {
    if (!this.bundles.length && this.unguidedMode !== "pass")
      return this.abort(new GuidedLanesError("UNKNOWN_BUNDLE", "(config)", "the config lists no bundles"))
    try {
      // Each bundle on its own: one that can't be set up (an unknown bus, a bad option, a guide it doesn't fit with no
      // way round) fails alone, and the rest of the phase is routed (all or nothing with `strict`).
      const guided = new Set<string>()
      this.bundles.forEach((b, i) => {
        this.groups[i] = { cfg: b, index: i, at: -1 }
        this.guard(i, () => {
          for (const c of resolveBundle(this.srj, b, i).connections) guided.add(c.name)
          relaxOptions(b.relax, this.relax, bundleLabel(b, i))
          if (b.parts) this.setupParts(b, i)
          this.setupSaved(b, i)
        })
      })
      // Every connection in the phase must belong to a bundle (or, with unguided: "pass", is left for the default
      // autorouter). A bundle that failed above still claims its own connections, so they aren't reported twice.
      const left = this.srj.connections.filter((c) => !guided.has(c.name) && !this.failedConnections().has(c.name))
      if (this.unguidedMode === "pass") this.unguided = left.map((c) => c.name)
      else if (left.length) {
        const err = new GuidedLanesError(
          "UNGUIDED_CONNECTION",
          bundleLabel(this.bundles[0]!, 0),
          `${left.length} connection(s) in this phase belong to no bundle: ${left.map((c) => c.name).join(", ")}`,
        )
        if (this.strict) throw err
        this.failures.push({ bus: "(phase)", error: err })
      }
      // Before any bundle is routed: every bundle must fit its drawn guide, or have a way round (src/around.ts).
      if (this.checkFit)
        this.bundles.forEach((b, i) => {
          if (this.groups[i]!.plans || this.groups[i]!.cfg.replay || this.isFailed(i)) return
          this.guard(i, () => {
            const fit = stage("fit", () => checkFit(this.srj, b, i))
            this.fits[i] = fit
            if (!fit.misfits.length) return
            const err = fitError(this.srj, b, i, fit)
            const plans = stage("around", () => aroundPlans(this.srj, b, i, "fit", `didn't fit its guide: ${err.message.replace(/^BUNDLE_DOES_NOT_FIT in bundle "[^"]*" at [^:]*: /, "")}`))
            if (!plans.length) throw err
            this.groups[i] = { cfg: this.groups[i]!.cfg, index: i, plans, at: 0 }
          })
        })
      this.buildActive()
    } catch (err) {
      this.abort(err instanceof Error ? err : new Error(String(err)))
    }
  }

  /**
   * A bus with saved routes (src/saved.ts): replayed as one bundle when its key matches; else routed from its guide,
   * with a note saying what changed.
   */
  private setupSaved(b: BundleConfig, i: number) {
    // A lanes file's failed buses have no routes: nothing to replay.
    const saved = this.params.saved?.[bundleLabel(b, i)]
    if (!saved?.routes) return
    let miss = savedMatch(saved, this.srj, this.guideOf(b), b, i)
    // The board around it may have changed: saved copper that no longer fits is routed again from its guide (with
    // the fit check and its ways round). Checked here against the board; against the phase's other buses as routed.
    if (!miss)
      try {
        replaySaved({ srj: this.srj, routed: [] }, b, i, saved, this.pipeline.selectors)
      } catch (err) {
        if (!(err instanceof GuidedLanesError)) throw err
        miss = { code: "SAVED_CLASH", why: err.message.replace(/ \[guided-lanes:[^\]]*\]$/, "") }
      }
    this.groups[i] = miss ? { ...this.groups[i]!, cfg: { ...this.groups[i]!.cfg, savedMiss: miss } } : { cfg: { ...b, replay: saved }, index: i, at: -1 }
  }

  /** A bus given in parts (as report.guides gives a fork or split back): each part routes as its own bundle. */
  private setupParts(b: BundleConfig, i: number) {
    const label = bundleLabel(b, i)
    if (b.autoPath || b.tree || b.layers) throw new GuidedLanesError("CONFIG_INVALID", label, 'parts don\'t combine with path: "auto", a tree or layers')
    const all = resolveBundle(this.srj, { ...b, parts: undefined }, i).connections.map((c) => c.name)
    const given = b.parts!.flatMap((p) => p.lines ?? [])
    const unknown = given.filter((n) => !all.includes(n))
    const missing = all.filter((n) => !given.includes(n))
    const twice = given.filter((n, k) => given.indexOf(n) !== k)
    if (unknown.length || missing.length || twice.length || b.parts!.some((p) => !p.lines?.length || !Array.isArray(p.path) || p.path.length < 2))
      throw new GuidedLanesError(
        "CONFIG_INVALID",
        label,
        `parts must split the bus's connections, each part with its lines and a path of 2 or more points${unknown.length ? `; not in the bus: ${unknown.join(", ")}` : ""}${missing.length ? `; in no part: ${missing.join(", ")}` : ""}${twice.length ? `; in two parts: ${twice.join(", ")}` : ""}`,
      )
    this.groups[i] = { cfg: b, index: i, plans: [{ kind: "fork", parts: partsOf(b), cost: 0, why: "given in parts" }], at: 0, given: true }
  }

  /** Run a step for configured bundle `i`; a GuidedLanesError fails that bundle alone (rethrown with `strict`). */
  private guard(i: number, fn: () => void) {
    try {
      fn()
    } catch (err) {
      if (this.strict || !(err instanceof GuidedLanesError)) throw err
      this.failGroup(i, err)
    }
  }

  private isFailed(gi: number) {
    return this.failures.some((f) => f.group === gi)
  }

  /** The connections of bundles that failed (resolved where they can be), so they aren't also reported as unguided. */
  private failedConnections(): Set<string> {
    const out = new Set<string>()
    for (const f of this.failures) {
      if (f.group === undefined) continue
      const g = this.groups[f.group]!
      try {
        for (const c of resolveBundle(this.srj, { ...g.cfg, parts: undefined }, g.index).connections) out.add(c.name)
      } catch {
        // An unknown bus has no connections to claim.
      }
    }
    return out
  }

  private failGroup(gi: number, error: Error) {
    if (this.isFailed(gi)) return
    const g = this.groups[gi]!
    this.failures.push({ group: gi, bus: bundleLabel(g.cfg, g.index), error })
  }

  /** The configured bundle an error names (by its own label, or a part's), if any. */
  private groupOfError(err: unknown): number | undefined {
    if (!(err instanceof GuidedLanesError)) return undefined
    const k = this.active.findIndex((b, j) => bundleLabel(b, this.groups[this.activeGroup[j]!]!.index) === err.bundle)
    if (k >= 0) return this.activeGroup[k]
    const gi = this.groups.findIndex((g) => bundleLabel(g.cfg, g.index) === err.bundle)
    return gi >= 0 ? gi : undefined
  }

  /**
   * A bundle failed for good (no way round left): without `strict`, take it out of the phase and go on with the
   * rest. False when the phase must fail instead (strict, or an error that names no bundle).
   */
  private dropFailed(err: Error, first?: Error): boolean {
    if (this.strict) return false
    const gi = this.groupOfError(err)
    if (gi === undefined) return false
    this.failGroup(gi, first && this.groupOfError(first) === gi ? first : err)
    this.buildActive()
    return true
  }

  /** The bundles to route, from each group's current plan, with their fit results and report notes. */
  private buildActive() {
    const fits: FitResult[] = []
    this.active = []
    this.activeGroup = []
    this.aroundOf = []
    for (const [gi, g] of this.groups.entries()) {
      if (this.isFailed(gi)) continue
      const plan = g.at >= 0 ? g.plans![g.at]! : undefined
      const parts = plan ? plan.parts : [g.cfg]
      const notes = plan && !g.given ? aroundReport(plan, g.cfg, g.index) : []
      parts.forEach((p, k) => {
        this.active.push(p)
        this.activeGroup.push(gi)
        this.aroundOf.push(notes[k])
        fits.push(plan ? (this.checkFit ? checkFit(this.srj, p, g.index) : { bundle: bundleLabel(p, g.index), misfits: [] }) : (this.fits[g.index] ?? { bundle: bundleLabel(p, g.index), misfits: [] }))
      })
    }
    if (this.checkFit) this.fits = fits
    this.MAX_ITERATIONS = this.active.length + 2
  }

  /**
   * After a failed route: the next plan for the bundle the error names (its splits, when it had none yet).
   * False when there is none.
   */
  private nextPlan(err: unknown): boolean {
    if (!(err instanceof GuidedLanesError)) return false
    const i = this.active.findIndex((b, k) => bundleLabel(b, this.groups[this.activeGroup[k]!]!.index) === err.bundle)
    if (i < 0) return false
    const g = this.groups[this.activeGroup[i]!]!
    if (!(g.cfg.autoPath ? AUTO_SPLIT_ON : SPLIT_ON).has(err.code)) return false
    if (!g.plans) {
      g.plans = stage("around", () => aroundPlans(this.srj, g.cfg, g.index, "route", err.spine ? err.message.replace(/^BUNDLE_DOES_NOT_FIT in bundle "[^"]*" at [^:]*: /, "").replace(/; draw a path.*$/s, "") : `couldn't be routed as drawn (${err.code})`, err.spine))
      g.at = -1
    }
    // A sub-bus that can't route beside its siblings' copper goes first, once per part, before the next plan.
    const plan = g.at >= 0 ? g.plans[g.at] : undefined
    if (plan && plan.parts.length > 1) {
      const k = plan.parts.findIndex((p) => bundleLabel(p, g.index) === err.bundle)
      const moved = this.moved.get(plan) ?? 0
      if (k > 0 && moved < plan.parts.length) {
        const parts = [plan.parts[k]!, ...plan.parts.filter((_, j) => j !== k)]
        const next = { ...plan, parts }
        this.moved.set(next, moved + 1)
        g.plans[g.at] = next
        this.buildActive()
        return true
      }
    }
    if (g.at + 1 >= g.plans.length) return false
    g.at++
    this.buildActive()
    return true
  }

  override _step() {
    if (this.negotiate && this.next === 0 && this.active.length) return this.negotiateAll()
    if (this.next >= this.active.length) {
      try {
        stage("options", () => this.preferBestSplits())
        this.matchParts()
        stage("checks", () => {
          this.checkLengthMatch()
          this.checkSignalIntegrity()
        })
      } catch (err) {
        return this.abort(err instanceof Error ? err : new Error(String(err)))
      }
      // Nothing routed and something failed: the phase fails, with the first failure's error.
      if (this.failures.length && (this.strict || !this.routed.length)) return this.abort(this.failures[0]!.error)
      return this.finish()
    }
    const cfg = this.active[this.next]!
    try {
      const copper: CopperSeg[] = this.routed.flatMap((r) => r.copper)
      this.routed.push(this.routeOne(cfg, this.groups[this.activeGroup[this.next]!]!.index, copper))
      this.next++
      this.progress = this.next / (this.active.length + 1)
    } catch (err) {
      const e = err instanceof Error ? err : new Error(String(err))
      if (!this.dropFailed(e)) return this.abort(e)
      // Route the rest again from the start, without the failed bundle.
      this.routed = []
      this.next = 0
    }
  }

  /**
   * Refusals already met, by bundle, config and the copper it was routed against. Negotiation, around's plans and
   * the config-order fallback often ask for the same route again (a part of a split bus beside the same buses);
   * routing is deterministic, so the same question gets the same refusal, and for a `path: "auto"` bundle each
   * one is a whole plan-and-route ladder (seconds to a minute).
   */
  private refusals = new Map<string, Error>()

  /** One bundle through the pipeline (stage 1, relax, tune, recheck: see src/pipeline.ts) against `copper`. */
  private routeOne(cfg: BundleConfig, index: number, copper: CopperSeg[]) {
    const key = `${index}|${hash(canonical(cfg))}|${copperKey(copper)}`
    const known = this.refusals.get(key)
    if (known) throw known
    try {
      return this.routeOneNew(cfg, index, copper)
    } catch (err) {
      if (err instanceof GuidedLanesError) this.refusals.set(key, err)
      throw err
    }
  }

  private routeOneNew(cfg: BundleConfig, index: number, copper: CopperSeg[]) {
    const relax = relaxOptions(cfg.relax, this.relax, bundleLabel(cfg, index))
    const routed = routeBundleRelaxed({ srj: this.srj, routed: copper, stackup: this.stackup, viaRow: this.pipeline.viaRow, delayPerMm: this.pipeline.delayPerMm }, cfg, index, relax, this.pipeline)
    // With an impedance target: each wire narrowed to its layer's width (planned at the widest).
    return applyLaneWidths(routed, resolveBundle(this.srj, cfg, index))
  }

  /**
   * Every bundle at once, negotiating where they meet. When negotiation can't route them all, the phase routes
   * in config order as it did before negotiation, so it never routes fewer lines; that order's error is the one
   * reported.
   */
  private negotiateAll() {
    stage("negotiation", () => this.negotiateAllTimed())
  }

  private negotiateAllTimed() {
    // On failure, the bundle the error names moves to its next plan (src/around.ts), and the phase is routed again;
    // the first error is the one reported when no plan routes.
    // Without `strict`, a bundle with no way left is taken out, and the rest is routed again.
    const firsts = new Map<number | undefined, Error>()
    for (;;) {
      if (!this.active.length) {
        this.routed = []
        this.negotiation = []
        break
      }
      const err = this.routeActive()
      if (!err) break
      const gi = this.groupOfError(err)
      if (!firsts.has(gi)) firsts.set(gi, err)
      if (this.nextPlan(err)) continue
      if (!this.dropFailed(err, firsts.get(gi))) return this.abort(firsts.get(gi) ?? err)
    }
    this.next = this.active.length
    this.progress = this.next / (this.active.length + 1)
  }

  /** Route the active bundles together; returns the error when they can't be. */
  private routeActive(): Error | undefined {
    const indexOf = (i: number) => this.groups[this.activeGroup[i]!]!.index
    try {
      const res = negotiate({ srj: this.srj, bundles: this.active, route: (cfg, i, copper) => this.routeOne(cfg, indexOf(i), copper) })
      this.routed = res.routed
      this.negotiation = res.stats
    } catch (negErr) {
      // A lone bundle has no one to negotiate with: routing it again in config order repeats the same route
      // (and, for path: "auto", its whole retry ladder) to the same refusal. Replayed buses (saved routes) are
      // fixed and route first either way, so one bundle beside them is alone too.
      if (this.active.filter((b) => b.replay === undefined).length <= 1) return negErr instanceof Error ? negErr : new Error(String(negErr))
      const byIndex: RoutedBundle[] = []
      try {
        const done: RoutedBundle[] = []
        for (const i of savedFirst(this.active, beforeHints(this.active, this.active.map((_, k) => k)))) {
          byIndex[i] = this.routeOne(this.active[i]!, indexOf(i), done.flatMap((r) => r.copper))
          done.push(byIndex[i]!)
        }
      } catch (err) {
        return err instanceof Error ? err : new Error(String(err))
      }
      this.routed = byIndex
      const why = negErr instanceof Error ? negErr.message : String(negErr)
      this.negotiation = this.active.map(() => ({ shoves: 0, ripUps: 0, tapShoves: 0, notes: [], fallback: `negotiation didn't route every bundle (${why}); routed in config order instead` }))
    }
    return undefined
  }

  /**
   * A bus routed in parts (around's fork or split, or `parts` as given) is one match group (brief D-011): each part
   * was tuned against its own lanes only, so when the whole bus breaks its maxLengthSkew, the parts are routed
   * again one at a time, longest first, each against the rest of the phase's copper and tuned with the parts
   * already settled counting as fixed lengths (as lengthMatchTo connections do). checkLengthMatch then checks the
   * bus as a whole.
   */
  private matchParts() {
    for (const [gi, g] of this.groups.entries()) {
      const idx = this.routed.flatMap((_, i) => (this.activeGroup[i] === gi ? [i] : []))
      if (idx.length < 2) continue
      const skew = this.routed[idx[0]!]!.report.lengthRules?.maxLengthSkew
      if (skew === undefined || g.cfg.tune === false) continue
      const lanesOf = (i: number) => this.routed[i]!.report.lanes.map((l) => l.connection)
      const lengths = routedLengths(this.srj, this.routed.map((r) => r.report), true)
      const longest = (i: number) => Math.max(...lanesOf(i).map((n) => lengths.get(n) ?? 0))
      const all = idx.flatMap(lanesOf).map((n) => lengths.get(n) ?? 0)
      if (Math.max(...all) - Math.min(...all) <= skew + 1e-8) continue
      const order = [...idx].sort((a, b) => longest(b) - longest(a))
      const settled = lanesOf(order[0]!)
      for (const i of order.slice(1)) {
        const cfg = { ...this.active[i]!, matchWith: [...settled] }
        const copper = this.routed.flatMap((r, j) => (j === i ? [] : r.copper))
        try {
          this.routed[i] = stage("match parts", () => this.routeOne(cfg, g.index, copper))
        } catch (e) {
          // Kept as routed: checkLengthMatch reports the bus's skew, and why this part couldn't be tuned.
          const m = /: (.*)\. Fix:/s.exec((e as Error).message)
          if (m) this.partsWhy.set(gi, `${bundleLabel(this.active[i]!, g.index)}: ${m[1]}`)
        }
        settled.push(...lanesOf(i))
      }
    }
  }

  /**
   * A bus's maxLengthSkew over the whole bus, as tscircuit's DRC checks it: across its parts when it was routed in
   * parts, and with the connections its `lengthMatchTo` names. Checked once every bundle is routed, against this
   * phase's lanes and earlier phases' traces; a connection routed after this phase can't be measured yet, and is
   * noted in the report.
   */
  private checkLengthMatch() {
    // As tscircuit's DRC measures: each via counts DRC_VIA_LENGTH.
    const lengths = routedLengths(this.srj, this.routed.map((r) => r.report), true)
    for (const [gi, g] of this.groups.entries()) {
      const mine = this.routed.filter((_, i) => this.activeGroup[i] === gi)
      if (!mine.length || mine[0]!.report.kind !== "bus") continue
      const label = bundleLabel(g.cfg, g.index)
      const bus = (this.srj.buses ?? []).find((b) => b.busId === label || b.name === label)
      const skew = mine[0]!.report.lengthRules?.maxLengthSkew
      const to = bus?.lengthMatchToConnectionNames ?? []
      if (skew === undefined || (mine.length < 2 && !to.length)) continue
      const own = mine.flatMap((r) => r.report.lanes.map((l) => l.connection))
      const names = [...own, ...to.filter((n) => !own.includes(n))]
      const missing = names.filter((n) => !lengths.has(n))
      if (missing.length) {
        mine[0]!.report.warnings.push(`lengthMatchTo not checked: ${missing.join(", ")} isn't routed yet`)
        continue
      }
      const ls = names.map((n) => lengths.get(n)!)
      const spread = Math.max(...ls) - Math.min(...ls)
      if (spread <= skew + 1e-8) continue
      const what = [mine.length > 1 ? `across its ${mine.length} parts` : "", to.length ? `with its lengthMatchTo connections (${to.join(", ")})` : ""].filter(Boolean).join(" and ")
      this.postFail(new GuidedLanesError("SKEW_EXCEEDED", label, `skew ${what} is ${spread.toFixed(3)} mm, over its ${skew} mm maxLengthSkew${this.partsWhy.has(gi) ? ` (${this.partsWhy.get(gi)})` : ""}`))
    }
  }

  /**
   * Phase 4 P's checks once every bundle is routed (src/guard.ts): reference-plane gaps under each bundle's lanes
   * (a warning), and the crosstalk budget between bundles (a warning, or CROSSTALK_EXCEEDED with `strict`).
   */
  private checkSignalIntegrity() {
    for (const r of this.routed) {
      const plane = referencePlaneCheck(this.srj, r.report, r.copper)
      if (!plane) continue
      r.report.referencePlane = plane
      for (const g of plane.gaps)
        r.report.warnings.push(`lane ${g.connection} crosses a gap in its reference plane (${g.plane}) for ${g.length.toFixed(2)} mm from (${g.from.x.toFixed(2)}, ${g.from.y.toFixed(2)})`)
    }
    if (!this.maxParallel) return
    const ct = crosstalkCheck(this.routed, this.maxParallel)
    this.crosstalk = ct
    if (ct.pass) return
    const worst = ct.over[0]!
    const detail = `lanes ${worst.a} (${worst.bundles[0]}) and ${worst.b} (${worst.bundles[1]}) run ${worst.length.toFixed(2)} mm side by side within ${ct.spacing} mm (closest ${worst.minGap.toFixed(3)} mm), over the ${ct.length} mm maxParallel${ct.over.length > 1 ? `; ${ct.over.length - 1} more pair(s) over it` : ""}`
    if (ct.strict) return this.postFail(new GuidedLanesError("CROSSTALK_EXCEEDED", worst.bundles[0], detail, `(${worst.at.x.toFixed(2)}, ${worst.at.y.toFixed(2)})`))
    for (const r of this.routed) if (ct.over.some((o) => o.bundles.includes(r.report.bundle))) r.report.warnings.push(`crosstalk: ${detail}`)
  }

  /**
   * A check after routing failed on one bundle: with `strict`, the phase fails; else that bundle (all its parts) is
   * taken out of the phase and the rest is kept as routed.
   */
  private postFail(err: GuidedLanesError) {
    if (this.strict) throw err
    const gi = this.groupOfError(err)
    if (gi === undefined) throw err
    this.failGroup(gi, err)
    const keep = this.routed.map((_, i) => this.activeGroup[i] !== gi)
    const pick = <T>(xs: T[]) => xs.filter((_, i) => keep[i])
    this.routed = pick(this.routed)
    this.negotiation = pick(this.negotiation)
    this.aroundOf = pick(this.aroundOf)
    if (this.checkFit) this.fits = pick(this.fits)
    this.active = pick(this.active)
    this.activeGroup = pick(this.activeGroup)
    this.next = this.active.length
  }

  /**
   * Every issue in the phase (src/issues.ts), in config order: each failed bundle's error, then each routed
   * bundle's warnings and notes; an error about the phase as a whole comes first.
   */
  issues(guides = this.guides()): LaneIssue[] {
    const list = new IssueList()
    for (const f of this.failures) if (f.group === undefined) list.add(errorIssue(f.error, f.bus))
    for (const [gi, g] of this.groups.entries()) {
      const bus = bundleLabel(g.cfg, g.index)
      const failed = this.failures.find((f) => f.group === gi)
      if (failed) {
        list.add(errorIssue(failed.error, bus, this.guideOf(g.cfg), { lines: this.linesOf(g.cfg, g.index), blockedBy: this.blockersOf(gi, failed.error) }))
        if (g.cfg.savedMiss) list.add({ severity: "info", code: g.cfg.savedMiss.code, bus, what: `${WARNING_CODES[g.cfg.savedMiss.code]}: ${g.cfg.savedMiss.why}`, fixes: [] })
        continue
      }
      const mine = this.routed.filter((_, i) => this.activeGroup[i] === gi)
      // Saved routes that didn't match: the note is the bus's, once (a bus in parts doesn't carry it on its parts).
      if (g.cfg.savedMiss && !mine.some((r) => r.report.savedMiss)) for (const issue of routedIssues({ ...mine[0]!.report, savedMiss: g.cfg.savedMiss, warnings: [], around: undefined, snapped: undefined, relax: undefined }, bus, guides[gi])) list.add(issue)
      this.routed.forEach((r, i) => {
        if (this.activeGroup[i] !== gi) return
        for (const issue of routedIssues({ ...r.report, ...(this.aroundOf[i] ? { around: this.aroundOf[i] } : {}) }, bus, guides[gi])) list.add(issue)
      })
    }
    return list.issues
  }

  private finish() {
    this.progress = 1
    this.solved = true
  }

  private abort(err: Error) {
    this.routingError = err
    this.error = err.message
    this.failed = true
  }

  override getOutput(): SrjTrace[] {
    return this.routed.flatMap((r) => r.traces)
  }

  /** The bus (or pair) a routed bundle belongs to: a part's whole bus. */
  private busOf(i: number): string {
    const g = this.groups[this.activeGroup[i]!]!
    return bundleLabel(g.cfg, g.index)
  }

  /** For each routed bundle (report order), the index of the solver bundle it routes. */
  activeOrigin(): number[] {
    return this.activeGroup.map((g) => this.groups[g]!.index)
  }

  /** Each configured bundle's guide (src/guide.ts), in config order; undefined until the phase is routed. */
  guides(): BundleInput[] {
    return this.groups.map((g, gi) => {
      if (this.isFailed(gi)) return this.guideOf(g.cfg)
      const plan = g.at >= 0 ? g.plans![g.at]! : undefined
      const mine = this.routed.map((r, i) => ({ r, i })).filter(({ i }) => this.activeGroup[i] === gi)
      if (!plan) return this.guideOf(g.cfg, mine[0]?.r.used)
      return this.partsGuideOf(
        g.cfg,
        mine.map(({ r, i }) => ({ lines: this.active[i]!.lines ?? r.report.lanes.map((l) => l.connection), used: r.used, cfg: this.active[i]! })),
      )
    })
  }

  /** Each routed bus's saved routes and key (src/saved.ts), by bus name. */
  saved(guides: BundleInput[]): Record<string, SavedBus> {
    const out: Record<string, SavedBus> = {}
    for (const [gi, g] of this.groups.entries()) {
      if (this.isFailed(gi)) continue
      const mine = this.routed.filter((_, i) => this.activeGroup[i] === gi)
      if (!mine.length) continue
      const bus = bundleLabel(g.cfg, g.index)
      if (g.cfg.replay && mine.every((r) => r.report.replayed)) {
        out[bus] = g.cfg.replay
        continue
      }
      const key = savedKey(this.srj, guides[gi]!, g.cfg, g.index)
      const written = guideHash(this.guideOf(g.cfg))
      out[bus] = { key, ...(written !== key.split(".")[0] ? { written } : {}), routes: routesOf(this.srj, mine.flatMap((r) => r.traces), this.pipeline.selectors) }
    }
    return out
  }

  private blame = new Map<number, BlockedBy[]>()

  /**
   * The other buses in a failed bus's way (brief D-031), and whether each was replayed from saved routes: worked
   * out once, against the copper the phase kept.
   */
  private blockersOf(gi: number, err: Error): BlockedBy[] {
    if (!(err instanceof GuidedLanesError)) return []
    let out = this.blame.get(gi)
    if (out) return out
    const g = this.groups[gi]!
    const copper = this.routed.flatMap((r) => r.copper)
    // Routed again without the blockers found so far (D-041): stage 1 and the planner as the phase runs them, no relax.
    // A bus in parts (its own, or a split the phase tried last) routes part by part, each against the parts before it.
    const parts = g.at >= 0 ? g.plans![g.at]!.parts : [g.cfg]
    const retry = (c: CopperSeg[]) => {
      const mine: CopperSeg[] = []
      try {
        for (const p of parts) mine.push(...routeBundleRelaxed({ srj: this.srj, routed: [...c, ...mine], stackup: this.stackup, viaRow: this.pipeline.viaRow, delayPerMm: this.pipeline.delayPerMm }, p, g.index, undefined, this.pipeline).copper)
        return { copper: mine }
      } catch (e) {
        if (e instanceof GuidedLanesError) return e
        throw e
      }
    }
    // Blame is extra: when the bus can't even be planned again (a planned bus whose ends the planner can't read),
    // it names no blocker, and the bus's own error still becomes its issue.
    let found: ReturnType<typeof blameFor> = []
    try {
      found = stage("blame", () => blameFor(this.srj, copper, g.cfg, g.index, err, this.params.quality, retry))
    } catch {
      found = []
    }
    out = found.map(({ bus, stretch }) => {
      const other = this.groups.find((h) => bundleLabel(h.cfg, h.index) === bus)
      return { bus, saved: other?.cfg.replay !== undefined, ...(stretch ? { stretch } : {}) }
    })
    this.blame.set(gi, out)
    return out
  }

  /** Design time (D-035): the other ways to route each refused bus, tried; undefined when there are none. */
  options(): Record<string, BusOptions> | undefined {
    const out: Record<string, BusOptions> = {}
    for (const f of this.failures) {
      if (f.group === undefined || !(f.error instanceof GuidedLanesError)) continue
      const o = this.optionsOf(f.group)
      if (o && (o.candidates.length || o.tried.length)) out[f.bus] = o
    }
    // A bus routed in parts (sub-buses) gets no runners-up of its own: its other ways are its options too, less
    // the one it was routed on.
    const guides = this.pipeline.candidates ? this.guides() : []
    if (this.pipeline.candidates)
      for (const [gi, g] of this.groups.entries()) {
        if (this.isFailed(gi) || g.at < 0 || !this.routed.some((_, i) => this.activeGroup[i] === gi)) continue
        const o = this.optionsOf(gi)
        if (!o) continue
        // The same split as the one picked (the same lines in each part) is the pick, however it was routed here.
        const split = (b: BundleInput | undefined) => JSON.stringify((b?.parts ?? []).map((p) => [...(p.lines ?? [])].sort()).sort())
        const picked = split(guides[gi])
        const candidates = [...o.candidates.filter((c) => !c.guide.parts?.length || split(c.guide) !== picked), ...this.partRunnersUp(gi)].sort((a, b) => better(a.quality, b.quality))
        if (candidates.length || o.tried.length) out[bundleLabel(g.cfg, g.index)] = { ...o, candidates }
      }
    return Object.keys(out).length ? out : undefined
  }

  /**
   * Design time (D-035): a bus routed in parts, with one part on one of its own runners-up (D-025) and the others as
   * routed. Each is routed again beside the rest of the phase and the bus's other parts, and graded by its worst part.
   */
  private partRunnersUp(gi: number): BusOptions["candidates"] {
    const g = this.groups[gi]!
    const mine = this.routed.map((r, i) => ({ r, i })).filter(({ i }) => this.activeGroup[i] === gi)
    if (mine.length < 2) return []
    const others = this.routed.filter((_, i) => this.activeGroup[i] !== gi).flatMap((r) => r.copper)
    const pipeline = { ...this.pipeline, candidates: 0 }
    const out: BusOptions["candidates"] = []
    mine.forEach(({ r }, k) => {
      for (const [c, cand] of (r.candidates ?? []).entries()) {
        const cfg = { ...this.active[mine[k]!.i]!, ...cand.used }
        try {
          const rest = mine.filter((_, j) => j !== k).map(({ r: x }) => x)
          const relax = relaxOptions(cfg.relax, this.relax, bundleLabel(cfg, g.index))
          const routed = stage("options", () =>
            applyLaneWidths(routeBundleRelaxed({ srj: this.srj, routed: [...others, ...rest.flatMap((x) => x.copper)], stackup: this.stackup, viaRow: this.pipeline.viaRow, delayPerMm: this.pipeline.delayPerMm }, cfg, g.index, relax, pipeline), resolveBundle(this.srj, cfg, g.index)),
          )
          const all = mine.map(({ r: x, i }, j) => (j === k ? { r: routed, cfg } : { r: x, cfg: this.active[i]! }))
          const qs = all.map(({ r: x }) => this.qualityOf(x, x.report)).filter((q): q is BundleQuality => !!q)
          if (!qs.length) continue
          const quality = qs.reduce((a, q) => (better(q, a) > 0 ? q : a))
          const guide = this.partsGuideOf(g.cfg, all.map(({ r: x, cfg: pc }) => ({ lines: pc.lines ?? x.report.lanes.map((l) => l.connection), used: x.used, cfg: pc })))
          out.push({ what: `sub-bus ${k + 1} of ${mine.length} on its runner-up ${c + 1}, the rest as routed`, guide, quality })
        } catch (e) {
          if (!(e instanceof GuidedLanesError)) throw e
        }
      }
    })
    return out
  }

  private optionMemo = new Map<number, BusOptions>()
  /** Design time: each split of a bus that routed while its options were tried, with its routes (preferBestSplits). */
  private splitRoutes = new Map<number, { plan: AroundPlan; done: RoutedBundle[]; quality: BundleQuality; what: string; guide: BundleInput }[]>()

  /**
   * Design time (brief D-039): a bus the phase split into sub-buses takes the best-graded of its splits, not the
   * first that routed. Every split was routed for the bus's options anyway, against the rest of the phase, so the
   * pick's routes are swapped for the best one's, and the first split stays among the options (it was routed there too).
   */
  private preferBestSplits() {
    if (!this.pipeline.candidates) return
    for (const [gi, g] of this.groups.entries()) {
      if (this.isFailed(gi) || g.at < 0 || g.given) continue
      const plan = g.plans![g.at]!
      if (plan.kind !== "split") continue
      const idx = this.routed.map((_, i) => i).filter((i) => this.activeGroup[i] === gi)
      if (!idx.length) continue
      const qs = idx.map((i) => this.qualityOf(this.routed[i]!, this.routed[i]!.report)).filter((q): q is BundleQuality => !!q)
      if (!qs.length) continue
      const picked = qs.reduce((a, q) => (better(q, a) > 0 ? q : a))
      const before = this.guides()[gi]!
      const o = this.optionsOf(gi)
      if (!o) continue
      const split = (b: BundleInput | undefined) => JSON.stringify((b?.parts ?? []).map((p) => [...(p.lines ?? [])].sort()).sort())
      const best = (this.splitRoutes.get(gi) ?? []).filter((x) => split(x.guide) !== split(before)).sort((a, b) => better(a.quality, b.quality))[0]
      if (!best || better(best.quality, picked) >= 0) continue
      // Swap the group's routes for the best split's.
      const keep = this.routed.map((_, i) => this.activeGroup[i] !== gi)
      const pick = <T>(xs: T[]) => xs.filter((_, i) => keep[i])
      this.routed = [...pick(this.routed), ...best.done]
      this.active = [...pick(this.active), ...best.plan.parts]
      this.activeGroup = [...pick(this.activeGroup), ...best.plan.parts.map(() => gi)]
      this.aroundOf = [...pick(this.aroundOf), ...aroundReport(best.plan, g.cfg, g.index)]
      const note = `design time: the best-graded split (${best.quality.grade} ${Math.round(best.quality.score)}) instead of the first that routed (${picked.grade} ${Math.round(picked.score)})`
      this.negotiation = [...pick(this.negotiation), ...best.plan.parts.map(() => ({ shoves: 0, ripUps: 0, tapShoves: 0, notes: [note] }))]
      if (this.checkFit) this.fits = [...pick(this.fits), ...best.plan.parts.map((p) => ({ bundle: bundleLabel(p, g.index), misfits: [] }))]
      g.plans!.push(best.plan)
      g.at = g.plans!.length - 1
      // The options: the new pick out (the first split is already among them).
      o.candidates = o.candidates.filter((c) => c.guide !== best.guide)
    }
  }

  /**
   * Design time (brief D-035): the other ways to route a refused bus, each routed against the copper the phase kept
   * (the bus's own fixes, tried rather than only offered): half the lanes on each of two layers (a planned bus), the
   * whole bus on the other layer (a drawn guide), the planner's guide (a drawn guide), sub-buses of neighbouring
   * lines (around: "split"). Those that route are graded (the worst part's grade for a bus in parts), best first;
   * the rest keep the refusal they got. Worked out once per bus, after the phase is done.
   */
  private optionsOf(gi: number): BusOptions | undefined {
    if (!(this.pipeline.candidates ?? 0)) return undefined
    const known = this.optionMemo.get(gi)
    if (known) return known
    const g = this.groups[gi]!
    const out: BusOptions = { candidates: [], tried: [] }
    this.optionMemo.set(gi, out)
    let rb: ReturnType<typeof resolveBundle>
    try {
      rb = resolveBundle(this.srj, g.cfg, g.index)
    } catch {
      return out
    }
    if (rb.kind !== "bus" || rb.single || g.cfg.replay !== undefined) return out
    const base: BundleConfig = { ...g.cfg }
    delete base.savedMiss
    // The bus whole, for the ways that aren't sub-buses (a bus routed in parts asked for them with around: "split").
    const whole: BundleConfig = { ...base }
    if (whole.around === "split") delete whole.around
    const other = rb.layer === "bottom" ? "top" : "bottom"
    const n = rb.connections.length
    const tries: { what: string; cfg: BundleConfig }[] = []
    const plain = !base.tree && !base.branches?.length && (base.entry ?? "direct") === "direct"
    if (plain && !base.layers && n >= 4) tries.push({ what: `two layers: half the lanes on ${rb.layer}, half on ${other} (layers)`, cfg: { ...whole, layers: [rb.layer, other] } })
    if (plain && !base.autoPath && Array.isArray(base.path)) {
      tries.push({ what: 'a planned guide (path: "auto")', cfg: { ...whole, path: undefined, autoPath: true } })
      if (!base.layers) tries.push({ what: `the whole bus on ${other} (layer)`, cfg: { ...whole, layer: other } })
    }
    // Sub-buses: unless the phase already tried them and refused the bus anyway.
    const triedSplit = base.around === "split" && this.isFailed(gi)
    if (!triedSplit && aroundApplies(this.srj, { ...base, around: "split" }, g.index)) tries.push({ what: 'sub-buses of neighbouring lines (around: "split")', cfg: { ...base, around: "split" } })
    // The rest of the phase: a bus routed in parts doesn't meet its own copper.
    const copper = this.routed.filter((_, i) => this.activeGroup[i] !== gi).flatMap((r) => r.copper)
    const pipeline = { ...this.pipeline, candidates: 0 }
    const one = (cfg: BundleConfig, more: CopperSeg[]) => {
      const relax = relaxOptions(cfg.relax, this.relax, bundleLabel(cfg, g.index))
      const r = routeBundleRelaxed({ srj: this.srj, routed: [...copper, ...more], stackup: this.stackup, viaRow: this.pipeline.viaRow, delayPerMm: this.pipeline.delayPerMm }, cfg, g.index, relax, pipeline)
      return applyLaneWidths(r, resolveBundle(this.srj, cfg, g.index))
    }
    const refusal = (e: GuidedLanesError) => `${e.code}: ${e.message.replace(/^\S+ in bundle "[^"]*"( at [^:]*)?: /, "").replace(/\. Fix: .*$/s, "")}`
    const worst = (qs: (BundleQuality | undefined)[]) => qs.reduce<BundleQuality | undefined>((a, q) => (!q ? a : !a || better(q, a) > 0 ? q : a), undefined)
    for (const t of tries) {
      // A way the bus can't even be set up for (its pads aren't on that layer, say) isn't an option worth listing.
      try {
        resolveBundle(this.srj, t.cfg, g.index)
      } catch {
        continue
      }
      const guide = this.guideOf(t.cfg)
      try {
        stage("options", () => {
          if (t.cfg.around === "split") {
            // Sub-buses: every plan (pad groups, 2 or 3 even parts), each a candidate when its parts all route. The
            // parts go in turn, each beside the copper of the parts before it; a part that can't route beside them
            // goes first, once per part, as the phase does (nextPlan).
            const plans = aroundPlans(this.srj, t.cfg, g.index, "route", "tried at design time").filter((p) => p.kind === "split")
            let last: unknown
            for (const plan of plans) {
              const what = `${t.what}: ${plan.parts.length} parts${plan.why.includes("pad groups") ? " by pad group" : ""}`
              const before = out.candidates.length
              let order = [...plan.parts]
              for (let moves = 0; moves <= plan.parts.length; moves++) {
                const done: RoutedBundle[] = []
                let failedAt = -1
                for (const [k, p] of order.entries()) {
                  try {
                    done.push(one(p, done.flatMap((d) => d.copper)))
                  } catch (e) {
                    if (!(e instanceof GuidedLanesError)) throw e
                    last = e
                    failedAt = k
                    break
                  }
                }
                if (failedAt < 0) {
                  const quality = worst(done.map((d) => this.qualityOf(d, d.report)))
                  if (!quality) break
                  const parts = done.map((d, k) => ({ lines: order[k]!.lines ?? d.report.lanes.map((l) => l.connection), used: d.used, cfg: order[k]! }))
                  const guideOfSplit = this.partsGuideOf(t.cfg, parts)
                  out.candidates.push({ what, guide: guideOfSplit, quality })
                  this.splitRoutes.set(gi, [...(this.splitRoutes.get(gi) ?? []), { plan: { ...plan, parts: order }, done, quality, what, guide: guideOfSplit }])
                  break
                }
                if (failedAt === 0) break
                order = [order[failedAt]!, ...order.filter((_, k) => k !== failedAt)]
              }
              if (out.candidates.length === before && last instanceof GuidedLanesError) out.tried.push({ what, guide, refused: refusal(last) })
            }
            if (!plans.length) throw new GuidedLanesError("BUNDLE_DOES_NOT_FIT", bundleLabel(t.cfg, g.index), "no way to split the bus into sub-buses of two lines or more")
            return
          }
          const r = one(t.cfg, [])
          const quality = this.qualityOf(r, r.report)
          if (!quality) throw new Error("nothing to grade")
          out.candidates.push({ what: t.what, guide: this.guideOf(t.cfg, r.used), quality })
        })
      } catch (e) {
        if (!(e instanceof GuidedLanesError)) throw e
        // Pads that aren't on that layer: not a way to route this bus at all.
        if (e.code === "LAYER_MISMATCH" && t.cfg.layer !== g.cfg.layer) continue
        out.tried.push({ what: t.what, guide, refused: refusal(e) })
      }
    }
    out.candidates.sort((a, b) => better(a.quality, b.quality))
    return out
  }

  /** How many lines a configured bus has, when it resolves. */
  private linesOf(cfg: BundleConfig, index: number): number | undefined {
    try {
      return resolveBundle(this.srj, cfg, index).connections.length
    } catch {
      return undefined
    }
  }

  /** Guide quality of one routed bundle (src/quality.ts); absent when there is no guide line to grade. */
  private qualityOf(r: RoutedBundle, report: BundleReport): BundleQuality | undefined {
    const used = r.used?.path
    const guide = Array.isArray(used) && used.length >= 2 ? used : r.report.autoPath?.path ?? r.centerline
    if (!guide || guide.length < 2 || !report.lanes.length) return undefined
    const branches = Array.isArray(used) ? (r.used?.branches as { x: number; y: number }[][] | undefined) : undefined
    const tree = !!(branches?.length || (r.used?.tapPoints && Object.keys(r.used.tapPoints).length))
    const names = namesOf(this.srj)
    return measureQuality(this.srj, { report, traces: r.traces, guide, ...(branches?.length ? { branches } : {}), tree, label: (c) => names.label(c) }, this.params.quality)
  }

  getReport(): GuidedLanesReport {
    const guides = this.routed.length === this.active.length && this.groups.length === this.bundles.length ? this.guides() : undefined
    const report: GuidedLanesReport = {
      bundles: this.routed.map((r, i) => {
        const neg = this.negotiation[i]
        const around = this.aroundOf[i]
        const guide = guides?.[this.activeGroup[i]!]
        const base = { ...r.report, ...(guide ? { guide } : {}), ...(neg ? { negotiation: neg } : {}), ...(around ? { around } : {}) }
        const f = this.fits[i]
        const fit = f ? (f.skipped !== undefined ? { skipped: f.skipped } : { ...(f.slack !== undefined ? { slack: f.slack, at: f.at } : {}) }) : undefined
        const withFit = fit ? { ...base, fit } : base
        const quality = this.qualityOf(r, withFit)
        const graded = quality ? { ...withFit, quality } : withFit
        // Runners-up (design time): each as a whole guide for the bus, as `guide` is. Not for a bus routed in parts.
        const g = this.groups[this.activeGroup[i]!]!
        if (!r.candidates?.length || g.at >= 0) return graded
        return { ...graded, candidates: r.candidates.map((c) => ({ guide: this.guideOf(g.cfg, c.used), quality: c.quality })) }
      }),
    }
    if (guides) {
      report.guides = guides
      report.issues = this.issues(guides)
      const failed = this.failures.flatMap((f) => (f.group !== undefined ? [f.bus] : []))
      if (failed.length) report.failed = failed
      const options = this.options()
      if (options) report.options = options
      report.saved = this.saved(guides)
    }
    if (this.unguidedMode === "pass") report.unguided = { connections: [...this.unguided], routed: [] }
    if (this.crosstalk) report.crosstalk = this.crosstalk
    const groups = matchGroups(this.srj, report.bundles, (_, i) => this.busOf(i))
    if (groups.length) report.matchGroups = groups
    return report
  }

  override visualize(): GraphicsObject {
    const groups = matchGroups(this.srj, this.routed.map((r) => r.report), (_, i) => this.busOf(i))
    const lines: NonNullable<GraphicsObject["lines"]> = []
    this.routed.forEach((r, bi) => {
      lines.push({ points: r.centerline, strokeColor: "#999", strokeDash: "2 2", label: `${r.report.bundle} centerline` })
      r.traces.forEach((t, ti) =>
        lines.push({
          points: t.route.map((p: any) => ({ x: p.x, y: p.y })),
          strokeColor: COLORS[(bi * 3 + ti) % COLORS.length],
          strokeWidth: r.report.width,
          label: t.connection_name,
        }),
      )
    })
    return {
      lines,
      rects: this.srj.obstacles.map((o) => ({
        center: o.center,
        width: o.width,
        height: o.height,
        fill: "rgba(255,0,0,0.15)",
      })),
      // Each match group's verdict, beside its bundle's first lane.
      texts: groups.map((g) => {
        const r = this.routed.find((x) => x.report.bundle === g.bundle)!
        return { x: r.centerline[0]!.x, y: r.centerline[0]!.y, text: matchGroupLine(g), color: g.pass ? "#2a2" : "#d22", fontSize: 0.8 }
      }),
      title: "guided-lanes",
    }
  }
}

/**
 * Every bundle with a length rule as a match group: its lanes and its lengthMatchTo connections, their lengths
 * (pad to pad, as tscircuit's DRC measures: planar, plus DRC_VIA_LENGTH per via), the rule and whether the group
 * meets it.
 */
export function matchGroups(srj: SimpleRouteJsonInput, bundles: BundleReport[], busOf?: (b: BundleReport, i: number) => string): MatchGroupReport[] {
  const lengths = routedLengths(srj, bundles, true)
  // A bus routed in parts is one group (brief D-011): its parts' lanes together, under the bus's name.
  const byBus = new Map<string, BundleReport[]>()
  bundles.forEach((b, i) => {
    if (!b.lengthRules) return
    const name = busOf?.(b, i) ?? b.around?.of ?? b.bundle
    byBus.set(name, [...(byBus.get(name) ?? []), b])
  })
  const out: MatchGroupReport[] = []
  for (const [name, bs] of byBus) {
    const b = bs[0]!
    const r = b.lengthRules!
    const own = bs.flatMap((x) => x.lanes.map((l) => l.connection))
    const names = [...own, ...(r.lengthMatchTo ?? []).filter((n) => !own.includes(n))]
    const members = names.filter((n) => lengths.has(n)).map((n) => ({ connection: n, length: lengths.get(n)! }))
    const unmeasured = names.filter((n) => !lengths.has(n))
    const ls = members.map((m) => m.length)
    const spread = ls.length ? Math.max(...ls) - Math.min(...ls) : 0
    const pass =
      (r.maxLengthSkew === undefined || spread <= r.maxLengthSkew + 1e-8) &&
      ls.every((l) => (r.minLength === undefined || l >= r.minLength - 1e-8) && (r.maxLength === undefined || l <= r.maxLength + 1e-8))
    out.push({
      bundle: name,
      kind: b.kind,
      ...(bs.length > 1 ? { parts: bs.map((x) => x.bundle) } : {}),
      members,
      ...(unmeasured.length ? { unmeasured } : {}),
      ...(r.minLength !== undefined || r.maxLength !== undefined ? { target: { ...(r.minLength !== undefined ? { min: r.minLength } : {}), ...(r.maxLength !== undefined ? { max: r.maxLength } : {}) } } : {}),
      ...(r.maxLengthSkew !== undefined ? { tolerance: r.maxLengthSkew } : {}),
      spread,
      pass,
    })
  }
  return out
}

/** One line per match group, for debug output: "DATA: pass, spread 0.050 / 0.1 mm (16 members)". */
export function matchGroupLine(g: MatchGroupReport): string {
  const rule = [
    g.tolerance !== undefined ? `spread ${g.spread.toFixed(3)} / ${+g.tolerance.toFixed(4)} mm` : `spread ${g.spread.toFixed(3)} mm`,
    g.target ? `lengths in [${g.target.min !== undefined ? +g.target.min.toFixed(3) : "–"}, ${g.target.max !== undefined ? +g.target.max.toFixed(3) : "–"}] mm` : "",
  ].filter(Boolean)
  return `${g.bundle}: ${g.pass ? "pass" : "FAIL"}, ${rule.join(", ")} (${g.members.length} members${g.unmeasured?.length ? `, ${g.unmeasured.length} not routed yet` : ""})`
}

/** A fingerprint of copper (every segment's ends, width, layer and net, in order): equal copper, equal key. */
function copperKey(copper: CopperSeg[]): string {
  const parts: string[] = []
  for (const c of copper) parts.push(`${c.a.x.toFixed(6)},${c.a.y.toFixed(6)},${c.b.x.toFixed(6)},${c.b.y.toFixed(6)},${c.width},${c.layer},${c.connection},${c.role}`)
  return `${copper.length}:${hash(parts.join(";"))}`
}

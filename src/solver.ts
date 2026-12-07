import type { Stackup } from "./stackup"
import { BaseSolver } from "@tscircuit/solver-utils"
import type { GraphicsObject } from "graphics-debug"
import { GuidedLanesError } from "./errors"
import { checkFit, fitError, type FitResult } from "./fit"
import { withFanoutExits } from "./fanout"
import { negotiate } from "./negotiate"
import { relaxOptions, routeBundleRelaxed, type PipelineOptions } from "./pipeline"
import { crosstalkCheck, referencePlaneCheck } from "./guard"
import { applyLaneWidths, bundleLabel, DRC_VIA_LENGTH, resolveBundle, type CopperSeg, type RoutedBundle } from "./router"
import type { BundleConfig, BundleReport, CrosstalkConfig, CrosstalkReport, GuidedLanesReport, MatchGroupReport, NegotiationReport, RelaxConfig, SimpleRouteJsonInput, SrjTrace } from "./types"

const COLORS = ["#e6194b", "#3cb44b", "#4363d8", "#f58231", "#911eb4", "#46f0f0", "#f032e6", "#9a6324"]

/**
 * Routes the phase's bundles. With `negotiate` on (the default) the first step routes them all together
 * (src/negotiate.ts): in a fixed order, shoving or ripping up where two meet. Off, it routes one bundle per
 * step in config order, like tscircuit's own solvers. Never returns a partial route.
 */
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

  constructor(params: { srj: SimpleRouteJsonInput; bundles: BundleConfig[]; unguided?: "error" | "pass"; checkFit?: boolean; relax?: RelaxConfig; pipeline?: PipelineOptions; stackup?: Stackup; negotiate?: boolean; maxParallel?: CrosstalkConfig }) {
    super()
    this.input = params.srj
    this.srj = withFanoutExits(params.srj)
    this.bundles = params.bundles
    this.checkFit = params.checkFit ?? true
    this.unguidedMode = params.unguided ?? "error"
    this.relax = params.relax
    this.pipeline = params.pipeline ?? {}
    this.stackup = params.stackup
    this.maxParallel = params.maxParallel
    this.negotiate = params.negotiate ?? true
    this.MAX_ITERATIONS = params.bundles.length + 2
  }

  override getConstructorParams() {
    return [{ srj: this.input, bundles: this.bundles, unguided: this.unguidedMode, checkFit: this.checkFit, relax: this.relax, pipeline: this.pipeline, stackup: this.stackup, negotiate: this.negotiate, maxParallel: this.maxParallel }] as any
  }

  override _setup() {
    if (!this.bundles.length && this.unguidedMode !== "pass")
      return this.abort(new GuidedLanesError("UNKNOWN_BUNDLE", "(config)", "the config lists no bundles"))
    // Fail fast: every bundle must exist, and every connection in the phase must belong to one (or, with
    // unguided: "pass", is left for the default autorouter).
    try {
      const guided = new Set(this.bundles.flatMap((b, i) => resolveBundle(this.srj, b, i).connections.map((c) => c.name)))
      const left = this.srj.connections.filter((c) => !guided.has(c.name))
      if (this.unguidedMode === "pass") this.unguided = left.map((c) => c.name)
      else if (left.length)
        throw new GuidedLanesError(
          "UNGUIDED_CONNECTION",
          bundleLabel(this.bundles[0]!, 0),
          `${left.length} connection(s) in this phase belong to no bundle: ${left.map((c) => c.name).join(", ")}`,
        )
      this.bundles.forEach((b, i) => relaxOptions(b.relax, this.relax, bundleLabel(b, i)))
      // Fail fast, before any bundle is routed: every bundle must fit its drawn guide.
      if (this.checkFit)
        this.bundles.forEach((b, i) => {
          const fit = checkFit(this.srj, b, i)
          this.fits[i] = fit
          if (fit.misfits.length) throw fitError(this.srj, b, i, fit)
        })
    } catch (err) {
      this.abort(err instanceof Error ? err : new Error(String(err)))
    }
  }

  override _step() {
    if (this.negotiate && this.next === 0 && this.bundles.length) return this.negotiateAll()
    if (this.next >= this.bundles.length) {
      try {
        this.checkLengthMatch()
        this.checkSignalIntegrity()
      } catch (err) {
        return this.abort(err instanceof Error ? err : new Error(String(err)))
      }
      return this.finish()
    }
    const cfg = this.bundles[this.next]!
    try {
      const copper: CopperSeg[] = this.routed.flatMap((r) => r.copper)
      this.routed.push(this.routeOne(cfg, this.next, copper))
      this.next++
      this.progress = this.next / (this.bundles.length + 1)
    } catch (err) {
      this.abort(err instanceof Error ? err : new Error(String(err)))
    }
  }

  /** One bundle through the pipeline (stage 1, relax, tune, recheck: see src/pipeline.ts) against `copper`. */
  private routeOne(cfg: BundleConfig, index: number, copper: CopperSeg[]) {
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
    try {
      const res = negotiate({ srj: this.srj, bundles: this.bundles, route: (cfg, i, copper) => this.routeOne(cfg, i, copper) })
      this.routed = res.routed
      this.negotiation = res.stats
    } catch (negErr) {
      const routed: RoutedBundle[] = []
      try {
        for (const [i, cfg] of this.bundles.entries()) routed.push(this.routeOne(cfg, i, routed.flatMap((r) => r.copper)))
      } catch (err) {
        return this.abort(err instanceof Error ? err : new Error(String(err)))
      }
      this.routed = routed
      const why = negErr instanceof Error ? negErr.message : String(negErr)
      this.negotiation = this.bundles.map(() => ({ shoves: 0, ripUps: 0, tapShoves: 0, notes: [], fallback: `negotiation didn't route every bundle (${why}); routed in config order instead` }))
    }
    this.next = this.bundles.length
    this.progress = this.next / (this.bundles.length + 1)
  }

  /**
   * A bus's maxLengthSkew also covers the connections its `lengthMatchTo` names, as tscircuit's DRC checks it.
   * Checked once every bundle is routed, against this phase's lanes and earlier phases' traces; a connection
   * routed after this phase can't be measured yet, and is noted in the report.
   */
  private checkLengthMatch() {
    const lengths = new Map<string, number>()
    for (const t of this.srj.traces ?? []) {
      const w = t.route.filter((r) => r.route_type === "wire") as { x: number; y: number }[]
      // As tscircuit's DRC measures: each via counts DRC_VIA_LENGTH.
      let len = t.route.filter((r) => r.route_type === "via").length * DRC_VIA_LENGTH
      for (let i = 1; i < w.length; i++) len += Math.hypot(w[i]!.x - w[i - 1]!.x, w[i]!.y - w[i - 1]!.y)
      const name = t.connection_name ?? t.pcb_trace_id
      lengths.set(name, (lengths.get(name) ?? 0) + len)
    }
    for (const r of this.routed) for (const l of r.report.lanes) lengths.set(l.connection, l.length + (l.vias?.length ?? 0) * DRC_VIA_LENGTH)
    for (const r of this.routed) {
      if (r.report.kind !== "bus") continue
      const bus = (this.srj.buses ?? []).find((b) => b.busId === r.report.bundle || b.name === r.report.bundle)
      if (!bus?.lengthMatchToConnectionNames?.length || bus.maxLengthSkew === undefined) continue
      const names = [...bus.connectionNames, ...bus.lengthMatchToConnectionNames]
      const missing = names.filter((n) => !lengths.has(n))
      if (missing.length) {
        r.report.warnings.push(`lengthMatchTo not checked: ${missing.join(", ")} isn't routed yet`)
        continue
      }
      const ls = names.map((n) => lengths.get(n)!)
      const skew = Math.max(...ls) - Math.min(...ls)
      if (skew > bus.maxLengthSkew + 1e-8)
        throw new GuidedLanesError(
          "SKEW_EXCEEDED",
          r.report.bundle,
          `skew with its lengthMatchTo connections (${bus.lengthMatchToConnectionNames.join(", ")}) is ${skew.toFixed(3)} mm, over its ${bus.maxLengthSkew} mm maxLengthSkew`,
        )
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
    if (ct.strict) throw new GuidedLanesError("CROSSTALK_EXCEEDED", worst.bundles[0], detail, `(${worst.at.x.toFixed(2)}, ${worst.at.y.toFixed(2)})`)
    for (const r of this.routed) if (ct.over.some((o) => o.bundles.includes(r.report.bundle))) r.report.warnings.push(`crosstalk: ${detail}`)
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

  getReport(): GuidedLanesReport {
    const report: GuidedLanesReport = {
      bundles: this.routed.map((r, i) => {
        const neg = this.negotiation[i]
        const base = neg ? { ...r.report, negotiation: neg } : r.report
        const f = this.fits[i]
        if (!f) return base
        const fit = f.skipped !== undefined ? { skipped: f.skipped } : { ...(f.slack !== undefined ? { slack: f.slack, at: f.at } : {}) }
        return { ...base, fit }
      }),
    }
    if (this.unguidedMode === "pass") report.unguided = { connections: [...this.unguided], routed: [] }
    if (this.crosstalk) report.crosstalk = this.crosstalk
    const groups = matchGroups(this.srj, report.bundles)
    if (groups.length) report.matchGroups = groups
    return report
  }

  override visualize(): GraphicsObject {
    const groups = matchGroups(this.srj, this.routed.map((r) => r.report))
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

/** Lengths of every connection routed so far: earlier phases' traces, then this phase's lanes. */
function routedLengths(srj: SimpleRouteJsonInput, bundles: BundleReport[]): Map<string, number> {
  const lengths = new Map<string, number>()
  for (const t of srj.traces ?? []) {
    const w = t.route.filter((r) => r.route_type === "wire") as { x: number; y: number }[]
    let len = 0
    for (let i = 1; i < w.length; i++) len += Math.hypot(w[i]!.x - w[i - 1]!.x, w[i]!.y - w[i - 1]!.y)
    const name = t.connection_name ?? t.pcb_trace_id
    lengths.set(name, (lengths.get(name) ?? 0) + len)
  }
  for (const b of bundles) for (const l of b.lanes) lengths.set(l.connection, l.length)
  return lengths
}

/**
 * Every bundle with a length rule as a match group: its lanes and its lengthMatchTo connections, their lengths
 * (pad to pad, planar, as tscircuit's DRC measures), the rule and whether the group meets it.
 */
export function matchGroups(srj: SimpleRouteJsonInput, bundles: BundleReport[]): MatchGroupReport[] {
  const lengths = routedLengths(srj, bundles)
  const out: MatchGroupReport[] = []
  for (const b of bundles) {
    const r = b.lengthRules
    if (!r) continue
    const names = [...b.lanes.map((l) => l.connection), ...(r.lengthMatchTo ?? [])]
    const members = names.filter((n) => lengths.has(n)).map((n) => ({ connection: n, length: lengths.get(n)! }))
    const unmeasured = names.filter((n) => !lengths.has(n))
    const ls = members.map((m) => m.length)
    const spread = ls.length ? Math.max(...ls) - Math.min(...ls) : 0
    const pass =
      (r.maxLengthSkew === undefined || spread <= r.maxLengthSkew + 1e-8) &&
      ls.every((l) => (r.minLength === undefined || l >= r.minLength - 1e-8) && (r.maxLength === undefined || l <= r.maxLength + 1e-8))
    out.push({
      bundle: b.bundle,
      kind: b.kind,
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

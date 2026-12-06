import { BaseSolver } from "@tscircuit/solver-utils"
import type { GraphicsObject } from "graphics-debug"
import { GuidedLanesError } from "./errors"
import { withFanoutExits } from "./fanout"
import { bundleLabel, resolveBundle, routeBundle, type CopperSeg, type RoutedBundle } from "./router"
import type { BundleConfig, GuidedLanesReport, SimpleRouteJsonInput, SrjTrace } from "./types"

const COLORS = ["#e6194b", "#3cb44b", "#4363d8", "#f58231", "#911eb4", "#46f0f0", "#f032e6", "#9a6324"]

/** Routes one bundle per step, like tscircuit's own solvers. Never returns a partial route. */
export class GuidedLanesSolver extends BaseSolver {
  /** The routing data as routed: tscircuit's, with its fanout regions read (see withFanoutExits). */
  readonly srj: SimpleRouteJsonInput
  private readonly input: SimpleRouteJsonInput
  readonly bundles: BundleConfig[]
  routed: RoutedBundle[] = []
  routingError: GuidedLanesError | Error | null = null
  /** With `unguided: "pass"`: the phase's connections that belong to no bundle, left for tscircuit's default autorouter. */
  unguided: string[] = []
  readonly unguidedMode: "error" | "pass"
  private next = 0

  constructor(params: { srj: SimpleRouteJsonInput; bundles: BundleConfig[]; unguided?: "error" | "pass" }) {
    super()
    this.input = params.srj
    this.srj = withFanoutExits(params.srj)
    this.bundles = params.bundles
    this.unguidedMode = params.unguided ?? "error"
    this.MAX_ITERATIONS = params.bundles.length + 2
  }

  override getConstructorParams() {
    return [{ srj: this.input, bundles: this.bundles, unguided: this.unguidedMode }] as any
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
    } catch (err) {
      this.abort(err instanceof Error ? err : new Error(String(err)))
    }
  }

  override _step() {
    if (this.next >= this.bundles.length) {
      try {
        this.checkLengthMatch()
      } catch (err) {
        return this.abort(err instanceof Error ? err : new Error(String(err)))
      }
      return this.finish()
    }
    const cfg = this.bundles[this.next]!
    try {
      const copper: CopperSeg[] = this.routed.flatMap((r) => r.copper)
      this.routed.push(routeBundle({ srj: this.srj, routed: copper }, cfg, this.next))
      this.next++
      this.progress = this.next / (this.bundles.length + 1)
    } catch (err) {
      this.abort(err instanceof Error ? err : new Error(String(err)))
    }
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
      let len = 0
      for (let i = 1; i < w.length; i++) len += Math.hypot(w[i]!.x - w[i - 1]!.x, w[i]!.y - w[i - 1]!.y)
      const name = t.connection_name ?? t.pcb_trace_id
      lengths.set(name, (lengths.get(name) ?? 0) + len)
    }
    for (const r of this.routed) for (const l of r.report.lanes) lengths.set(l.connection, l.length)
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
    const report: GuidedLanesReport = { bundles: this.routed.map((r) => r.report) }
    if (this.unguidedMode === "pass") report.unguided = { connections: [...this.unguided], routed: [] }
    return report
  }

  override visualize(): GraphicsObject {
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
      title: "guided-lanes",
    }
  }
}

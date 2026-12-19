import { GuidedLanesSolver, phaseOptions } from "./solver"
import { withTiming } from "./perf"
import type { BundleConfig, GuidedLanesConfig, GuidedLanesReport, SimpleRouteJsonInput, SrjTrace } from "./types"
import { bundleFromInput, bundleLabel } from "./bundle"
import { circuitJsonOf, nameTraces } from "./names"
import { CAPTURE, REPORT, designCircuit, type CaptureHook, type ReportHook } from "./capture"
import { portNamesOf } from "./line-names"
import { portSelectors } from "./saved"
import { errorIssue, issueTag, type LaneIssue } from "./issues"
import { GuidedLanesError } from "./errors"
import { DECLARATIONS, Declarations, type DeclaringPhase } from "./wrapper"
import { applyDeclarations } from "./declared"
import { handOffInput, loadDefaultAutorouter, type UnguidedRouter } from "./handoff"
import { resolveStackup } from "./stackup"
export {
  solveImpedance,
  analyzeImpedance,
  delayPerMm,
  meetsTarget,
  parseImpedance,
  type LineGeometry,
  type ImpedanceInput,
  type ImpedanceResult,
} from "./impedance"
import { addViaLengths } from "./viarow"
import { expandFarRows, finishFarRows } from "./dualrow"

export * from "./types"
export { GuidedLanesError, ERROR_CODES, type GuidedLanesErrorCode, type Refusal } from "./errors"
export { GuidedLanesSolver, matchGroups, matchGroupLine, phaseOptions, type GuidedLanesSolverParams } from "./solver"
export { traceLength, earlierLengths, routedLengths } from "./measure"
export { measureQuality, likeness, sweepRound, QUALITY_BOUNDS, type QualityInput } from "./quality"
export {
  routeBundle,
  planBundle,
  cleanPath,
  chamferPath,
  offsetPolyline,
  orderAtEnd,
  laneOffset,
  minSegmentLength,
  defaultCornerLength,
  planBumps,
  BUMP_GAIN,
  DRC_VIA_LENGTH,
  routePlan,
} from "./router"
export {
  routeBundleRelaxed,
  relaxOptions,
  identityRelax,
  identityTune,
  type RelaxFn,
  type TuneStep,
  type TuneStepInput,
  type PipelineOptions,
} from "./pipeline"
export { parseLength, parseSpacing } from "./units"
export { tuneStubs, lengthWindow, type TuneInput, type TuneLane, type TuneEnd, type TuneResult } from "./tune"
export { bendDelta, bendSkew, bendSkews, pathBendSkew, type BendSkew } from "./skew"
export { planTree, type TreePlan, type TreeProblem } from "./tree"
export { relaxTree, type RelaxInput, type RelaxResult, type RelaxPt, type RelaxObstacle } from "./relax"
export { negotiate, canonicalOrder, bundleCost, shoveAwayFromCopper, shiftStraights, type NegotiateInput, type NegotiateResult, type RouteOneFn } from "./negotiate"
export { nameTraces } from "./names"
export { suggestPinOrder, type PinOrderSuggestion } from "./pin-order"
export { GuidedBus, GuidedPair, type GuidedBusProps, type GuidedPairProps } from "./wrapper"
export { checkFit, checkZoneFit, describeMisfit, type FitResult, type FitSpot } from "./fit"
export { planZone, planZones, zoneStraights, spliceZone, zoneToWorld, meanderGeometry, minMeanderGain, type ZoneInput, type ZoneLaneIn, type ZonePlan, type ZoneLanePlan, type ZoneStraight } from "./meander"
export { type ViaRowFn } from "./split"
export { placeViaRow, layerChanges, copperLayers, addViaLengths, type ViaRowInput, type ViaRow, type ViaRowLane, type LayerChange } from "./viarow"
export { defaultDelayPerMm, standInDelayPerMm, viaDelay, laneDelay, parseTime, PS_PER_MM_VACUUM, type DelayPerMmFn } from "./delay"
export { boardRules, DRC_DEFAULTS, type BoardRules } from "./rules"
export { loadDefaultAutorouter, handOffInput, fixedAsObstacles, routeAroundLanes, DEFAULT_SOLVER, type UnguidedRouter } from "./handoff"
export {
  resolveStackup,
  normalizeStackup,
  viaBarrelLength,
  dielectricAround,
  stackupCopper,
  type Stackup,
  type StackupInput,
  type StackupLayerInput,
  type StackupCopper,
  type StackupDielectric,
  type StackupSoldermask,
  type DielectricSide,
} from "./stackup"

type Listener = (ev: any) => void

/** The local-autorouter object tscircuit expects back from an algorithmFn. */
export interface GuidedLanesAutorouter {
  input: SimpleRouteJsonInput
  isRouting: boolean
  solver: GuidedLanesSolver
  start(): void
  stop(): void
  on(event: "complete" | "error" | "progress", callback: Listener): void
  solveSync(): SrjTrace[]
}

/**
 * Route bundles synchronously; throws a GuidedLanesError on the first failure. `declarations` are what
 * `<GuidedBus>`/`<GuidedPair>` declared for the phase (guidedLanes() passes its own). With
 * `unguided: "pass"`, `autorouter` routes the connections no bundle holds, with the lanes as fixed copper
 * (guidedLanes() passes tscircuit's default autorouter); without one they are only listed in the report.
 */
export function solveGuidedLanes(
  srj: SimpleRouteJsonInput,
  config: GuidedLanesConfig,
  declarations?: Declarations,
  autorouter?: UnguidedRouter,
) {
  // Read before routing, so a bad or conflicting stackup fails before any work.
  const stackup = resolveStackup(srj, config)
  // Impedance targets solve their widths from the stackup (src/impedance.ts).
  // Lines are named by part and pin where the circuit is at hand (src/line-names.ts).
  const named = config.circuit ?? designCircuit()
  const ports = named ? portNamesOf(circuitJsonOf(named)) : undefined
  const declared = applyDeclarations(srj, config, declarations, ports).map((b) => (stackup ? { ...b, resolvedStackup: stackup } : b))
  // Two-row parts (farRow): each such bus routes as a near and a far bus, the far row's lanes ending on escape vias.
  const farRows = expandFarRows(srj, declared)
  const routedSrj = farRows.srj
  const bundles = farRows.bundles
  const { result: solver, timing } = withTiming(config.timing, () => {
    // Saved routes name their ports as tscircuit does when the circuit is at hand (src/saved.ts).
    const selectors = config.circuit ? portSelectors(circuitJsonOf(config.circuit)) : undefined
    const s = new GuidedLanesSolver({ srj: routedSrj, bundles, ...phaseOptions(config, stackup, selectors), ...(ports ? { ports } : {}) })
    s.solve()
    return s
  })
  if (solver.failed) {
    const err = solver.routingError ?? new Error(solver.error ?? "guided-lanes failed")
    tagError(err, solver)
    reportHook(failureReport(solver, declared, err), config)
    if (config.circuit) err.message = nameTraces(err.message, circuitJsonOf(config.circuit))
    throw err
  }
  const report = solver.getReport()
  // A farRow bus routes as a near and a far bus: its guide is the bus as configured (src/dualrow.ts), with the
  // planned path in place of path: "auto".
  if (farRows.expanded.length && report.guides) {
    const per = report.guides
    const guides = declared.map((b, i) => (b.farRow ? solver.guideOf(farRows.planned?.has(i) ? { ...b, autoPath: false, path: farRows.planned.get(i)! } : b) : per[farRows.origin.indexOf(i)]!))
    report.guides = guides
    const origin = solver.activeOrigin().map((k) => farRows.origin[k]!)
    report.bundles.forEach((b, i) => (b.guide = guides[origin[i]!]))
  }
  let traces = ownTraces(finishFarRows(solver.getOutput(), farRows, report), srj)
  if (stackup) report.stackup = stackup
  addViaLengths(report, stackup)
  const handed = report.unguided
  let restCount = 0
  if (handed?.connections.length && autorouter) {
    try {
      const t0 = performance.now()
      const rest = autorouter(handOffInput(srj, handed.connections, traces))
      if (timing) {
        const ms = Math.round((performance.now() - t0) * 10) / 10
        timing.stages.handoff = ms
        timing.totalMs = Math.round((timing.totalMs + ms) * 10) / 10
      }
      traces = [...traces, ...rest]
      restCount = rest.length
      const routed = new Set(rest.map((t) => t.connection_name))
      handed.routed = handed.connections.filter((n) => routed.has(n) || [...routed].some((r) => r?.startsWith(`${n}_`)))
    } catch (error) {
      // The lanes stand; tscircuit flags each trace left unrouted as missing.
      handed.error = error instanceof Error ? error.message : String(error)
      if (config.circuit) handed.error = nameTraces(handed.error, circuitJsonOf(config.circuit))
    }
  }
  // Frozen for later phases (D-044): only our own lanes, not what the hand-off routed.
  if (config.freeze !== false) {
    const lanes = traces.length - restCount
    traces = traces.map((t, i) => (i < lanes ? { ...t, isFixed: true } : t))
  }
  if (timing) report.timing = timing
  reportFailures(report, config)
  reportHook(report, config)
  config.onReport?.(report)
  return { traces, report, solver }
}

/** Hand the report to `guided-lanes check`, when it is rendering this board (src/capture.ts). */
function reportHook(report: GuidedLanesReport, config: GuidedLanesConfig) {
  const hook = (globalThis as { [REPORT]?: ReportHook })[REPORT]
  if (!hook) return
  // The lanes file names traces as the board does (CH3_B, not source_trace_53), as circuit JSON's messages do.
  const named = config.circuit ?? designCircuit()
  if (named && report.issues?.length) {
    const json = circuitJsonOf(named)
    const name = (t: string) => nameTraces(t, json)
    report = { ...report, issues: report.issues.map((i) => ({ ...i, what: name(i.what), ...(i.at ? { at: name(i.at) } : {}) })) }
  }
  hook(report, config)
}

/**
 * A failed phase's report, for `guided-lanes check`: nothing routed, every bundle's guide as written, and the
 * phase's issues, the error it failed with among them.
 */
function failureReport(solver: GuidedLanesSolver, declared: BundleConfig[], err: Error): GuidedLanesReport {
  let issues: LaneIssue[] = []
  try {
    issues = solver.issues(declared.map((b) => solver.guideOf(b)))
  } catch {
    // An error before any bundle was set up: only the error itself.
  }
  const tag = err.message.match(/\[guided-lanes:v1 (\S+) ([A-Z_]+)\]$/)
  if (tag && !issues.some((i) => i.id === tag[1])) {
    const bus = err instanceof GuidedLanesError ? err.bundle : "(phase)"
    issues.push({ ...errorIssue(err, bus, declared.map((b) => solver.guideOf(b))[declared.findIndex((b, i) => bundleLabel(b, i) === bus)]), id: tag[1]! })
  }
  let options: GuidedLanesReport["options"]
  try {
    options = solver.options()
  } catch {
    // Options are extra: a failed phase still reports its issues.
  }
  return { bundles: [], guides: declared.map((b) => solver.guideOf(b)), issues, failed: [...new Set(issues.filter((i) => i.severity === "error" && i.bus !== "(phase)").map((i) => i.bus))], ...(options ? { options } : {}) }
}

/**
 * A phase that routed with some bundles left out completes with the rest, so tscircuit only marks the missing
 * traces. With `circuit` in the config, each left-out bundle's error also goes into circuit JSON as a
 * `pcb_autorouting_error`, its message ending in the issue's tag, as a failed phase's would.
 */
function reportFailures(report: GuidedLanesReport, config: GuidedLanesConfig) {
  const db = (config.circuit as { db?: { pcb_autorouting_error?: { insert(e: object): unknown } } } | undefined)?.db
  if (!report.failed?.length || !db?.pcb_autorouting_error) return
  const json = circuitJsonOf(config.circuit!)
  for (const i of report.issues ?? []) {
    if (i.severity !== "error") continue
    const message = nameTraces(`${i.code} in bundle "${i.bus}"${i.at ? ` at ${i.at}` : ""}: ${i.what} ${issueTag(i)}`, json)
    db.pcb_autorouting_error.insert({ pcb_error_id: `pcb_autorouting_error_guided_lanes_${i.id}`, error_type: "pcb_autorouting_error", message })
  }
}

/**
 * End a failed phase's message with its issue's short tag (`[guided-lanes:v1 DATA-1 BUNDLE_DOES_NOT_FIT]`), and
 * name the other bundles that failed: only the message reaches circuit JSON.
 */
function tagError(err: Error, solver: GuidedLanesSolver) {
  let issues: LaneIssue[]
  try {
    issues = solver.issues()
  } catch {
    return
  }
  const errors = issues.filter((i) => i.severity === "error")
  const found = (err instanceof GuidedLanesError && errors.find((i) => i.code === err.code && i.bus === err.bundle)) || errors.find((i) => err instanceof GuidedLanesError && i.code === err.code)
  // With `strict` the phase stops at its first failure, before it is listed: number it after the bus's other issues.
  const mine =
    found || (err instanceof GuidedLanesError ? { id: `${err.bundle}-${issues.filter((i) => i.bus === err.bundle).length + 1}`, code: err.code } : errors[0])
  if (!mine) return
  const more = errors.filter((i) => i !== mine)
  err.message = `${err.message}${more.length ? ` (${more.length} more: ${more.map((i) => `${i.id} ${i.code}`).join(", ")})` : ""} ${issueTag(mine)}`
}

/**
 * Each lane's copper names its connection's source trace. Without it core (0.0.2536) works out the owner from
 * the pads a piece touches, and a mergeNets lane's pieces between tap pads go to the taps' own source traces,
 * leaving the lane's connection with no pcb_trace.
 */
function ownTraces(traces: SrjTrace[], srj: SimpleRouteJsonInput): SrjTrace[] {
  const owner = new Map(srj.connections.flatMap((c) => (c.source_trace_id ? [[c.name, c.source_trace_id] as const] : [])))
  return traces.map((t) => {
    const id = t.connection_name !== undefined ? owner.get(t.connection_name) : undefined
    return id && !t.source_trace_id ? { ...t, source_trace_id: id } : t
  })
}

/** What guidedLanes() returns: the phase's `algorithmFn`, also the `phase` of `<GuidedBus>`/`<GuidedPair>`. */
export type GuidedLanesAlgorithm = ((simpleRouteJson: any) => Promise<GuidedLanesAutorouter>) & DeclaringPhase

/**
 * Returns an `algorithmFn` for `<autoroutingphase>`. tscircuit calls it with the phase's
 * routing data (SimpleRouteJson) and waits for the returned router's "complete" or "error".
 * Pass the same value as `phase` to `<GuidedBus>`/`<GuidedPair>`.
 */
export function guidedLanes(config: GuidedLanesConfig): GuidedLanesAlgorithm {
  const declarations = new Declarations()
  const fn = async (simpleRouteJson: any): Promise<GuidedLanesAutorouter> => {
    const srj = simpleRouteJson as SimpleRouteJsonInput
    // suggestPinOrder is rendering the board: hand it the routing data and route nothing.
    const capture = (globalThis as { [CAPTURE]?: CaptureHook })[CAPTURE]
    if (capture?.(srj, config, declarations)) return idleRouter(srj, new GuidedLanesSolver({ srj, bundles: [] }))
    const listeners: Record<string, Listener[]> = {}
    const emit = (event: string, payload: any) => (listeners[event] ?? []).forEach((cb) => cb(payload))
    let timer: ReturnType<typeof setTimeout> | undefined
    // Until the phase runs: an unsolved solver for the phase's data. Once it runs, the solver that routed it.
    const solver = new GuidedLanesSolver({ srj, bundles: config.bundles.map(bundleFromInput), ...phaseOptions(config) })
    // unguided: "pass" hands the rest to tscircuit's default autorouter, loaded here so routing stays synchronous.
    // A load failure only matters if something is handed on: it then lands in report.unguided.error.
    const autorouter: UnguidedRouter | undefined =
      config.unguided === "pass"
        ? await loadDefaultAutorouter().catch((error) => () => {
            throw error
          })
        : undefined
    const router: GuidedLanesAutorouter = {
      input: srj,
      isRouting: false,
      solver,
      start() {
        router.isRouting = true
        timer = setTimeout(() => {
          try {
            const { traces, solver: ran } = solveGuidedLanes(srj, config, declarations, autorouter)
            router.solver = ran
            emit("progress", { type: "progress", steps: config.bundles.length, progress: 1, phase: "guided-lanes" })
            emit("complete", { type: "complete", traces })
          } catch (error) {
            emit("error", { type: "error", error })
          } finally {
            router.isRouting = false
          }
        }, 0)
      },
      stop() {
        if (timer) clearTimeout(timer)
        router.isRouting = false
      },
      on(event, callback) {
        ;(listeners[event] ??= []).push(callback)
      },
      solveSync() {
        const { traces, solver: ran } = solveGuidedLanes(srj, config, declarations, autorouter)
        router.solver = ran
        return traces
      },
    }
    return router
  }
  return Object.assign(fn, { [DECLARATIONS]: declarations })
}

/** A router that completes with no traces. */
function idleRouter(srj: SimpleRouteJsonInput, solver: GuidedLanesSolver): GuidedLanesAutorouter {
  const listeners: Record<string, Listener[]> = {}
  return {
    input: srj,
    isRouting: false,
    solver,
    start: () => void setTimeout(() => (listeners.complete ?? []).forEach((cb) => cb({ type: "complete", traces: [] })), 0),
    stop() {},
    on: (event, callback) => void (listeners[event] ??= []).push(callback),
    solveSync: () => [],
  }
}

export { suggestGuides, formatGuides, type SuggestedGuides, type SuggestOptions } from "./suggest-guides"
export { fixesFor, issueTag, WARNING_CODES, type LaneIssue, type IssueFix, type MechanicalFix, type DesignFix } from "./issues"
export { lanesFileOf, guidesOf, markRepeats, busName, LANES_FILE_VERSION, type LanesFile, type LanesEntry, type PhaseReport } from "./lanes-file"
export { savedKey, savedMatch, routesOf, guideHash, type SavedBus, type SavedRoute, type SavedMiss } from "./saved"

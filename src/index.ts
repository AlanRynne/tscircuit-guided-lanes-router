import { GuidedLanesSolver } from "./solver"
import type { GuidedLanesConfig, SimpleRouteJsonInput, SrjTrace } from "./types"
import { circuitJsonOf, nameTraces } from "./names"
import { CAPTURE, type CaptureHook } from "./capture"
import { DECLARATIONS, Declarations, type DeclaringPhase } from "./wrapper"
import { applyDeclarations } from "./declared"
import { resolveStackup } from "./stackup"

export * from "./types"
export { GuidedLanesError, ERROR_CODES, type GuidedLanesErrorCode, type Refusal } from "./errors"
export { GuidedLanesSolver } from "./solver"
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
} from "./router"
export { parseLength, parseSpacing } from "./units"
export { planTree, type TreePlan, type TreeProblem } from "./tree"
export { nameTraces } from "./names"
export { suggestPinOrder, type PinOrderSuggestion } from "./pin-order"
export { GuidedBus, GuidedPair, type GuidedBusProps, type GuidedPairProps } from "./wrapper"
export { boardRules, DRC_DEFAULTS, type BoardRules } from "./rules"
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
 * `<GuidedBus>`/`<GuidedPair>` declared for the phase (guidedLanes() passes its own).
 */
export function solveGuidedLanes(srj: SimpleRouteJsonInput, config: GuidedLanesConfig, declarations?: Declarations) {
  const bundles = applyDeclarations(srj, config, declarations)
  // Read before routing, so a bad or conflicting stackup fails before any work.
  const stackup = resolveStackup(srj, config)
  const solver = new GuidedLanesSolver({ srj, bundles })
  solver.solve()
  if (solver.failed) {
    const err = solver.routingError ?? new Error(solver.error ?? "guided-lanes failed")
    if (config.circuit) err.message = nameTraces(err.message, circuitJsonOf(config.circuit))
    throw err
  }
  const report = solver.getReport()
  if (stackup) report.stackup = stackup
  config.onReport?.(report)
  return { traces: solver.getOutput(), report, solver }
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
    const solver = new GuidedLanesSolver({ srj, bundles: config.bundles })
    const router: GuidedLanesAutorouter = {
      input: srj,
      isRouting: false,
      solver,
      start() {
        router.isRouting = true
        timer = setTimeout(() => {
          try {
            const { traces } = solveGuidedLanes(srj, config, declarations)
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
        return solveGuidedLanes(srj, config, declarations).traces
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

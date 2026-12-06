import { GuidedLanesSolver } from "./solver"
import type { GuidedLanesConfig, SimpleRouteJsonInput, SrjTrace } from "./types"
import { circuitJsonOf, nameTraces } from "./names"
import { CAPTURE, type CaptureHook } from "./capture"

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

/** Route bundles synchronously; throws a GuidedLanesError on the first failure. */
export function solveGuidedLanes(srj: SimpleRouteJsonInput, config: GuidedLanesConfig) {
  const solver = new GuidedLanesSolver({ srj, bundles: config.bundles })
  solver.solve()
  if (solver.failed) {
    const err = solver.routingError ?? new Error(solver.error ?? "guided-lanes failed")
    if (config.circuit) err.message = nameTraces(err.message, circuitJsonOf(config.circuit))
    throw err
  }
  const report = solver.getReport()
  config.onReport?.(report)
  return { traces: solver.getOutput(), report, solver }
}

/**
 * Returns an `algorithmFn` for `<autoroutingphase>`. tscircuit calls it with the phase's
 * routing data (SimpleRouteJson) and waits for the returned router's "complete" or "error".
 */
export function guidedLanes(config: GuidedLanesConfig) {
  return async (simpleRouteJson: any): Promise<GuidedLanesAutorouter> => {
    const srj = simpleRouteJson as SimpleRouteJsonInput
    // suggestPinOrder is rendering the board: hand it the routing data and route nothing.
    const capture = (globalThis as { [CAPTURE]?: CaptureHook })[CAPTURE]
    if (capture?.(srj, config)) return idleRouter(srj, new GuidedLanesSolver({ srj, bundles: [] }))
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
            const { traces } = solveGuidedLanes(srj, config)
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
        return solveGuidedLanes(srj, config).traces
      },
    }
    return router
  }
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

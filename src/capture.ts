import type { GuidedLanesConfig, SimpleRouteJsonInput } from "./types"
import type { Declarations } from "./wrapper"

/**
 * While suggestPinOrder renders a board, `guidedLanes()` phases offer it their routing data through this
 * global hook. It returns true when it took the phase, which then routes nothing. A global symbol (not a
 * module variable) so separately bundled entry points still meet.
 */
export const CAPTURE = Symbol.for("guided-lanes.capture")
/**
 * While `guided-lanes check` renders a board, every guidedLanes() phase hands it its report through this global
 * hook: after a route, and when the phase fails (then with no routed bundles, its guides as written, and its
 * issues). A global symbol for the same reason as CAPTURE.
 */
export const REPORT = Symbol.for("guided-lanes.report")
export type ReportHook = (report: import("./types").GuidedLanesReport, config: GuidedLanesConfig) => void

export type CaptureHook = (srj: SimpleRouteJsonInput, config: GuidedLanesConfig, declarations?: Declarations) => boolean

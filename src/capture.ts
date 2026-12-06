import type { GuidedLanesConfig, SimpleRouteJsonInput } from "./types"
import type { Declarations } from "./wrapper"

/**
 * While suggestPinOrder renders a board, `guidedLanes()` phases offer it their routing data through this
 * global hook. It returns true when it took the phase, which then routes nothing. A global symbol (not a
 * module variable) so separately bundled entry points still meet.
 */
export const CAPTURE = Symbol.for("guided-lanes.capture")
export type CaptureHook = (srj: SimpleRouteJsonInput, config: GuidedLanesConfig, declarations?: Declarations) => boolean

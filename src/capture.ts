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

/**
 * While `guided-lanes check` renders a board, the design-time options it asks of every guidedLanes() phase that
 * doesn't set its own (D-025): how many runners-up to plan per `path: "auto"` bus. A global symbol, as REPORT.
 */
export const DESIGN = Symbol.for("guided-lanes.design")
export type DesignOptions = { candidates?: number; circuit?: { getCircuitJson(): unknown[] } }
/** The design-time candidates count `check` asked for, else undefined. */
export const designCandidates = () => (globalThis as { [DESIGN]?: DesignOptions })[DESIGN]?.candidates
/** The circuit `check` is rendering: its part names name a guide's lines (src/line-names.ts) when the config has no `circuit`. */
export const designCircuit = () => (globalThis as { [DESIGN]?: DesignOptions })[DESIGN]?.circuit

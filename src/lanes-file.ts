import { bundleFromInput, bundleLabel } from "./bundle"
import type { LaneIssue } from "./issues"
import type { SavedRoute } from "./saved"
import type { BundleInput, GuidedLanesReport } from "./types"

/**
 * The lanes file (`<board>.lanes.json`): what `guided-lanes check` writes for a board, one entry per bus (or pair,
 * or trace), keyed by its name. It is the one thing an agent reads after a run, and what it edits and passes back:
 *
 * - `guide`: the guide the bus was routed on (report.guides), or its entry as written when it failed. Pass it back
 *   in the phase's `bundles`, or apply a mechanical fix by replacing it.
 * - `issues`: the bus's errors, warnings and notes, each with its fixes (src/issues.ts).
 * - `status`: "routed", "failed", or "skipped" when the phase failed as a whole before reaching it.
 * - `key`, `routes` (routed buses): its routes in tscircuit's saved-path shape and the key they replay under. Pass
 *   the file's `buses` back as the phase's `saved` and a bus whose guide, pads and rules haven't changed is
 *   replayed unchanged (src/saved.ts).
 *
 * Issues about the phase as a whole (connections that belong to no bundle) are under `phase`.
 * The JSON Schema is schema/lanes-file.schema.json, generated from these types (`bun run schema`).
 */

export const LANES_FILE_VERSION = 1

export interface LanesEntry {
  status: "routed" | "failed" | "skipped"
  /** The routing phase the bus is in, as the board names it (`<autoroutingphase name>`), when known. */
  phase?: string
  guide: BundleInput
  issues: LaneIssue[]
  /** Routed buses: the key the routes replay under (`guide.pads.rules` hashes). */
  key?: string
  /** The guide hash of the bus's entry as written, when it isn't `guide`: that entry replays too. */
  written?: string
  routes?: SavedRoute[]
}

export interface LanesFile {
  version: 1
  /** One entry per bus, pair or trace, by name. */
  buses: Record<string, LanesEntry>
  /** Issues about a phase as a whole (no bus): connections in no bundle. */
  phase?: LaneIssue[]
}

/** One phase's report, as `guided-lanes check` collects it. */
export interface PhaseReport {
  phase?: string
  report: GuidedLanesReport
}

/** A bus's name in the lanes file: its label, as issues and errors name it. */
export const busName = (guide: BundleInput, index: number) => bundleLabel(bundleFromInput(guide), index)

/** The lanes file for one or more phases' reports. */
export function lanesFileOf(reports: PhaseReport[]): LanesFile {
  const file: LanesFile = { version: LANES_FILE_VERSION, buses: {} }
  for (const { phase, report } of reports) {
    const failed = new Set(report.failed ?? [])
    const routed = new Set(report.bundles.flatMap((b) => [b.bundle, b.around?.of].filter((x): x is string => !!x)))
    for (const [i, guide] of (report.guides ?? []).entries()) {
      const name = busName(guide, i)
      const issues = (report.issues ?? []).filter((x) => x.bus === name)
      const status = failed.has(name) ? "failed" : routed.has(name) || report.bundles.some((b) => b.bundle.split("/")[0] === name || b.bundle.startsWith(`${name}~`)) ? "routed" : "skipped"
      const saved = status === "routed" ? report.saved?.[name] : undefined
      file.buses[name] = { status, ...(phase ? { phase } : {}), guide, issues, ...(saved ? { key: saved.key, ...(saved.written ? { written: saved.written } : {}), routes: saved.routes } : {}) }
    }
    const phaseIssues = (report.issues ?? []).filter((x) => x.bus === "(phase)")
    if (phaseIssues.length) file.phase = [...(file.phase ?? []), ...phaseIssues]
  }
  return file
}

/** The guides to pass back as a phase's `bundles`, from a lanes file, in file order (optionally one phase's). */
export function guidesOf(file: LanesFile, phase?: string): BundleInput[] {
  return Object.values(file.buses)
    .filter((e) => phase === undefined || e.phase === phase)
    .map((e) => e.guide)
}

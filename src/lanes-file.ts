import { bundleFromInput, bundleLabel } from "./bundle"
import type { LaneIssue, MechanicalFix } from "./issues"
import type { SavedRoute } from "./saved"
import type { BundleInput, BundleQuality, GuidedLanesReport } from "./types"

/**
 * The lanes file (`<board>.lanes.json`): what `guided-lanes check` writes for a board, one entry per bus (or pair,
 * or trace), keyed by its name. It is the one thing an agent reads after a run, and what it edits and passes back:
 *
 * - `guide`: the guide the bus was routed on (report.guides), or its entry as written when it failed. Pass it back
 *   in the phase's `bundles`, or apply a mechanical fix by replacing it.
 * - `quality` (routed buses): the guide's and copper's grade (src/quality.ts, D-021, D-037), of the worst part.
 * - `candidates` (design time, D-025): other guides the planner found for a `path: "auto"` bus that also route, each
 *   graded, best first. The router's pick is `guide`; to take a candidate, replace `guide` with its `guide`.
 * - `candidates` and `tried` on a refused bus or one routed in parts (design time, D-035): the other ways to route it that the router
 *   tried against the rest of the phase (two layers, sub-buses, another layer, a planned guide), each with `what`
 *   it changes. `candidates` routed, graded, best first: replace `guide` with one to route on it. `tried` didn't,
 *   each with its refusal.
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
  /** Routed buses: the guide's and copper's grade (src/quality.ts): of the bus's worst part when it was routed in parts. */
  quality?: BundleQuality
  /** Design time: runners-up to `guide` for a `path: "auto"` bus, each a whole guide that routes, best grade first. */
  candidates?: LanesCandidate[]
  /** Design time, refused buses and buses routed in parts (D-035): other ways to route it that were tried and refused. */
  tried?: LanesTried[]
  issues: LaneIssue[]
  /** Routed buses: the key the routes replay under (`guide.pads.rules` hashes). */
  key?: string
  /** The guide hash of the bus's entry as written, when it isn't `guide`: that entry replays too. */
  written?: string
  routes?: SavedRoute[]
}

/** A runner-up guide (D-025): route on it by putting it in the bus's `guide`. */
export interface LanesCandidate {
  /** Refused buses (D-035): what this way changes from the bus's entry (two layers, sub-buses, ...). */
  what?: string
  guide: BundleInput
  quality: BundleQuality
}

/** A way to route a refused bus that was tried and refused (D-035), and why. */
export interface LanesTried {
  what: string
  guide: BundleInput
  refused: string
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
      const mine = status === "routed" ? report.bundles.filter((b) => b.bundle === name || b.bundle.split("/")[0] === name || b.bundle.startsWith(`${name}~`) || b.around?.of === name) : []
      // A bus routed in parts is as good as its worst part (lowest grade, then lowest score).
      const quality = mine
        .flatMap((b) => (b.quality ? [b.quality] : []))
        .sort((a, b) => b.grade.localeCompare(a.grade) || a.score - b.score)[0]
      const options = status !== "skipped" ? report.options?.[name] : undefined
      const candidates = mine.length === 1 && mine[0]!.candidates?.length ? mine[0]!.candidates : options?.candidates
      const tried = options?.tried
      file.buses[name] = { status, ...(phase ? { phase } : {}), guide, ...(quality ? { quality } : {}), ...(candidates?.length ? { candidates } : {}), ...(tried?.length ? { tried } : {}), issues, ...(saved ? { key: saved.key, ...(saved.written ? { written: saved.written } : {}), routes: saved.routes } : {}) }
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

/** The same refusal: code, place and words. */
const sameRefusal = (a: LaneIssue, b: LaneIssue) => a.severity === "error" && b.severity === "error" && a.code === b.code && a.at === b.at && a.what === b.what

/**
 * A fix loop that makes no progress (D-032): compare a new lanes file with the one the last run wrote. A bus whose
 * error is the same refusal as last time (code, place and words) gets `repeated` (runs in a row), and the mechanical
 * fixes that were already tried are taken out of it: the one the loop took last time (that refusal's first
 * mechanical fix), and any that is the bus's guide as it now stands. With none left, the loop goes on to the design
 * question. Returns the new file, changed in place.
 */
export function markRepeats(prev: LanesFile | undefined, next: LanesFile): LanesFile {
  if (!prev) return next
  const key = (g: unknown) => JSON.stringify(g)
  for (const [name, entry] of Object.entries(next.buses)) {
    const before = prev.buses[name]
    if (!before) continue
    for (const issue of entry.issues) {
      const was = before.issues.find((p) => sameRefusal(p, issue))
      if (!was) continue
      issue.repeated = (was.repeated ?? 0) + 1
      // A fix's signature: its guide and the buses it reroutes. Tried: the one taken last time, or one that changes nothing.
      const sig = (f: MechanicalFix) => key([f.guide, f.together ?? []])
      const taken = was.fixes.find((f): f is MechanicalFix => f.kind === "mechanical")
      const noop = key([entry.guide, []])
      issue.fixes = issue.fixes.filter((f) => f.kind !== "mechanical" || (sig(f) !== noop && (!taken || sig(f) !== sig(taken))))
    }
  }
  return next
}

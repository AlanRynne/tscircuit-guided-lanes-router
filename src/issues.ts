import { dir, dist, dot, sub, type Pt } from "./geometry"
import { ERROR_CODES, GuidedLanesError, orderWords, type LaneOrder } from "./errors"
import { shiftStraights } from "./negotiate"
import { applyEdit, editFor } from "./local-fix"
import { splitMayHelp } from "./around"
import type { BundleConfig, BundleInput, BundleReport, GuidedPt } from "./types"

/**
 * Issues (step 1 of the way-forward plan): everything the phase has to say about a bus, in one shape for errors,
 * warnings and notes, each with the fixes an agent can apply.
 *
 * - error: the bus wasn't routed (the phase's other buses still are, unless `strict`).
 * - warning: the bus was routed, with a compromise worth a look (a fork it wasn't asked for, a reference-plane gap).
 * - info: the bus was routed; something changed that needs no action (relax backed off, an end snapped).
 *
 * A fix is "mechanical" (a whole replacement guide for the bus: swap it in and route again) or "design" (a question
 * with options, for the user to decide). Fixes are not tried before they are offered: the next run checks them.
 */

export type IssueSeverity = "error" | "warning" | "info"

export interface MechanicalFix {
  kind: "mechanical"
  /** What the fix does, in a sentence. */
  why: string
  /** The bus's whole guide with the fix in: replace the bus's entry in `bundles` with it. */
  guide: BundleInput
  /**
   * Buses to route again together with this one (D-031): leave their saved routes out of the next run (their guides
   * stay), so the phase routes them side by side and can make room for both.
   */
  together?: string[]
}

export interface DesignOption {
  label: string
  /** What happens if this one is picked. */
  consequence?: string
  /** The bus's guide for this option, when one is a guide change. */
  guide?: BundleInput
  /** A tscircuit snippet for this option (a `<breakout>`, a pin move), when the change is in the board. */
  snippet?: string
}

export interface DesignFix {
  kind: "design"
  question: string
  options: DesignOption[]
}

export type IssueFix = MechanicalFix | DesignFix

export interface LaneIssue {
  /** `<bus>-<n>`: stable within a run, and what the short message suffix names. */
  id: string
  severity: IssueSeverity
  /** An error code (ERROR_CODES), or a warning or note code (WARNING_CODES). */
  code: string
  /** The bus (or pair, or trace) as configured. */
  bus: string
  /** Where, when known: a point or a stretch, as the error gives it. */
  at?: string
  /** What happened, in a sentence or two. */
  what: string
  fixes: IssueFix[]
  /**
   * `check` only (src/lanes-file.ts markRepeats): how many runs in a row before this one ended in this same refusal
   * (same code, place and words). The fix taken last time didn't help: it isn't offered again (D-032).
   */
  repeated?: number
}

/** Codes for warnings and notes on a routed bus. */
export const WARNING_CODES = {
  AROUND_DETOUR: "The bus didn't fit its guide; it was routed on a detour round what was in the way",
  AROUND_FORK: "The bus didn't fit its guide (or, planned, found no corridor); it was forked round what was in the way and joined again",
  AROUND_SPLIT: "The bus couldn't be routed as one; it was split into sub-buses",
  SNAPPED: "An end of the guide was shifted sideways onto its pads",
  SHALLOW_JOGS: "Some stubs join their lanes at a shallow angle, not 45°, because the bus's pitch differs from its pads'",
  RELAX_KEPT_STAGE1: "Relaxing the guide didn't give a better route; the guide was kept as routed",
  PLANE_GAP: "A lane crosses a gap in its reference plane",
  CROSSTALK: "Lanes of two bundles run side by side over the crosstalk budget",
  NOTE: "The router noted something about this route",
  SAVED_STALE: "The bus's saved routes no longer match it (its guide, pads or rules changed); it was routed again from its guide",
  SAVED_CLASH: "The bus's saved routes no longer fit the board; it was routed again from its guide",
} as const

/** The short tag every error message ends with: the issue's id and code, for code that reads circuit JSON. */
export const issueTag = (i: Pick<LaneIssue, "id" | "code">) => `[guided-lanes:v1 ${i.id} ${i.code}]`

/** Numbers issues per bus, in the order they're added. */
export class IssueList {
  readonly issues: LaneIssue[] = []
  private counts = new Map<string, number>()
  add(issue: Omit<LaneIssue, "id">): LaneIssue {
    const n = (this.counts.get(issue.bus) ?? 0) + 1
    this.counts.set(issue.bus, n)
    const full = { id: `${issue.bus}-${n}`, ...issue }
    this.issues.push(full)
    return full
  }
}

/** What an error says, without the code and bundle in front and the fix after (both are fields of the issue). */
function detailOf(err: GuidedLanesError): string {
  const m = err.message.replace(/ \[guided-lanes:v1 [^\]]*\]$/, "")
  const head = `${err.code} in bundle "${err.bundle}"${err.at ? ` at ${err.at}` : ""}: `
  const body = m.startsWith(head) ? m.slice(head.length) : m
  const tail = `. Fix: ${err.fix}`
  return body.endsWith(tail) ? body.slice(0, -tail.length) : body
}

/** The straight of `path` that a fit-check stretch lies on: the one most nearly along it and nearest its middle. */
function straightOf(path: Pt[], from: Pt, to: Pt): number | undefined {
  const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }
  const u = dir(from, to)
  let best: { k: number; d: number } | undefined
  for (let k = 0; k < path.length - 1; k++) {
    const a = path[k]!
    const b = path[k + 1]!
    if (dist(a, b) < 1e-9 || Math.abs(dot(dir(a, b), u)) < 0.99) continue
    const v = dir(a, b)
    const t = Math.max(0, Math.min(dist(a, b), dot(sub(mid, a), v)))
    const d = dist(mid, { x: a.x + v.x * t, y: a.y + v.y * t })
    if (!best || d < best.d) best = { k, d }
  }
  return best?.k
}

/**
 * Move straight `k` of a drawn path sideways by `s` (+ is left), every segment keeping its angle. shiftStraights
 * keeps the path's ends where they are, so a first or last straight would turn about its end: here its end
 * moves with it (the lanes start or end where they fit; snap still lands them on their pads).
 */
export function shiftStraight(path: GuidedPt[], k: number, s: number): GuidedPt[] | undefined {
  const moved = shiftStraights(path, new Map([[k, s]]))
  if (!moved) return undefined
  const u = dir(path[k]!, path[k + 1]!)
  const n = { x: -u.y, y: u.x }
  const out = [...moved]
  for (const i of [k === 0 ? 0 : -1, k + 1 === path.length - 1 ? path.length - 1 : -1]) if (i >= 0) out[i] = { ...path[i]!, x: path[i]!.x + n.x * s, y: path[i]!.y + n.y * s }
  const keeps = out.every((q, i) => i === 0 || (dist(out[i - 1]!, q) > 1e-3 && dot(dir(path[i - 1]!, path[i]!), dir(out[i - 1]!, q)) > 1 - 1e-9))
  return keeps ? out : undefined
}

/** What the phase knows about a failed bus beyond its guide, for its fixes. */
export interface FixContext {
  /** How many lines the bus has: a split of 2 lines leaves no sub-bus of 2 or more, so it isn't offered (D-030). */
  lines?: number
  /** Other buses whose copper is in this bus's way, and whether each was replayed from saved routes (D-031). */
  blockedBy?: BlockedBy[]
}

/**
 * A bus in a failed bus's way (D-031): whether it was replayed from saved routes, and the stretch of its copper in
 * the way (D-041), when the failed bus routed once every blocker was left out.
 */
export interface BlockedBy {
  bus: string
  saved: boolean
  stretch?: { layer: string; from: { x: number; y: number }; to: { x: number; y: number } }
}

/** The fixes for an error, given the bus's guide as configured. */
export function fixesFor(err: GuidedLanesError, guide: BundleInput, ctx: FixContext = {}): IssueFix[] {
  const fixes: IssueFix[] = []
  // BUNDLE_DOES_NOT_FIT's "make room" question: a split is one more way to make room, so it goes in there (D-036).
  let makeRoom: DesignFix | undefined
  const path = Array.isArray(guide.path) ? (guide.path as GuidedPt[]) : undefined
  // path: "auto" guessed a tap tree that didn't route: the guess is the designer's starting point (D-0xx), never
  // nothing. Where the refusal is the row's wiring order, the guess with the row rewired is the other way.
  if (err.guess) {
    const start: BundleInput = { ...guide, entry: "taps", path: err.guess.path, branches: err.guess.branches }
    const order = !!err.guessRewire || err.code === "SWAP_NO_ROOM" || err.code === "LANE_ORDER_MISMATCH"
    fixes.push({
      kind: "design",
      question: order ? "The guessed tree taps every pad with the row's pins free, but not as the row is wired. Rewire the row, or edit the guess?" : "The router guessed this tree, and it didn't route. Start from the guess and move what the refusal names?",
      options: [
        ...(order ? [{ label: "Rewire the row", consequence: "wire the row's pins in the order this guide delivers the lines (suggestPinOrder(board, guide) gives it), then route", guide: start }] : []),
        { label: "Start from the guess", consequence: "write the guessed trunk and branches into the source as the bus's guide, then move the branch the refusal names", guide: start },
      ],
    })
  }
  // Boxed in by a bus routed before it (D-031): saved copper doesn't move, so the cheapest fix is to route the two
  // again in one run, where they negotiate for the room. First, before any change to this bus's own guide.
  const saved = (ctx.blockedBy ?? []).filter((b) => b.saved).map((b) => b.bus)
  if (saved.length)
    fixes.push({
      kind: "mechanical",
      why: `route it together with ${saved.join(" and ")}, and first: their saved copper is in this bus's way; leave their saved routes out of the next run, so this bus routes before them and they plan round it (they may move)`,
      guide: { ...guide, before: [...new Set([...(guide.before ?? []), ...saved])] },
      together: saved,
    })
  // Or keep a blocker where it is and move its stretch in this bus's way to another layer (D-041; Alan's idea, 18 Dec):
  // known where this bus routed once every blocker was left out, so the stretch is exactly what it would cross.
  const moves = (ctx.blockedBy ?? []).filter((b) => b.stretch).slice(0, 3)
  if (moves.length) {
    const pt = (p: { x: number; y: number }) => `(${p.x.toFixed(2)}, ${p.y.toFixed(2)})`
    const other = (l: string) => (l === "top" ? "bottom" : l === "bottom" ? "top" : "another layer")
    fixes.push({
      kind: "design",
      question: `${moves.map((b) => b.bus).join(", ")} ${moves.length > 1 ? "run" : "runs"} across this bus's way. Re-route ${moves.length > 1 ? "them" : "it"} with this bus first, or move ${moves.length > 1 ? "one" : "it"} to another layer where it crosses?`,
      options: [
        ...(saved.length ? [{ label: "Route them together, this one first", consequence: `leave the saved routes of ${saved.join(", ")} out of the next run; this bus routes first and they plan round it (they may move)`, guide: { ...guide, before: [...new Set([...(guide.before ?? []), ...saved])] } }] : []),
        ...moves.map((b) => ({
          label: `Move ${b.bus} to ${other(b.stretch!.layer)} there`,
          consequence: `${b.bus}'s copper on ${b.stretch!.layer} from ${pt(b.stretch!.from)} to ${pt(b.stretch!.to)} is in this bus's way: give ${b.bus}'s guide a layer change before and after that stretch (via rows at both ends), so it passes under this bus, then route both again`,
        })),
      ],
    })
  }
  // Boxed in by a bus routed earlier in the same run: route this one first, and the other plans round it.
  const inRun = (ctx.blockedBy ?? []).filter((b) => !b.saved && !(guide.before ?? []).includes(b.bus)).map((b) => b.bus)
  if (inRun.length)
    fixes.push({
      kind: "mechanical",
      why: `route it before ${inRun.join(" and ")}: their copper, routed first, is in this bus's way; routed after it, they plan round it (they may move)`,
      guide: { ...guide, before: [...new Set([...(guide.before ?? []), ...inRun])] },
    })
  // A local fix the router worked out (brief D-019), on the drawn path that failed: the bus's, or its part's.
  const local = localFix(err, guide)
  if (local) fixes.push(local)
  // A stub that can't get past the row of pads in front of its own (a two-row part's far row, src/thread.ts could
  // thread no gap): dip under the near row where its pads are on one layer (farRow), else the fix is in the board.
  const row = err.refusal?.kind === "pad-row" ? err.refusal : undefined
  if (row) {
    const dip = !row.through && !guide.farRow ? { ...guide, farRow: true as const } : undefined
    if (dip) fixes.push({ kind: "mechanical", why: "dip the far row's lanes under the near row, each coming up through an escape via beside its pad (farRow)", guide: dip })
    fixes.push({
      kind: "design",
      question: `Pad ${row.behind} sits behind another row of pads (${row.pad} is in the way) and its lane can't get past ${row.through ? "between them (through-hole pins: no layer passes under)" : "them"}. How should the bus reach that row?`,
      options: [
        ...(dip ? [{ label: "Dip under the near row", consequence: "farRow: the far row's lanes change layer just before the part, pass under the near row and come up through escape vias", guide: dip }] : []),
        { label: "Fan out first (breakout)", consequence: "a <breakout> before this phase takes the far row's pins out past the near row, and the bus starts at its exits" },
        { label: "Reassign pins to the near row", consequence: "connect the bus to the row facing the guide, in lane order (where the part lets you choose); then every lane leaves its pad straight" },
        { label: "Reach the part from the other side", consequence: "bring the guide in on the side this row faces, so it is the near row (a drawn path; the planner picks its side by the other end)" },
      ],
    })
  }
  switch (err.code) {
    case "BUNDLE_DOES_NOT_FIT": {
      const spot = err.fit
      if (spot?.shift !== undefined && path && spot.line === "path") {
        const k = straightOf(path, spot.from, spot.to)
        const moved = k !== undefined ? shiftStraight(path, k, spot.shift) : undefined
        // A straight that ends at both pads (a two-point guide) can't move: shiftStraights keeps the ends, so the
        // "fix" would be the same guide. A mechanical fix must change something.
        const same = moved?.every((q, i) => Math.hypot(q.x - path[i]!.x, q.y - path[i]!.y) < 1e-6)
        if (moved && !same)
          fixes.push({ kind: "mechanical", why: `move the guide's straight ${k} by ${spot.shift.toFixed(2)} mm (+ is left, looking along the guide), where the lanes fit`, guide: { ...guide, path: moved } })
      }
      if (guide.around === false) fixes.push({ kind: "mechanical", why: "let the router go round what's in the way (around), and return the guide it used", guide: { ...guide, around: true } })
      // path "auto" found no corridor for the whole bus: half the lanes on each layer need half the room (D-034).
      // Not when the pads themselves leave no room: the ends run at full width either way.
      const twoLayers: [string, string] = [guide.layer ?? "top", (guide.layer ?? "top") === "bottom" ? "top" : "bottom"]
      if (guide.path === "auto" && !guide.layers && !/leave the .*pads/.test(err.message) && !(ctx.lines !== undefined && ctx.lines < 4))
        fixes.push({ kind: "mechanical", why: "plan the bus on two layers, half the lanes on each, where half its width fits (layers)", guide: { ...guide, layers: twoLayers } })
      makeRoom = {
        kind: "design",
        question: "The lanes don't fit beside this stretch. How should the bus make room?",
        options: [
          { label: "Draw the guide where there is room", consequence: "the bus takes another way past what's in the way" },
          { label: "Narrow the bus", consequence: "a smaller pitch or fewer lanes on this guide (the rest as another bus)" },
          { label: "Split it across two layers", consequence: "half the lanes on another layer along the same guide (`layers`)", ...(path ? { guide: { ...guide, layers: twoLayers } } : {}) },
          { label: "Move what's in the way", consequence: `move ${spot?.blockers.slice(0, 3).join(", ") || "the blocking part"} on the board` },
        ],
      }
      fixes.push(makeRoom)
      break
    }
    case "AMBIGUOUS_PAD_EXIT":
      // A round pad in a grid (a BGA ball) has no way out between its neighbours: a breakout is the answer, so
      // it comes first, and nothing here is mechanical (no sub-bus leaves a ball either).
      if (err.roundPad) {
        fixes.push({
          kind: "design",
          question: "A round pad in a grid (a BGA ball) has no way out between its neighbours. How should the bus reach its pins?",
          options: [
            { label: "Fan out first (breakout)", consequence: "a <breakout> before this phase (a dogbone for a BGA) takes each ball to a via or an exit at the edge, and the bus starts at its exits" },
            { label: "Reassign pins to the outer rows", consequence: "connect the bus to balls on the outer rows, next to each other, in lane order (where the part lets you choose); then the lanes may connect directly" },
          ],
        })
        break
      }
      fixes.push({
        kind: "design",
        question: "A pad can't be left in one clear direction (pins on more than one side, or on a corner). How should the bus reach its pins?",
        options: [
          { label: "Reassign pins to one side", consequence: "connect the bus to pins on one side of the part, next to each other, in lane order (where the part lets you choose, as an MCU's pin mux does); then the lanes connect directly" },
          { label: "Fan out first (breakout)", consequence: "a <breakout> before this phase fans the pins out to one edge, and the bus starts at its exits" },
          // A planned guide plans direct entries only, so the fanout entry needs a drawn path (no guide to offer).
          guide.path === "auto"
            ? { label: "Start from given points", consequence: "entry: \"fanout\" starts each lane at its point as given (after a fanout), on a drawn path: the planner plans direct entries only" }
            : { label: "Start from given points", consequence: "entry: \"fanout\" starts each lane at its point as given (after a fanout)", guide: { ...guide, entry: "fanout" } },
        ],
      })
      break
    case "TREE_NO_ROUTE":
      if (err.hint?.suggestMaxUncoupled)
        fixes.push({ kind: "mechanical", why: `give the taps more room to reach the guide (maxUncoupled ${err.hint.suggestMaxUncoupled})`, guide: { ...guide, maxUncoupled: err.hint.suggestMaxUncoupled } })
      break
    case "UNCOUPLED_TOO_LONG":
      // Longer stubs are a signal-integrity call, so it's the designer's: a question, with the exact limit one tap away.
      if (err.needUncoupled !== undefined) {
        const mm = `${Math.ceil(err.needUncoupled * 2 - 1e-6) / 2}mm`
        fixes.push({
          kind: "design",
          question: `A lane's stub runs ${err.needUncoupled.toFixed(2)} mm before it joins the bus, over the ${guide.maxUncoupled ?? "default"} limit. Allow longer stubs, or bring the guide closer?`,
          options: [
            { label: `Allow ${mm} stubs`, consequence: `maxUncoupled: "${mm}" on this bus: the lanes run apart that far before they join`, guide: { ...guide, maxUncoupled: mm } },
            { label: "Bring the guide closer to the pads", consequence: "end the guide nearer the pads (or start it between pad groups), so every stub is shorter" },
          ],
        })
      }
      break
    case "SEGMENT_TOO_SHORT":
      if (guide.snap === false) fixes.push({ kind: "mechanical", why: "let the router shift the guide's ends onto the pads (snap)", guide: { ...guide, snap: true } })
      break
    case "LANE_ORDER_MISMATCH":
      if (err.laneOrder) break
      fixes.push({
        kind: "design",
        question: "The far end is wired in another order than the lanes arrive in. Rewire, or cross the lanes?",
        options: [
          { label: "Rewire the far end", consequence: "wire the far end in the order the lanes arrive (suggestPinOrder gives it); no vias" },
          ...(guide.swaps === "off" ? [{ label: "Swap lanes on the way", consequence: "the lanes cross under on another layer in swap blocks (vias on every crossing lane)", guide: { ...guide, swaps: "auto" as const } }] : []),
        ],
      })
      break
    case "OBSTACLE_COLLISION":
      if (guide.around === false && path) fixes.push({ kind: "mechanical", why: "let the router go round what's in the way (around), and return the guide it used", guide: { ...guide, around: true } })
      break
  }
  let splitQuestion = false
  // Ends wired in different orders (D-033): whatever the refusal, lanes that must cross are the designer's to sort out.
  const order = err.laneOrder && err.laneOrder.crossings > 0 ? (orderQuestion(err.laneOrder, guide) as DesignFix) : undefined
  if (order) fixes.push(order)
  // Sub-buses are opt-in (brief D-011): offer them where they might route what the whole bus couldn't. Not for a
  // drawn guide's SEGMENT_TOO_SHORT: the short segment is in the guide itself, and every sub-bus inherits it (brief
  // D-018: on the designer benchmark and srj12-007 that fix never routed).
  // Nor at a round pad that states no exit (a BGA ball): no sub-bus can leave it either, the ball needs a breakout.
  // Nor at a pad behind another row of pads: every sub-bus has the same row in its way.
  // Nor for a bus of 2 lines: its only split is two lone lines, which isn't a bus (D-030).
  if (splitMayHelp(guide as BundleConfig, err.code) && !(path && err.code === "SEGMENT_TOO_SHORT") && !(err.code === "AMBIGUOUS_PAD_EXIT" && err.roundPad) && !row && !(ctx.lines !== undefined && ctx.lines < 3))
    splitQuestion = true
  // Sub-buses were allowed and didn't route it either: what's left is the designer's (D-030). Lone lines each taking
  // their own way are the autorouter's job, not a split of this bus.
  if (guide.around === "split" && !guide.parts)
    fixes.push({
      kind: "design",
      question: "Not even sub-buses of 2 or more neighbouring lines could be routed. How should this bus go?",
      options: [
        { label: "Draw a guide", consequence: "draw the way the bus should take (or route it together with the buses beside it)" },
        { label: "Leave it to the autorouter", consequence: "take the bus out of this phase's bundles; with unguided: \"pass\" its lines go to the autorouter after this phase" },
      ],
    })
  // A split changes the bus's shape (sub-buses on their own ways, more vias, slower), so it is the designer's call
  // (D-036): a question whose first option is the guide with `around: "split"`, never a fix the loop takes alone.
  // One question per issue where it can: where the error already asks how to make room, sub-buses are its first option (the ladder, D-018: sub-buses
  // before redrawing), and leaving the bus to the autorouter its last; elsewhere it is a question of its own, after
  // the error's own questions, which name the exact change for that code.
  const splitOption: DesignOption = {
    label: "Split it into sub-buses",
    consequence: 'around: "split": the router picks 2 or 3 sub-buses of neighbouring lines, each on its own way; the bus\'s shape changes, it takes more vias and the run is slower',
    guide: { ...guide, around: "split" },
  }
  const autorouterOption: DesignOption = { label: "Leave it to the autorouter", consequence: 'take the bus out of this phase\'s bundles; with unguided: "pass" its lines go to the autorouter after this phase' }
  // The lane-order question (D-033) already ends with the autorouter: the split (by pad groups) goes just before it.
  if (splitQuestion && makeRoom) makeRoom.options = [splitOption, ...makeRoom.options, autorouterOption]
  else if (splitQuestion && order) order.options = [...order.options.slice(0, -1), splitOption, ...order.options.slice(-1)]
  else if (splitQuestion) {
    fixes.push({
      kind: "design",
      question: "The bus can't be routed as one. Split it into sub-buses of neighbouring lines?",
      options: [splitOption, { label: "Keep it one bus", consequence: "draw a guide with room for the whole bus, or move what's in its way, and route again" }, autorouterOption],
    })
  }
  // Every error keeps its one-line fix as a design choice, so no issue is left without one.
  if (!fixes.some((f) => f.kind === "design")) fixes.push({ kind: "design", question: `How do you want to fix ${err.code}?`, options: [{ label: ERROR_CODES[err.code] }] })
  // The ladder (brief D-018): a drawn guide that fails may try the planner's guide instead. A drawn guide is the
  // user's intent (D-001), so this is a design option for the user, never a mechanical fix the loop takes alone.
  if (path && splitMayHelp({ ...(guide as BundleConfig), path: "auto" } as never, err.code))
    fixes.push({
      kind: "design",
      question: "The drawn guide can't be routed. Keep drawing, or let the planner suggest one?",
      options: [
        { label: "Change the drawn guide", consequence: "edit the path as this error says, and route again" },
        { label: "Let the planner plan it", consequence: 'path: "auto" plans a corridor between the ends; if it is refused too, its fixes offer sub-buses', guide: { ...guide, path: "auto" } },
      ],
    })
  return fixes
}

/** The part a bus-in-parts error is about (its bundle is labelled `BUS/n`), counted from 1. */
const partOf = (err: GuidedLanesError, guide: BundleInput): number | undefined => {
  const m = /\/(\d+)$/.exec(err.bundle)
  const k = m ? Number(m[1]) : undefined
  return k !== undefined && Array.isArray(guide.parts) && guide.parts[k - 1] ? k : undefined
}

/** The router's local fix for a drawn guide as a whole replacement guide, if it made one that applies. */
function localFix(err: GuidedLanesError, guide: BundleInput): IssueFix | undefined {
  if (guide.branches || guide.tree) return undefined
  const k = partOf(err, guide)
  const drawn = k !== undefined ? guide.parts![k - 1]!.path : guide.path
  if (!Array.isArray(drawn)) return undefined
  const edit = editFor(err, drawn as GuidedPt[])
  const moved = edit && applyEdit(drawn as GuidedPt[], edit)
  if (!edit || !moved) return undefined
  const next = k !== undefined ? { ...guide, parts: guide.parts!.map((p, i) => (i === k - 1 ? { ...p, path: moved } : p)) } : { ...guide, path: moved }
  return { kind: "mechanical", why: k !== undefined ? `part ${k}: ${edit.why}` : edit.why, guide: next }
}

/** An error as an issue (not yet numbered). */
export function errorIssue(err: Error, bus: string, guide?: BundleInput, ctx: FixContext = {}): Omit<LaneIssue, "id"> {
  if (!(err instanceof GuidedLanesError)) return { severity: "error", code: "INTERNAL", bus, what: err.message, fixes: [] }
  // A part of a bus (a bus in parts, or the router's own sub-buses) is named in `at`, so the fix goes to the right part.
  const part = err.bundle.startsWith(`${bus}/`) ? err.bundle.slice(bus.length + 1) : undefined
  const at = [part !== undefined && `part ${part}`, err.at].filter(Boolean).join(", ")
  const by = ctx.blockedBy?.length ? `; in its way: ${ctx.blockedBy.map((b) => `${b.bus}'s copper${b.saved ? " (saved)" : ""}`).join(", ")}` : ""
  return { severity: "error", code: err.code, bus, ...(at ? { at } : {}), what: detailOf(err) + by, fixes: guide ? fixesFor(err, guide, ctx) : [] }
}

/** A split's share of lines kept together, in words (D-030). */
function togetherNote(a: NonNullable<BundleReport["around"]>): string {
  if (a.kind !== "split" || a.together === undefined) return ""
  if (a.together >= 1) return "; every line stays in a sub-bus of 2 or more"
  return `; ${Math.round(a.together * 100)}% of its lines stay in sub-buses of 2 or more, the rest each run on their own`
}

/** The warnings and notes on a routed bundle (not yet numbered). `guide` is the guide it was routed on. */
export function routedIssues(r: BundleReport, bus: string, guide: BundleInput | undefined): Omit<LaneIssue, "id">[] {
  const out: Omit<LaneIssue, "id">[] = []
  const accept = (why: string): IssueFix[] => (guide ? [{ kind: "mechanical", why, guide }] : [])
  // A bus in parts reports `around` on each part; the issue is the bus's, once.
  if (r.around && r.around.part === 1) {
    const code = r.around.kind === "detour" ? "AROUND_DETOUR" : r.around.kind === "fork" ? "AROUND_FORK" : "AROUND_SPLIT"
    out.push({
      severity: "warning",
      code,
      bus,
      what: `${WARNING_CODES[code]} (${r.around.parts} part(s)): ${r.around.why}${togetherNote(r.around)}`,
      fixes: [
        ...accept("accept the way round as drawn: write the guide it was routed on into the source"),
        { kind: "design", question: "The bus went round something. Keep that, or make room for it as drawn?", options: [{ label: "Keep the way round", guide }, { label: "Make room on the board", consequence: "move what's in the way, then route as drawn (around: false refuses instead)" }] },
      ],
    })
  }
  if (r.snapped && (r.snapped.start || r.snapped.end))
    out.push({ severity: "info", code: "SNAPPED", bus, what: `the guide's start moved ${r.snapped.start} mm and its end ${r.snapped.end} mm sideways onto the pads`, fixes: accept("write the snapped guide into the source") })
  if (r.shallowJogs?.length) {
    const list = r.shallowJogs.length > 4 ? `${r.shallowJogs.slice(0, 4).join(", ")} and ${r.shallowJogs.length - 4} more` : r.shallowJogs.join(", ")
    out.push({ severity: "info", code: "SHALLOW_JOGS", bus, what: `${WARNING_CODES.SHALLOW_JOGS}: a 45° jog would be under the minimum segment, so these join at a shallower angle, the minimum long: ${list}. For 45° jogs everywhere, set the bus's pitch (pcbTraceSpacing) to its pads' pitch`, fixes: [] })
  }
  if (r.slid)
    out.push({ severity: "info", code: "SLID", bus, what: `pads beside the trunk sat inside the band, so the trunk was routed ${Math.abs(r.slid.by)} mm to the ${r.slid.by > 0 ? "left" : "right"} of the drawn line, back onto it by one 45° jog before its end`, fixes: accept("write the slid guide into the source") })
  if (r.relax?.kept === "stage1" && r.relax.backedOff)
    out.push({ severity: "info", code: "RELAX_KEPT_STAGE1", bus, what: `relaxing didn't give a better route (${r.relax.reason ?? "no reason given"}); the guide was kept as routed`, fixes: [] })
  if (r.savedMiss)
    out.push({ severity: "info", code: r.savedMiss.code, bus, what: `${WARNING_CODES[r.savedMiss.code]}: ${r.savedMiss.why}`, fixes: [] })
  for (const w of r.warnings) {
    const code = /reference plane/.test(w) ? "PLANE_GAP" : /^crosstalk:/.test(w) ? "CROSSTALK" : "NOTE"
    out.push({ severity: "warning", code, bus, what: w, fixes: [] })
  }
  return out
}

/**
 * The design question for a bus whose ends are wired in different orders (brief D-033): rewire one end so no lane
 * crosses, flip a part when one end is (nearly) the mirror image of the other, cross the lanes in swap blocks where
 * swaps are off, or leave the bus to the autorouter.
 */
function orderQuestion(o: LaneOrder, guide: BundleInput): IssueFix {
  const [a, b] = o.parts
  const far = b ?? "the far end"
  const flip = a ?? "the start's part"
  const short = (pins: string[]) => (pins.length > 6 ? `${pins.slice(0, 3).join(", ")}, …, ${pins.at(-1)}` : pins.join(", "))
  const flipped = o.pairs - o.crossings
  return {
    kind: "design",
    question: `The two ends are wired in different orders: ${orderWords(o)}. Rewire, flip a part, or leave it?`,
    options: [
      { label: `Rewire ${far}`.slice(0, 40), consequence: `wire ${far}'s pins ${short(o.end)} (left to right as the lanes arrive) to ${short(o.wireEnd)}: no lane crosses, no vias` },
      ...(flipped * 4 <= o.crossings ? [{ label: `Flip ${flip} to the other side`.slice(0, 40), consequence: `mounting ${flip} on the other side mirrors its pins: ${flipped ? `${flipped} pair(s)` : "no lanes"} cross instead of ${o.crossings}` }] : []),
      ...(guide.swaps === "off" ? [{ label: "Swap lanes on the way", consequence: "the lanes cross under on another layer in swap blocks (vias on every crossing lane)", guide: { ...guide, swaps: "auto" as const } }] : []),
      { label: "Leave it to the autorouter", consequence: 'take the bus out of this phase\'s bundles; with unguided: "pass" its lines go to the autorouter after this phase' },
    ],
  }
}

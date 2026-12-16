import { GuidedLanesError, type Refusal } from "./errors"
import { add, dedupe, dir, dist, dot, isMultipleOf45, mul, sub, pointSegDist, removeCollinear, turnDeg, type Pt } from "./geometry"
import { bundleLabel } from "./bundle"
import { planBundle } from "./router"
import type { TreePlan } from "./tree"
import type { BundleConfig, SimpleRouteJsonInput, TreeOptions } from "./types"
import { solveGuidedLanes } from "./index"

export interface SuggestOptions {
  /** Grid the suggested points are snapped to, in mm. Default 0.5; 0 turns snapping off. */
  snap?: number
}

export interface SuggestedGuides {
  /** The trunk: ends at the bundle's own path end, arriving along its last straight. */
  path: Pt[]
  /** Each ends on the trunk or on another branch. */
  branches: Pt[][]
  /** The guides planner's plan for these guides (its `order` is the order they deliver the lanes in). Absent for direct entry. */
  plan?: TreePlan
  /** Direct entry: the layer the guide starts on (pass it as the bundle's `layer` with the path). */
  layer?: string
  /** How tidy the suggestion is ("snapped", "merged": collinear points merged but not snapped, "raw": the search tree as found), and anything the designer should know. */
  tidy: "snapped" | "merged" | "raw"
  notes: string[]
}

/**
 * Direct entry at both ends: the guide `path: "auto"` plans (src/autopath.ts), validated by routing the bundle on
 * it alone (other connections are left unrouted). Its refusal is thrown when no plan routes. Not snapped: the
 * planner's ends sit exactly in front of the pads.
 */
function suggestDirect(srj: SimpleRouteJsonInput, cfg: BundleConfig): SuggestedGuides {
  const { autoPath: _auto, path: _path, layer: _layer, ...rest } = cfg
  const { report } = solveGuidedLanes(srj, { bundles: [{ ...rest, path: "auto" }], unguided: "pass" })
  const planned = report.bundles[0]!.autoPath!
  const notes = (planned.tries ?? []).map((t) => `refused first: ${t}`)
  return { path: planned.path, branches: [], layer: planned.layer, tidy: "raw", notes }
}

const treeOpts = (cfg: BundleConfig): TreeOptions => (typeof cfg.tree === "object" ? cfg.tree : {})

/** How far past its first pad a leaf guide starts (mm), so the pad's tap isn't at the very tip. */
const TIP = 1
/** How far beside a line's own run its helper guide goes (mm): room for the pad, its exit and its jog. */
const BESIDE = 2.5

/**
 * Propose a guide tree (`path` + `branches`) for a tap bundle, to start a drawing from:
 * 1. Draft: the search planner's tree (pins "free" unless `tree.pins` is set).
 * 2. Tidy: leaf tips extended a little past their pads, coordinates snapped to `snap` (the path's end
 *    point stays exact, so its last straight is kept), duplicate and collinear points merged.
 * 3. Validate: plan it with the guides planner (same `maxUncoupled` and tree options). A line the guides
 *    planner can't seat, typically one whose search route ran alone from its pad straight into the tree,
 *    gets a guide of its own beside that run, and it is planned again.
 * If the snapped tree never routes, the unsnapped one is tried, then the raw search tree; if none
 * does, TREE_NO_ROUTE says why.
 */
export function suggestGuides(srj: SimpleRouteJsonInput, cfg: BundleConfig, index = 0, opts: SuggestOptions = {}): SuggestedGuides {
  if ((cfg.entry ?? "direct") === "direct" && !cfg.tree && !cfg.branches?.length) return suggestDirect(srj, cfg)
  const label = bundleLabel(cfg, index)
  if (cfg.vias === "auto") throw new GuidedLanesError("CONFIG_INVALID", label, 'suggestGuides can\'t suggest guides for vias: "auto": the guides planner places no vias')
  const pins = treeOpts(cfg).pins
  const draft = planBundle(srj, { ...cfg, tree: { ...treeOpts(cfg), planner: "search", pins: pins ?? "free" } }, index)
  const end = draft.path.at(-1)!
  const raw = [draft.path, ...draft.branches]
  const snap = opts.snap ?? 0.5
  const levels: [SuggestedGuides["tidy"], (lines: Pt[][]) => Pt[][]][] = [
    ...(snap > 0 ? [["snapped", (l: Pt[][]) => tidy(l.map(extendTip), end, snap)] as [SuggestedGuides["tidy"], (lines: Pt[][]) => Pt[][]]] : []),
    ["merged", (l) => tidy(l.map(extendTip), end, 0)],
    ["raw", (l) => l],
  ]
  const step = snap > 0 ? snap : 0.5
  const errors: string[] = []
  for (const [kind, make] of levels) {
    // The draft's lines, which the repairs below change; the tidy version is made from them each time.
    const src = raw.map((l) => l.map((q) => ({ ...q })))
    const helped = new Set<string>()
    const nudged = new Map<string, number>()
    for (let repairs = 0; ; repairs++) {
      const lines = make(src)
      const [path, ...branches] = lines
      const why = checkLines(lines)
      if (why) {
        errors.push(`${kind}: ${why}`)
        break
      }
      let plan: TreePlan
      try {
        plan = planBundle(srj, { ...cfg, path, branches, tree: { ...treeOpts(cfg), planner: "guides" } }, index)
      } catch (e) {
        if (!(e instanceof GuidedLanesError)) throw e
        if (repairs < 4 * srj.connections.length + 8) {
          // A lane too near a pad, or a pad too near its straight: move the straight one grid step away from the pad.
          if (nudge(srj, src, e.refusal ?? e.stage1?.refusal, step, nudged)) continue
          // A line with no straight to tap: a guide of its own beside its search route.
          const extra = e.code === "TREE_NO_ROUTE" && e.at && !helped.has(e.at) ? besideGuide(srj, draft, e.at, end) : undefined
          if (extra) {
            helped.add(e.at!)
            src.push(extra)
            continue
          }
        }
        errors.push(`${kind}: ${e.message}`)
        break
      }
      // Pins set "fixed": the guides must deliver the lanes in the pins' order.
      if (pins === "fixed" && plan.slots && plan.order.join() !== plan.slots.join()) {
        errors.push(`${kind}: the guides deliver the lanes in another order than the pins are wired`)
        break
      }
      const notes = errors.map((e) => `not ${e}`)
      if (helped.size) notes.push(`guides of their own added beside the search routes of ${[...helped].join(", ")}`)
      if (nudged.size) notes.push(`${[...nudged.values()].reduce((a, b) => a + b, 0)} nudge(s) of ${step} mm moving a straight away from a pad`)
      if (pins !== "fixed" && plan.slots && plan.order.join() !== plan.slots.join())
        notes.push('the lanes arrive in plan.order, not in the end pins\' order: wire plan.order[i] to the pin plan.slots[i] is on now, or set tree.pins "fixed"')
      return { path: path!, branches, plan, tidy: kind, notes }
    }
  }
  throw new GuidedLanesError("TREE_NO_ROUTE", label, `no suggested guide tree routes with the guides planner (${errors.join("; ")})`)
}

/**
 * Stage 1 refused a lane for a pad (the error's `refusal` says which): a lane passing too close to a pad, or a pad
 * too close to the straight it taps. Move that guide straight `step` mm away from the pad, with the ends
 * of branches that sit on it. At most three times per straight; never the trunk's last straight. False
 * if there is no such refusal, or nothing to move.
 */
function nudge(srj: SimpleRouteJsonInput, lines: Pt[][], refusal: Refusal | undefined, step: number, nudged: Map<string, number>): boolean {
  if (!refusal) return false
  const pad = srj.obstacles.find((o) => o.circuitJsonMetadata?.pcb_port_id === refusal.pad)?.center
  if (!pad) return false
  // Too near a pad: the straight parallel to the lane and nearest it. A tap too short: the straight nearest the pad.
  const lane = refusal.kind === "near-pad" ? refusal.lane : undefined
  const ref = lane ? mul(add(lane[0], lane[1]), 0.5) : pad
  let best: { li: number; i: number; d: number } | undefined
  lines.forEach((l, li) =>
    l.forEach((C, i) => {
      const D = l[i + 1]
      if (!D || (li === 0 && i === l.length - 2)) return
      if (lane && (dist(lane[0], lane[1]) < 1e-6 || Math.abs(Math.abs(dot(dir(C, D), dir(lane[0], lane[1]))) - 1) > 1e-6)) return
      const d = pointSegDist(ref, C, D)
      if (!best || d < best.d) best = { li, i, d }
    }),
  )
  if (!best) return false
  const { li, i } = best
  const key = `${li}|${i}`
  if ((nudged.get(key) ?? 0) >= 3) return false
  nudged.set(key, (nudged.get(key) ?? 0) + 1)
  const [C, D] = [lines[li]![i]!, lines[li]![i + 1]!]
  const u = dir(C, D)
  const across = { x: -u.y, y: u.x }
  const delta = mul(across, Math.sign(dot(sub(lane ? ref : C, pad), across)) * step)
  lines.forEach((l, lj) => {
    if (lj !== li && pointSegDist(l.at(-1)!, C, D) < 1e-6) l[l.length - 1] = add(l.at(-1)!, delta)
  })
  lines[li]![i] = add(C, delta)
  lines[li]![i + 1] = add(D, delta)
  return true
}

/** A line's first point moved TIP further out along its first straight. */
const extendTip = (l: Pt[]): Pt[] => [add(l[0]!, mul(dir(l[1]!, l[0]!), TIP)), ...l.slice(1)]

/**
 * A guide of a line's own, for a line whose search route runs alone from its pad straight to the tree:
 * the same run moved BESIDE mm along the straight it joins (downstream if there's room), so the pad
 * can tap it square. Undefined if the line's route isn't one straight run.
 */
function besideGuide(srj: SimpleRouteJsonInput, draft: TreePlan, key: string, end: Pt): Pt[] | undefined {
  const F = draft.tapPoints[key]
  const pts = srj.connections.find((c) => c.name === key)?.pointsToConnect
  if (!F || !pts?.length || draft.approach?.[key]?.length) return undefined
  const P = pts.reduce((m, q) => (dist(q, end) > dist(m, end) ? q : m))
  if (dist(P, F) < 1e-6 || (Math.abs(P.x - F.x) > 1e-6 && Math.abs(P.y - F.y) > 1e-6)) return undefined
  const leg = dir(P, F)
  for (const l of [draft.path, ...draft.branches])
    for (let i = 1; i < l.length; i++) {
      const [C, D] = [l[i - 1]!, l[i]!]
      const u = dir(C, D)
      if (pointSegDist(F, C, D) > 1e-6 || Math.abs(dot(u, leg)) > 1e-6) continue
      const shift = dist(F, D) >= BESIDE + 1 ? BESIDE : dist(C, F) >= BESIDE + 1 ? -BESIDE : 0
      if (shift) return [add({ x: P.x, y: P.y }, mul(u, shift)), add(F, mul(u, shift))]
    }
  return undefined
}

/**
 * Tidy a tree: snap every coordinate to the grid (keeping the end point exact, so the last straight
 * stays where it is), merge duplicate and collinear points, drop spikes and branches that shrink to a
 * point. Snapping is per coordinate and monotone, so axis-aligned runs stay axis-aligned and a branch
 * that ended on its parent still does. Lines with a diagonal run are not snapped.
 */
export function tidy(lines: Pt[][], end: Pt, grid: number): Pt[][] {
  const axisAligned = lines.every((l) => l.every((a, i) => i === 0 || Math.abs(a.x - l[i - 1]!.x) < 1e-9 || Math.abs(a.y - l[i - 1]!.y) < 1e-9))
  const s = (v: number, keep: number) => (grid > 0 && axisAligned && Math.abs(v - keep) > 1e-9 ? Math.round(v / grid) * grid + 0 : v)
  return lines
    .map((l) => clean(l.map((q) => ({ x: s(q.x, end.x), y: s(q.y, end.y) }))))
    .filter((l, i) => i === 0 || l.length >= 2)
}

/** Dedupe, merge collinear points and drop 180° spikes until nothing changes. */
function clean(pts: Pt[]): Pt[] {
  let out = removeCollinear(dedupe(pts))
  for (;;) {
    const i = out.findIndex((q, k) => k > 0 && k < out.length - 1 && Math.abs(turnDeg(dir(out[k - 1]!, q), dir(q, out[k + 1]!))) > 179)
    if (i < 0) return out
    out = removeCollinear(dedupe(out.filter((_, k) => k !== i)))
  }
}

/** Why the guides planner would refuse these lines outright, if it would: angles, turns, branch ends. */
function checkLines(lines: Pt[][]): string | undefined {
  for (const l of lines) {
    if (l.length < 2) return "a line shrank to a point"
    for (let i = 1; i < l.length; i++) {
      if (!isMultipleOf45(dir(l[i - 1]!, l[i]!))) return "a run is not at a multiple of 45°"
      if (i < l.length - 1 && Math.abs(turnDeg(dir(l[i - 1]!, l[i]!), dir(l[i]!, l[i + 1]!))) > 90 + 1e-6) return "a turn is sharper than 90°"
    }
  }
  const on = (q: Pt, l: Pt[]) => l.some((a, i) => i > 0 && pointSegDist(q, l[i - 1]!, a) < 1e-6)
  for (let i = 1; i < lines.length; i++) if (!lines.some((l, j) => j !== i && on(lines[i]!.at(-1)!, l))) return `branch ${i - 1} doesn't end on the tree`
  return undefined
}

const num = (v: number) => String(Math.round(v * 1000) / 1000 + 0)
const ptText = (q: Pt & { layer?: string }) => `{ x: ${num(q.x)}, y: ${num(q.y)}${q.layer ? `, layer: ${JSON.stringify(q.layer)}` : ""} }`

/** The guides as TypeScript to paste into a bundle config: `path: [...],` and `branches: [...],`, numbers rounded to µm. */
export function formatGuides(g: { path: Pt[]; branches: Pt[][] }): string {
  const line = (l: Pt[]) => `[${l.map(ptText).join(", ")}]`
  return [`path: ${line(g.path)},`, "branches: [", ...g.branches.map((b) => `  ${line(b)},`), "],"].join("\n")
}


import { combPlans } from "./comb"
import { count } from "./perf"
import { joinNet, type JoinGoal, type JoinWorld } from "./joins"
import {
  type Pt,
  type RectShape,
  EPS,
  TAN_22_5,
  add,
  angleDeg,
  dir,
  dist,
  dot,
  isMultipleOf45,
  len,
  lineIntersection,
  pointSegDist,
  cross,
  mul,
  perpLeft,
  pointInShape,
  polylineLength,
  removeCollinear,
  removeSlivers,
  rotate,
  segSegDist,
  segShapeDist,
  snap45,
  sub,
  turnDeg,
  arcCorners,
  norm,
  isArcChord,
  type CornerArc,
} from "./geometry"
import { GuidedLanesError, type GuidedLanesErrorCode } from "./errors"
import { SNAP_TRIES, shiftEnd, shortJogs, snapCandidates } from "./snap"
import { movesOf } from "./local-fix"
import { parseLength } from "./units"
import { LayerIndex, obstacleIndex, segBox, traceIndex, type Box, type TraceSeg } from "./spatial"
import { edgeClearance, outlineBox } from "./rules"
import { countBends, detourCell, freePathLength, groupedShare } from "./metrics"
import { SLIDE_DEPTH, SLIDE_TRIES, slideable, slideTrunk, type SlidePad } from "./slide"
import { along, laneLayers, locateTap, nodeOrders, splitChains, treeParents } from "./order"
import { defaultViaRow, type ViaRowFn } from "./split"
import { diagnoseNoRoute } from "./diagnose"
import { crossingExits, exitViaPlace, fanoutLayerChanges, type ExitViaPlace } from "./fanout"
import { TREE_SEEDS, TREE_SEEDS_FIXED, planTree, TreePlanError, type TreeLayers, type TreePlan, type TreeStart } from "./tree"
import { stageConfig, type StagePlan } from "./stage-plan"
import { viaBarrelLength, type Stackup } from "./stackup"
import { defaultDelayPerMm, laneDelay, parseTime, type DelayPerMmFn } from "./delay"
import { tuneStubs, type TuneEnd, type TuneLane, type TuneResult } from "./tune"
import { planZones, spliceZone, zoneStraights, zoneToWorld, type ZonePlan, type ZoneStraight } from "./meander"
import { checkZoneFit, type FitSpot } from "./fit"
import { bendSkews, estimateLine } from "./skew"
import { guardNetOf, isGuard, stitchTrace, stitchVias } from "./guard"
import { taperCores, type TaperResult } from "./taper"
import { planTee } from "./tee"
import { cornerLeads, leadEnd, type CornerLead } from "./corner"
import { threadLeads } from "./thread"
import { copperLayers, layerChanges, placeViaRow, type LayerChange } from "./viarow"
import { placeSwaps } from "./swap-pass"
import { courtesyAreas, inArea, measureQuality } from "./quality"
import type {
  BundleConfig,
  GuidedPt,
  TreeOptions,
  TuneZoneConfig,
  BundleReport,
  LaneReport,
  SimpleRouteJsonInput,
  SrjConnection,
  SrjObstacle,
  SrjPoint,
  SrjTrace,
  SrjWire,
  ViaRowReport,
  SwapReport,
  PlanAttempt,
} from "./types"
import {
  BUMP_GAIN,
  BUMP_MAX_DISTANCE_FROM_BEND,
  type CopperSeg,
  DEFAULT_MAX_CHORD_ERROR,
  MAX_UNCOUPLED_LADDER,
  type Pad,
  type ResolvedBundle,
  type RoutedBundle,
  bundleLabel,
  centroid,
  defaultCornerLength,
  fail,
  fmt,
  isFanoutExit,
  laneOffset,
  minSegmentLength,
  netMatcher,
  obstacleShape,
  padHalfExtent,
  padRayExit,
  padsOf,
  pinLabel,
  resolveBundle,
} from "./bundle"
import { chamferPath, cleanPath, offsetPolyline, orderAtEnd } from "./path"
import { DRC_VIA_LENGTH, earlierLengths } from "./measure"
import { buildLineLayers } from "./line-layers"
import { placeViaRows } from "./via-rows"
export * from "./bundle"
export * from "./path"

/** Aim this fraction inside the skew limit, never at it. */
const SKEW_AIM = 0.5

interface LanePlan {
  conn: SrjConnection
  startPads: Pad[]
  endPads: Pad[]
  start: Pad
  end: Pad
}

interface Tap {
  /** Tree node the tap joins (0 = the trunk, i + 1 = branch i). */
  node: number
  /** The straight it joins, as drawn: its index in that node's line, and its two ends. */
  segA: Pt
  segB: Pt
  /** Segment index in the node's line, distance along it, and lateral offset (+ left). */
  k: number
  s: number
  lat: number
  /** Where the bundle-layer stub starts: the last via, or the pad. */
  T: Pt
  /** The vias from the pad to T, in order, and the layer of each run into them (pad → vias[0] first). */
  vias: Pt[]
  runLayers: string[]
  /** Waypoints on the bundle layer from the pad to T (T last); 90° corners are cut to 45°. */
  approach: Pt[]
  /** vias: "auto": a via on the lane itself, where the run from the pad crosses it; the run's layer. */
  autoVia?: string
  /** The layer the tap's line runs on where it joins (the bundle's, unless the tree changes layer before it). */
  layer?: string
  viaD: number
  viaHole: number
}

interface Stub {
  /** Pad centre → join point J on the lane line. */
  pts: Pt[]
  /** Distance of J along the lane line from the lane's end point, positive into the bundle. */
  j: number
  /** The same stub with its straight exit `extra` mm longer (stub tuning's room for meanders). */
  grow?: (extra: number) => Stub
  /** Its jog joins the lane at a shallower angle than 45°, the minimum segment long (D-040). */
  shallow?: boolean
}

/* ------------------------------------------------------------------ */
/* Step 7: entry and exit stubs                                        */
/* ------------------------------------------------------------------ */

/**
 * Direction a pad is left by: its long axis, else the normal of its pad row. The sign points along
 * the path (u, into the bundle); when the axis is square to the path, it points towards the path end.
 */
export function padExitDirection(pad: Pad, group: Pad[], u: Pt, towards: Pt, b: { label: string }, anyAngle = false, crowd?: Crowd): Pt {
  // A point that states its own exit (a two-row escape via, src/dualrow.ts) leaves that way.
  let e: Pt | undefined = (pad.point as { exitDirection?: Pt }).exitDirection
  const s = pad.shape
  // A round pad that states no exit (a BGA ball) has no way out that sub-buses could find: the fixes say so.
  const roundPad = !e && !!s?.circle
  const ambiguous = (why: string) => fail("AMBIGUOUS_PAD_EXIT", b, why, pad.label, roundPad ? { roundPad } : undefined)
  if (!e && s && !s.circle) {
    const long = Math.max(s.width, s.height)
    const short = Math.min(s.width, s.height)
    if (long / Math.max(short, EPS) >= 1.25) {
      const axis = rotate(s.width >= s.height ? { x: 1, y: 0 } : { x: 0, y: 1 }, s.rotation ?? 0)
      let t = dot(axis, u)
      if (Math.abs(t) < 0.1) t = dot(axis, sub(towards, pad.pos))
      if (Math.abs(t) < 1e-6) ambiguous("the pad's long axis runs along the path end, so neither end of the pad faces it")
      e = t > 0 ? axis : mul(axis, -1)
      // A pin on the far side of its chip from the path (a QFP side facing away) still leaves outwards: the end
      // of the pad that faces its own chip's other pins is no way out.
      if (crowd && crowd(pad, e, long / 2) >= 2 && crowd(pad, mul(e, -1), long / 2) === 0) e = mul(e, -1)
    }
  }
  if (!e && group.length >= 2) {
    const c = centroid(group.map((g) => g.pos))
    let xx = 0
    let yy = 0
    let xy = 0
    for (const g of group) {
      const d = sub(g.pos, c)
      xx += d.x * d.x
      yy += d.y * d.y
      xy += d.x * d.y
    }
    const tr = xx + yy
    const det = xx * yy - xy * xy
    const disc = Math.sqrt(Math.max(0, (tr * tr) / 4 - det))
    const l1 = tr / 2 + disc
    const l2 = tr / 2 - disc
    if (l1 < EPS || l2 / l1 > 0.5) ambiguous("square or round pads in a cluster with no clear row direction")
    const th = 0.5 * Math.atan2(2 * xy, xx - yy)
    const m = perpLeft({ x: Math.cos(th), y: Math.sin(th) })
    const tw = sub(towards, c)
    let t = dot(m, u)
    if (Math.abs(t) < 0.1) t = dot(m, tw) / Math.max(len(tw), EPS)
    if (Math.abs(t) < 0.1) ambiguous("the path leaves along the pad row, so no side of the row faces it")
    e = t > 0 ? m : mul(m, -1)
    // These pads have no long axis (round, or square), so they can be left in any direction: a row turned off
    // the 45° grid (a few pins of a 2-row header, say) leaves by the 45° direction nearest its normal.
    if (!anyAngle && !isMultipleOf45(e, 1)) e = snap45(e)
  }
  if (!e) {
    const tw = sub(towards, pad.pos)
    e = len(tw) < 1e-3 ? u : anyAngle ? norm(tw) : snap45(tw)
  }
  // With geometry: "any-angle", a pad turned off the 45° grid is left along its own axis.
  if (anyAngle && !isMultipleOf45(e, 1)) return e
  if (!isMultipleOf45(e, 1)) ambiguous(`the pad exits at ${angleDeg(e).toFixed(1)}°, not a multiple of 45°`)
  return snap45(e)
}

/**
 * How many pins of a chip's neighbouring sides lie ahead of a pad along d: pads turned square to it, just past
 * either end of its row and at most 4 mm beyond its end along d. A QFP/QFN side has them on the chip's side
 * only, so a pad with them ahead faces into its own chip.
 */
export type Crowd = (pad: Pad, d: Pt, reach: number) => number

/** Crowd counter over a board's pads (axis-aligned rects; pours, holes and large outlines don't count). */
export function padCrowd(srj: SimpleRouteJsonInput): Crowd {
  const pads = srj.obstacles.filter((o) => !o.isCopperPour && o.type === "rect" && Math.max(o.width, o.height) < 6 && Math.min(o.width, o.height) > 0)
  const long = (o: { width: number; height: number }) => (o.width >= 1.25 * o.height ? "x" : o.height >= 1.25 * o.width ? "y" : undefined)
  return (pad, d, reach) => {
    const sh = pad.shape
    if (!sh || sh.circle || (sh.rotation ?? 0) % 90 !== 0) return 0
    const own = long(Math.abs(sh.rotation ?? 0) % 180 === 90 ? { width: sh.height, height: sh.width } : sh)
    if (!own || Math.abs(d.x * d.y) > 1e-9) return 0
    const m = perpLeft(d)
    // The pad's row: pads like it, side by side along m, chained at gaps up to 3 mm.
    const like = pads
      .filter((o) => long(o) === own && Math.abs(dot(sub(o.center, pad.pos), d)) < 0.2 && Math.abs(o.width * o.height - sh.width * sh.height) <= 0.25 * sh.width * sh.height)
      .map((o) => dot(sub(o.center, pad.pos), m))
      .sort((x, y) => x - y)
    let lo = 0
    let hi = 0
    for (const t of like) if (t > hi && t - hi <= 3) hi = t
    for (const t of [...like].reverse()) if (t < lo && lo - t <= 3) lo = t
    const turned = own === "x" ? "y" : "x"
    let k = 0
    for (const o of pads) {
      if (long(o) !== turned) continue
      const r = sub(o.center, pad.pos)
      const s = dot(r, d)
      const t = dot(r, m)
      if (s <= 0 || s > reach + 4) continue
      if ((t < lo && t >= lo - 3) || (t > hi && t <= hi + 3)) k++
    }
    return k
  }
}

/**
 * Whether P lies inside the chip a pad belongs to, seen from the pad facing inward along e: past the pad, flanked on
 * both sides by the chip's pins turned across e (its two neighbouring sides), and no deeper than they reach.
 */
export function insideChip(srj: SimpleRouteJsonInput, pad: Pad, e: Pt, P: Pt): boolean {
  const sh = pad.shape
  if (!sh) return false
  const m = perpLeft(e)
  const s = dot(sub(P, pad.pos), e)
  if (s <= padHalfExtent(pad, e)) return false
  const t = dot(sub(P, pad.pos), m)
  const own = Math.max(sh.width, sh.height)
  let left = -Infinity
  let right = Infinity
  let lo = false
  let hi = false
  for (const o of srj.obstacles) {
    if (o.isCopperPour || o.type !== "rect" || Math.max(o.width, o.height) >= 6) continue
    const r = sub(o.center, pad.pos)
    const so = dot(r, e)
    if (so <= 0 || so > own + 30) continue
    // Pins turned across e: their long axis runs along m.
    const along = Math.abs(m.x) > 0.5 ? o.width >= 1.25 * o.height : o.height >= 1.25 * o.width
    if (!along) continue
    const to = dot(r, m)
    if (to < t) (lo = lo || so >= s - 1), (left = Math.max(left, to))
    else (hi = hi || so >= s - 1), (right = Math.min(right, to))
  }
  return lo && hi && left < t && t < right
}

/** Corner cuts of the lanes: a cut of c on the centerline is c - 2·tan(θ/4)·d on a lane d inside a turn of θ. */
export const innerCutFactor = (turnDeg: number) =>
  Math.abs(Math.abs(turnDeg) - 90) < 1e-6 ? 2 * TAN_22_5 : 2 * Math.tan((Math.abs(turnDeg) * Math.PI) / 720)

/**
 * Leave the pad along `e`, then one 45° jog onto the lane line through S along u.
 * Returns the stub from the pad centre to the join point J, and J's distance along the lane line.
 */
export function buildStub(Q: Pt, e: Pt, S: Pt, u: Pt, exitLen: number, b: { label: string }, at: string, minJog = 0): Stub {
  const n = perpLeft(u)
  const qLat = dot(sub(Q, S), n)
  const c = dot(e, u)
  const toward = -Math.sign(qLat)
  const eLat = Math.sign(Math.round(dot(e, n) * 1e6))
  let pts: Pt[]
  let shallow = false
  if (!isMultipleOf45(u) || !isMultipleOf45(e)) {
    // Any-angle lane or pad: leave along e, stopping at the lane line
    // if e reaches it first, then one jog at 45° to the lane onto it.
    if (c < -0.01) return fail("AMBIGUOUS_PAD_EXIT", b, "the pad faces away from the path", at)
    const rate = dot(e, n)
    let a = exitLen
    if (Math.abs(qLat) > 1e-4 && rate * qLat < -1e-9) a = Math.min(a, Math.abs(qLat / rate))
    const A = add(Q, mul(e, a))
    const lat = qLat + a * rate
    if (Math.abs(lat) < 1e-6) pts = [Q, A]
    else {
      const g = norm(add(u, mul(n, -Math.sign(lat))))
      if (Math.abs(turnDeg(e, g)) > 90 + 1e-6) return fail("AMBIGUOUS_PAD_EXIT", b, "the pad exits sideways, away from its lane", at)
      pts = [Q, A, add(A, mul(g, Math.abs(lat) * Math.SQRT2))]
    }
  } else if (c > 0.99) {
    const A = add(Q, mul(u, exitLen))
    // A pad a hair off the lane line (under 1e-4 mm, float noise in imported boards) exits straight; the exit
    // still ends on the lane line, so the lane's core keeps its offset exactly (via rows, swaps and zones find
    // their lanes there).
    // A lane a little off its pad (a bus narrower or wider than its pads' pitch, D-040): a 45° jog would be under
    // the minimum segment, so the jog joins at a shallower angle, just the minimum long.
    const along = Math.abs(qLat) * Math.SQRT2 < minJog - 1e-9 ? Math.sqrt(minJog * minJog - qLat * qLat) : Math.abs(qLat)
    pts = Math.abs(qLat) < 1e-4 ? [Q, add(A, mul(n, -qLat))] : [Q, A, add(add(A, mul(u, along)), mul(n, -qLat))]
    if (Math.abs(qLat) >= 1e-4 && along !== Math.abs(qLat)) shallow = true
  } else if (c > 0.7) {
    if (Math.abs(qLat) < 1e-4) pts = [Q]
    else if (eLat !== toward) return fail("AMBIGUOUS_PAD_EXIT", b, "the pad exits diagonally away from its lane", at)
    else pts = [Q, add(Q, mul(e, Math.abs(qLat) * Math.SQRT2))]
  } else if (c > -0.01) {
    if (Math.abs(qLat) < 1e-4 || eLat !== toward)
      return fail("AMBIGUOUS_PAD_EXIT", b, "the pad exits sideways, away from its lane", at)
    const a = Math.min(exitLen, Math.abs(qLat))
    const A = add(Q, mul(e, a))
    const r = Math.abs(qLat) - a
    pts = r < 1e-6 ? [Q, A] : [Q, A, add(A, mul(add(u, e), r))]
  } else return fail("AMBIGUOUS_PAD_EXIT", b, "the pad faces away from the path", at)
  const J = pts[pts.length - 1]!
  return { pts, j: dot(sub(J, S), u), ...(shallow ? { shallow } : {}) }
}

/* ------------------------------------------------------------------ */
/* Pair skew correction bumps                                          */
/* ------------------------------------------------------------------ */

export interface BumpPlan {
  count: number
  height: number
  top: number
  spacing: number
}

/**
 * Bumps for a needed length. Height at most 2 × gap. The flat top is at least 3 × width; each
 * sloped leg at least the minimum segment (see README: the spec's 3 × width leg rule can't be met
 * together with the 2 × gap height cap for any common USB stackup).
 */
export function planBumps(needed: number, tol: number, width: number, gap: number, pitch: number, maxHeight = 2 * gap): BumpPlan | null {
  const lmin = minSegmentLength(width)
  const hMax = maxHeight
  const hMin = lmin / Math.SQRT2
  if (hMin > hMax + EPS) return null
  const top = Math.max(3 * width, lmin)
  const spacing = Math.max(2 * pitch, lmin)
  for (let count = 1; count < 200; count++) {
    let h = needed / (BUMP_GAIN * count)
    if (h > hMax) continue
    if (h < hMin) h = hMin
    const residual = Math.abs(needed - count * BUMP_GAIN * h)
    if (residual < tol * SKEW_AIM) return { count, height: h, top, spacing }
    return null
  }
  return null
}

const bumpSpan = (p: BumpPlan) => p.count * (2 * p.height + p.top) + (p.count - 1) * p.spacing

function insertBumps(seg: [Pt, Pt], plan: BumpPlan, outward: Pt, startAt: number): Pt[] {
  const t = dir(seg[0], seg[1])
  const at = (s: number, h = 0) => add(add(seg[0], mul(t, s)), mul(outward, h))
  const out: Pt[] = []
  let s = startAt
  for (let k = 0; k < plan.count; k++) {
    out.push(at(s), at(s + plan.height, plan.height), at(s + plan.height + plan.top, plan.height), at(s + 2 * plan.height + plan.top))
    s += 2 * plan.height + plan.top + plan.spacing
  }
  return out
}

/* ------------------------------------------------------------------ */
/* Route one bundle                                                    */
/* ------------------------------------------------------------------ */

/** Stage 2: find the tree for a tap bundle whose path and branches are only guides. */
/**
 * Stage 2 on its own: the tree `tree: "auto"` would route, with the lane order it delivers. With
 * `pins: "free"` the order isn't held to the end pads: use `plan.order` to choose which pin each line
 * should land on (see `tools/pin-order.tsx`).
 */
export function planBundle(srj: SimpleRouteJsonInput, cfg: BundleConfig, index = 0, routed: CopperSeg[] = []): TreePlan {
  const rb = resolveBundle(srj, cfg, index)
  return planFor({ srj, routed }, cfg, rb, cfg.entry ?? "direct", index)
}

/**
 * The planner a bundle gets: `tree.planner` if given; else the guides planner (the drawn tree is the tree),
 * falling back to the search planner when the guides can't carry every line, or when `vias: "auto"` needs it.
 * Every planner run is logged in `req.attempts` (the report's `tree.attempts`).
 */
function planFor(ctx: RouteContext, cfg: BundleConfig, rb: ResolvedBundle, entry: string, index: number): TreePlan {
  const req: PlanRequest = { attempts: [] }
  return { ...planForSwaps(ctx, cfg, rb, entry, index, req), attempts: req.attempts }
}

/**
 * How one planner run was asked for: `swaps` marks the free-pins plan made for lane swaps. Its pins aren't
 * free (stage 1 swaps the lanes into their order), so with "checked" the planner validates the tree through
 * stage 1 as it does with fixed pins; "unchecked" is the last resort, so the route fails with stage 1's reason.
 */
interface PlanRequest {
  swaps?: "checked" | "unchecked"
  attempts: PlanAttempt[]
}

/** Run one planner and log it: what was tried, and how it ended (a refusal's code, then rethrown). */
function attempt(req: PlanRequest, cfg: BundleConfig, what: { planner: "search" | "guides" | "comb"; maxUncoupled?: number }, run: () => TreePlan): TreePlan {
  const pins = typeof cfg.tree === "object" ? cfg.tree.pins : undefined
  const a: PlanAttempt = { planner: what.planner, ...(pins === "free" ? { pins } : {}), ...(req.swaps ? { swaps: req.swaps } : {}), ...(what.maxUncoupled !== undefined ? { maxUncoupled: what.maxUncoupled } : {}), result: "ok" }
  try {
    const plan = run()
    req.attempts.push(a)
    // The search leaves runs of collinear guide points: merge them (the same lines, simpler guides).
    return what.planner === "search" ? tidyPlan(plan) : plan
  } catch (e) {
    if (e instanceof GuidedLanesError) req.attempts.push({ ...a, result: e.code })
    throw e
  }
}

function planForSwaps(ctx: RouteContext, cfg: BundleConfig, rb: ResolvedBundle, entry: string, index: number, req: PlanRequest): TreePlan {
  try {
    return planForPins(ctx, cfg, rb, entry, index, req)
  } catch (e) {
    // Pins no tree delivers in order: with lane swaps on, plan the cheapest tree as if the pins were free;
    // stage 1 then swaps the lanes into the pins' order (or says there is no room: SWAP_NO_ROOM).
    const pins = typeof cfg.tree === "object" ? cfg.tree.pins : undefined
    const swappable = cfg.swaps !== "off" && rb.kind === "bus" && !rb.layers && !rb.guards && rb.rules.layerCount >= 2
    if (!(e instanceof GuidedLanesError && e.code === "LANE_ORDER_MISMATCH") || !swappable || pins === "free") throw e
    const free = (swaps: "checked" | "unchecked") =>
      planForPins(ctx, { ...cfg, tree: { ...(typeof cfg.tree === "object" ? cfg.tree : {}), pins: "free" } }, rb, entry, index, { ...req, swaps })
    try {
      return free("checked")
    } catch (e2) {
      // No tree stage 1 accepts: hand it the cheapest one unchecked, so the route fails with stage 1's own
      // reason (SWAP_NO_ROOM, say) rather than TREE_NO_ROUTE.
      if (!(e2 instanceof GuidedLanesError && e2.code === "TREE_NO_ROUTE")) throw e2
      return free("unchecked")
    }
  }
}

/** Combs whose trunk left the drawn line (src/comb.ts): the search gets a say against them. */
const movedCombs = new WeakSet<TreePlan>()
/** With neither tree routed, the search's replaces a moved comb only when its estimated copper is below this share of the comb's. */
const SEARCH_OVER_MOVED_COMB = 0.9

/**
 * Copper a tree asks for, estimated alike for every planner: each line square from its pad to its tap, then
 * along its branch (and the branch it joins) and the trunk to the bundle's end.
 */
export function treeWire(plan: TreePlan, rb: ResolvedBundle): number {
  const lines: Pt[][] = [plan.path, ...plan.branches]
  const toEnd = (p: Pt, skip: Set<number>, depth: number): number => {
    let best = { d: Infinity, li: 0, k: 0 }
    lines.forEach((L, li) => {
      if (skip.has(li)) return
      for (let k = 0; k + 1 < L.length; k++) {
        const d = pointSegDist(p, L[k]!, L[k + 1]!)
        if (d < best.d - 1e-9) best = { d, li, k }
      }
    })
    if (best.d === Infinity) return 0
    const L = lines[best.li]!
    let len = dist(p, L[best.k + 1]!)
    for (let k = best.k + 1; k + 1 < L.length; k++) len += dist(L[k]!, L[k + 1]!)
    if (best.li === 0 || depth > 8) return len
    return len + toEnd(L[L.length - 1]!, new Set([...skip, best.li]), depth + 1)
  }
  const end = plan.path[plan.path.length - 1]!
  let total = 0
  for (const conn of rb.connections) {
    const tap = plan.tapPoints[conn.name]
    if (!tap) continue
    const pad = conn.pointsToConnect.reduce((m, q) => (dist(q, end) > dist(m, end) ? q : m))
    total += Math.abs(pad.x - tap.x) + Math.abs(pad.y - tap.y) + toEnd(tap, new Set(), 0)
  }
  return total
}

/**
 * Extra cost per mm in another part's pad zone (src/quality.ts courtesy), and over a part's body: half the direct
 * planner's. The tree search grows one line at a time and can't trade a detour against courtesy as one path can;
 * at the direct planner's costs it lost a tree to OBSTACLE_COLLISION on the srj13 sample (79 buses), at half none.
 */
const TREE_COURTESY_ZONE = 0.5
const TREE_COURTESY_BODY = 1

/** The tree search's courtesy areas: other parts' pad zones and bodies, by plan layer index. */
function treeCourtesy(srj: SimpleRouteJsonInput, rb: ResolvedBundle, ownPts: Pt[], layerIx: (l: string) => number): NonNullable<Parameters<typeof planTree>[0]["courtesy"]> {
  const nets = new Set(rb.connections.map((c) => c.name))
  const own = (o: SrjObstacle) => o.connectedTo.some((c) => nets.has(c)) || ownPts.some((q) => pointInShape(q, obstacleShape(o), 1e-6))
  const { zones, bodies } = courtesyAreas(srj, own)
  return [...zones.map((z) => [z, TREE_COURTESY_ZONE] as const), ...bodies.map((z) => [z, TREE_COURTESY_BODY] as const)].flatMap(([z, cost]) => {
    const layers = z.layers.reduce((m, l) => (layerIx(l) >= 0 ? m | (1 << layerIx(l)) : m), 0)
    if (!layers) return []
    const r = Math.hypot(z.shape.width, z.shape.height) / 2
    const c = z.shape.center
    return [{ box: { minX: c.x - r, maxX: c.x + r, minY: c.y - r, maxY: c.y + r }, layers, cost, inside: (q: Pt) => inArea(q, z) }]
  })
}

/** A tree's routed grade (src/quality.ts score, 0-100), or undefined when stage 1 refuses it. */
function gradeTree(ctx: RouteContext, cfg: BundleConfig, plan: TreePlan, index: number): number | undefined {
  try {
    const r = routePlan(ctx, cfg, plan, index)
    const t = tidyPlan(plan)
    return measureQuality(ctx.srj, { report: r.report, traces: r.traces, guide: t.path, branches: t.branches, tree: true }).score
  } catch (e) {
    if (!(e instanceof GuidedLanesError)) throw e
    return undefined
  }
}

/** The same tree with repeated and collinear guide points merged: the search leaves runs of them. */
function tidyPlan(plan: TreePlan): TreePlan {
  const tidy = <P extends Pt>(L: P[]): P[] => {
    const out: P[] = []
    for (const q of L) {
      const last = out[out.length - 1]
      if (last && dist(q, last) < 1e-6 && (q as GuidedPt).layer === (last as GuidedPt).layer) continue
      const prev = out[out.length - 2]
      if (prev && last && (q as GuidedPt).layer === (last as GuidedPt).layer && Math.abs(cross(sub(last, prev), sub(q, last))) < 1e-6 && dot(sub(last, prev), sub(q, last)) > 0) out.pop()
      out.push(q)
    }
    return out
  }
  // Layered guides keep every vertex: a layer change, or a via row's place, is a vertex.
  if ([plan.path, ...plan.branches].some((L) => L.some((q) => (q as GuidedPt).layer !== undefined))) return plan
  return { ...plan, path: tidy(plan.path), branches: plan.branches.map(tidy) }
}

function planForPins(ctx: RouteContext, cfg: BundleConfig, rb: ResolvedBundle, entry: string, index: number, req: PlanRequest): TreePlan {
  const explicit = typeof cfg.tree === "object" ? cfg.tree.planner : undefined
  const swapPlan = req.swaps === "checked"
  // The comb (a clean hand-style tree, src/comb.ts) comes before any grid search, unless asked off.
  const combOK = cfg.vias !== "auto" && !(typeof cfg.tree === "object" && (cfg.tree.comb === false || cfg.tree.mergeNets || cfg.tree.layers))
  const viaComb = <T,>(search: () => T): T | TreePlan => {
    if (!combOK) return search()
    let plan: TreePlan
    try {
      plan = attempt(req, cfg, { planner: "comb" }, () => planForWith(ctx, cfg, rb, entry, index, "comb", swapPlan))
    } catch (e) {
      if (!(e instanceof GuidedLanesError)) throw e
      return search()
    }
    // A comb that had to move the trunk off the drawn line lengthens every lane. The search may find a tree
    // that keeps the trunk through the pad groups: take it, tidied, when it is clearly shorter.
    // Only with free pins: fitting the search's tree to fixed pins costs seconds (STAGGER-AUTO: 17 s), and pins
    // wired for the comb's tree rarely suit the search's anyway.
    const free = typeof cfg.tree === "object" && cfg.tree.pins === "free"
    if (!movedCombs.has(plan) || !free) return plan
    let other: TreePlan
    try {
      other = search() as TreePlan
    } catch (e) {
      if (!(e instanceof GuidedLanesError)) throw e
      return plan
    }
    // Both trees go through stage 1 and the better routed grade (src/quality.ts) wins, ties to the comb. A
    // tree that stage 1 refuses loses to one it routes; with neither routed, the estimated copper decides.
    const a = gradeTree(ctx, cfg, plan, index)
    const b = gradeTree(ctx, cfg, other, index)
    if (a !== undefined || b !== undefined) return (b ?? -Infinity) > (a ?? -Infinity) ? other : plan
    return treeWire(other, rb) < SEARCH_OVER_MOVED_COMB * treeWire(plan, rb) ? other : plan
  }
  if (cfg.vias === "auto" || (explicit && explicit !== "guides")) {
    const planner = explicit ?? "search"
    return viaComb(() => attempt(req, cfg, { planner }, () => planForWith(ctx, cfg, rb, entry, index, planner, swapPlan))) as TreePlan
  }
  const guides = (c: BundleConfig, r: ResolvedBundle): TreePlan =>
    attempt(req, c, { planner: "guides", maxUncoupled: r.maxUncoupled }, () => ({ ...planForWith(ctx, c, r, entry, index, "guides", swapPlan), maxUncoupledUsed: r.maxUncoupled }))
  const miss = (e: unknown) => e instanceof GuidedLanesError && (e.code === "TREE_NO_ROUTE" || e.code === "LANE_ORDER_MISMATCH")
  try {
    return guides(cfg, rb)
  } catch (e) {
    if (!miss(e)) throw e
    // maxUncoupled left at its default on a bus: try wider stubs (a short, fixed ladder) before giving up on guides.
    if ((e as GuidedLanesError).code === "TREE_NO_ROUTE" && rb.kind === "bus" && cfg.maxUncoupled === undefined)
      for (const mm of MAX_UNCOUPLED_LADDER)
        if (mm > rb.maxUncoupled)
          try {
            return guides({ ...cfg, maxUncoupled: mm }, { ...rb, maxUncoupled: mm })
          } catch (e2) {
            if (!miss(e2)) throw e2
          }
    // Same-net joins are the guides planner's: a power net never falls back to a search tree that would drop them.
    if (explicit || (typeof cfg.tree === "object" && cfg.tree.mergeNets)) throw e
    return viaComb(() => attempt(req, cfg, { planner: "search" }, () => planForWith(ctx, cfg, rb, entry, index, "search", swapPlan))) as TreePlan
  }
}

/**
 * The detour measure's shortest free path, remembered per board: plan checks and relax rechecks route
 * the same lanes between the same end points again and again. Keyed by the obstacle list (never changed in
 * place) and everything else the search reads; bounds are the obstacle list's board's.
 */
const detourMemos = new WeakMap<object, Map<string, number | undefined>>()
function detourMemo(srj: SimpleRouteJsonInput, key: string, solve: () => number | undefined) {
  let m = detourMemos.get(srj.obstacles)
  if (!m) detourMemos.set(srj.obstacles, (m = new Map()))
  const k = `${srj.bounds.minX},${srj.bounds.maxX},${srj.bounds.minY},${srj.bounds.maxY}|${key}`
  if (m.has(k)) return m.get(k)
  const v = solve()
  m.set(k, v)
  return v
}

/** True while diagnoseNoRoute re-plans, so the re-plans don't diagnose in turn. */
let diagnosing = false

function planForWith(ctx: RouteContext, cfg: BundleConfig, rb: ResolvedBundle, entry: string, index: number, asked: "search" | "guides" | "comb", swapPlan = false): TreePlan {
  const { srj } = ctx
  // The comb is the guides planner on the drawn guides plus branches drawn for the pad groups (src/comb.ts).
  const comb = asked === "comb"
  const planner = comb ? "guides" : asked
  if (entry !== "taps") fail("CONFIG_INVALID", rb, 'tree: "auto" needs entry: "taps"')
  if (cfg.approach && (Array.isArray(cfg.approach) ? cfg.approach.length : Object.keys(cfg.approach).length))
    fail("CONFIG_INVALID", rb, 'tree: "auto" doesn\'t take approach waypoints: the planner chooses where each line leaves its pad (or its via), so drop `approach`')
  if (cfg.vias !== undefined && cfg.vias !== "auto") fail("CONFIG_INVALID", rb, 'tree: "auto" takes vias: "auto" only; the planner places the vias itself')
  if (cfg.vias === "auto" && typeof cfg.tree === "object" && cfg.tree.planner === "guides") fail("CONFIG_INVALID", rb, 'vias: "auto" needs the search planner, not planner: "guides"')
  if (!cfg.path) fail("CONFIG_INVALID", rb, 'tree: "auto" needs a path: its last point is where the bundle ends')
  const opts: TreeOptions = { ...(cfg.tree === "auto" || !cfg.tree ? {} : cfg.tree), planner }
  const guide = cleanPath(cfg.path!, rb)
  const end = guide[guide.length - 1]!
  const endDir = dir(guide[guide.length - 2]!, end)
  if (Math.abs(endDir.x) > 1e-9 && Math.abs(endDir.y) > 1e-9)
    fail("UNSUPPORTED_ANGLE", rb, 'with tree: "auto" the path must arrive at its end horizontally or vertically', "path end")
  const w = rb.width
  const p = rb.pitch
  const N = rb.connections.length
  const lmin = minSegmentLength(w)
  const jog = Math.max(lmin, p)
  const clusterRadius = Math.max(3 * p, 2.5)
  // Guides that name layers (shared contract): the drawn path's last layer is where the bundle ends.
  const rawGuides: GuidedPt[][] = [cfg.path!, ...(cfg.branches ?? [])]
  const layeredGuides = rawGuides.some((g) => g.some((q) => q.layer !== undefined && q.layer !== rb.layer))
  const endLayer = layerChanges(cfg.path!, rb.layer).layers[cfg.path!.length - 1]!
  // tree.layers: the layers the plan may use (the bundle's alone unless asked). The search planner also
  // plans on every layer its guides name, so a drawn layer change is one it can follow.
  const guideNames = [...new Set([rb.layer, ...rawGuides.flatMap((g) => layerChanges(g, rb.layer).layers)])]
  const planLayers =
    treeLayerNames(srj, opts, rb) ?? (layeredGuides && planner === "search" ? copperLayers(srj.layerCount).filter((l) => guideNames.includes(l)) : undefined)
  if (planLayers && !planLayers.includes(endLayer)) fail("LAYER_MISMATCH", rb, `tree.layers (${planLayers.join(", ")}) leaves out ${endLayer}, where the path ends`, "tree.layers")
  const layerIx = (l: string) => planLayers?.indexOf(l) ?? (l === rb.layer ? 0 : -1)
  const onPlanLayer = (o: SrjObstacle) => o.isNonPlatedHole || (planLayers ? o.layers.some((l) => planLayers.includes(l)) : o.layers.includes(rb.layer))
  const obstacles = srj.obstacles.filter((o) => !o.isCopperPour && onPlanLayer(o))
  const endPads: { key: string; pos: Pt }[] = []
  // vias: "auto": a line whose net runs on the other layer starts from a via on that copper.
  const viaD = rb.viaDiameter
  const viaLayer = cfg.viaLayer ?? (rb.layer === "top" ? "bottom" : "top")
  const sameNetOf = netMatcher(srj)
  const viaSite = (name: string, pad: Pad): TreeStart["via"] => {
    const layers = new Set<string>()
    const segs: { a: Pt; b: Pt }[] = []
    for (const t of srj.traces ?? [])
      if (sameNetOf(t.connection_name ?? t.pcb_trace_id, name))
        t.route.forEach((a, i) => {
          const b = t.route[i + 1]
          if (a.route_type === "wire") layers.add(String(a.layer))
          if (a.route_type === "wire" && b?.route_type === "wire" && a.layer === viaLayer && b.layer === viaLayer) segs.push({ a: a as SrjWire, b: b as SrjWire })
        })
    if (pad.layers.includes(rb.layer) && !(layers.size > 0 && !layers.has(rb.layer))) return undefined
    const room = viaD / 2 + rb.rules.viaToPad
    return {
      d: viaD,
      cost: parseLength(typeof cfg.tree === "object" ? cfg.tree.viaCost ?? 3 : 3, "viaCost"),
      segs,
      minDist: padHalfExtent(pad, { x: 1, y: 0 }) + room,
      // On every layer the via crosses: clear of other nets' pads and copper.
      ok: (q) =>
        srj.obstacles.every((o) => o.isCopperPour || o.connectedTo.some((x) => sameNetOf(x, name)) || segShapeDist(q, q, obstacleShape(o)) - viaD / 2 >= (o.isNonPlatedHole ? rb.rules.traceToHole : rb.rules.viaToPad) - 1e-9) &&
        (srj.traces ?? []).every(
          (t) =>
            sameNetOf(t.connection_name ?? t.pcb_trace_id, name) ||
            t.route.every((a, i) => {
              const b = t.route[i + 1]
              return !(a.route_type === "wire" && b?.route_type === "wire") || pointSegDist(q, a as SrjWire, b as SrjWire) - (a as SrjWire).width / 2 - viaD / 2 >= Math.max(rb.clearance, rb.rules.viaToTrace) - 1e-9
            }),
        ),
    }
  }
  // Cleaning keeps each layer change as a vertex, and every vertex says its layer, so the guides planner's
  // tree hands stage 1 the layers as drawn.
  const cleanGuides = [guide, ...(cfg.branches ?? []).map((b) => cleanPath(b, rb))]
  const guides: GuidedPt[][] = layeredGuides ? cleanGuides.map((g, gi) => withGuideLayers(rawGuides[gi]!, g, rb.layer)) : cleanGuides
  const straightLayers = layeredGuides || planLayers ? guides.map((g, gi) => guideSegmentLayers(rawGuides[gi]!, g, rb.layer)) : undefined
  // Stage 1 takes taps on either side of a via row, on the layer their line runs on there; a tap that lands
  // within a row is refused by stage 1, and the planner's validation moves it.
  const tapClosed: ((node: number, i: number) => boolean) | undefined = undefined
  /** Nets with several pads away from the end (the guides planner): the candidates for the tap, nearest a guide first. */
  const merged = new Map<string, { cands: Pad[]; keep: SrjPoint[]; at: number }>()
  const startFor = (conn: SrjConnection, pad: Pad): TreeStart => {
    const own = new Set<number>()
    obstacles.forEach((o, oi) => {
      if (o.connectedTo.some((x) => sameNetOf(x, conn.name))) own.add(oi)
    })
    // Lines leave on any planned layer their pad is on (stage 1 changes layer on any line).
    const padLayers = planLayers ? [...new Set([...pad.layers, String(pad.point.layer ?? "")])].map(layerIx).filter((i) => i >= 0) : []
    const layers = planLayers ? (padLayers.length ? padLayers : [layerIx(rb.layer)]) : undefined
    const layerNames = [...new Set([...pad.layers, pad.point.layer])]
    return { key: conn.name, pos: pad.pos, half: (e: Pt) => padHalfExtent(pad, e), own, via: cfg.vias === "auto" ? viaSite(conn.name, pad) : undefined, layers, layerNames }
  }
  const starts: TreeStart[] = rb.connections.map((conn) => {
    // With layers the end pads are on the path's last layer (checked below), the start pads on the bundle's.
    const splitEnds = endLayer !== rb.layer
    const pads = padsOf(srj, conn, rb, "taps", cfg.vias !== "auto" && !splitEnds && !planLayers)
    // mergeNets: every other pad on this layer of the connection's net is one more pad of the lane.
    if (opts.planner === "guides" && opts.mergeNets && conn.netConnectionName)
      for (const o of srj.obstacles)
        if (!o.isCopperPour && !o.isNonPlatedHole && o.layers.includes(rb.layer) && o.connectedTo.includes(conn.netConnectionName) && !pads.some((x) => dist(x.pos, o.center) < 1e-6)) {
          const id = o.circuitJsonMetadata?.pcb_port_id
          pads.push({ point: { x: o.center.x, y: o.center.y, layer: rb.layer, pcb_port_id: id } as SrjPoint, pos: { ...o.center }, shape: obstacleShape(o), layers: o.layers, label: id ?? fmt(o.center) })
        }
    const term = pads.reduce((m, x) => (dist(x.pos, end) < dist(m.pos, end) ? x : m))
    if (splitEnds) {
      if (!term.layers.includes(endLayer) && term.point.layer !== endLayer) fail("LAYER_MISMATCH", rb, `pad ${term.label} is on ${term.layers.join("/")}, the bundle ends on ${endLayer}`, term.label)
      if (cfg.vias !== "auto" && !planLayers)
        for (const x of pads) if (x !== term && !x.layers.includes(rb.layer) && x.point.layer !== rb.layer) fail("LAYER_MISMATCH", rb, `pad ${x.label} is on ${x.layers.join("/")}, the bundle is on ${rb.layer}`, x.label)
    }
    endPads.push({ key: conn.name, pos: term.pos })
    const away = pads.filter((x) => dist(x.pos, term.pos) > clusterRadius)
    // A net with several pads away from the end (the guides planner): one lane that taps at the pad
    // nearest a guide (or, when stage 1 refuses that one, the next); the others are joined to its copper
    // once the lanes are routed.
    if (away.length > 1 && opts.planner === "guides") {
      const lineDist = (x: Pt) => Math.min(...guides.flatMap((g) => g.slice(0, -1).map((a, i) => pointSegDist(x, a, g[i + 1]!))))
      away.sort((x, y) => lineDist(x.pos) - lineDist(y.pos))
      merged.set(conn.name, { cands: away, keep: pads.filter((x) => !away.includes(x)).map((x) => x.point), at: 0 })
    } else if (away.length !== 1) fail("MULTI_DROP_NET", rb, `connection ${conn.name} has ${away.length} pads away from the path end; a tap lane has one`, conn.name)
    return startFor(conn, away[0]!)
  })
  const copper: { a: Pt; b: Pt; half: number }[] = []
  const copperLayer: number[] = []
  const planned = (l: unknown) => (planLayers ? planLayers.includes(String(l)) : l === rb.layer)
  for (const t of srj.traces ?? [])
    // Consecutive wire points on one layer only: a via between two points breaks the run.
    t.route.forEach((a, i) => {
      const b = t.route[i + 1]
      if (a.route_type === "wire" && b?.route_type === "wire" && a.layer === b.layer && planned(a.layer)) {
        copper.push({ a: a as SrjWire, b: b as SrjWire, half: (a as SrjWire).width / 2 })
        copperLayer.push(layerIx(String(a.layer)))
      }
      // Another net's via: a dot on every layer.
      if (planLayers && a.route_type === "via")
        for (const l of planLayers) {
          const v = a as unknown as Pt
          copper.push({ a: v, b: v, half: Number((a as { via_diameter?: number }).via_diameter ?? rb.rules.existingViaDiameter) / 2 })
          copperLayer.push(layerIx(l))
        }
    })
  for (const c of ctx.routed)
    if (planned(c.layer)) {
      copper.push({ a: c.a, b: c.b, half: c.width / 2 })
      copperLayer.push(layerIx(c.layer))
    }
  // Corners and straights for a block of n lanes (a branch is cut for its own block, the trunk for all).
  const cornerFor = (n: number) => defaultCornerLength(((Math.max(1, Math.min(N, n)) - 1) * p) / 2, w)
  const minRun = (n: number) => 2 * Math.SQRT1_2 * cornerFor(n) + lmin
  // The connections in the order of their end pads, as stage 1 reads them.
  const slots = orderAtEnd(endPads, end, mul(endDir, -1)).reverse()
  if (opts.planner === "guides") {
    // Stage 1 sees each merged net as its tap pad and end pads only.
    const netPoints = () => Object.fromEntries([...merged].map(([name, m]) => [name, [...m.keep, m.cands[m.at]!.point]]))
    /** The copper of the last tree stage 1 accepted: what the joins are found against. */
    let accepted: RoutedBundle | undefined
    const validate = (t: TreePlan) => {
      accepted = undefined
      try {
        // Always with the tree's own order on the end pads, so free and fixed pins refine the same
        // tree; whether the pins are wired for it is the final routing's check.
        const free = { freeEnds: { order: t.order, slots } }
        accepted = routeBundle({ ...ctx, srj: withTaps(srj, netPoints()) }, { ...stageConfig(cfg, t), ...free } as BundleConfig, index)
        return undefined
      } catch (err) {
        if (!(err instanceof GuidedLanesError)) throw err
        // An order the pins aren't wired for is no single line's fault: routing reports it as it is.
        if (err.code === "LANE_ORDER_MISMATCH") return undefined
        // Every line the error names, the first named first.
        const text = (err.also ?? [err]).map((e) => `${e.at ?? ""} ${e.message}`).join(" ")
        const hit: string[] = rb.connections.map((c) => c.name).map((n) => ({ n, at: new RegExp(`(^|[^\\w])${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w])`).exec(text)?.index ?? -1 })).filter((x) => x.at >= 0).sort((a, b) => a.at - b.at).map((x) => x.n)
        return { names: hit.length ? hit : [rb.connections[0]!.name], message: err.message, error: err }
      }
    }
    const planOn = (guides: GuidedPt[][]): TreePlan => {
    let result: TreePlan
    for (;;) {
      try {
        result = guidesPlan(rb, guides, starts, obstacles.map(obstacleShape), { cornerFor, lmin, jog, N, slots, skewLimit: rb.kind === "bus" ? rb.skewLimit : undefined, straightLayers, tapClosed, endOnTrunk: cfg.slide !== false && !planLayers, viaCost: parseLength(opts.viaCost ?? 3, "viaCost") + (ctx.stackup && planLayers ? Math.max(0, ...planLayers.filter((l) => l !== rb.layer).map((l) => viaBarrelLength(ctx.stackup!, rb.layer, l))) : 0) }, validate)
        break
      } catch (err) {
        // A merged net whose tap pad no straight can take: tap at its next pad.
        const m = err instanceof GuidedLanesError && err.code === "TREE_NO_ROUTE" && err.at !== undefined ? merged.get(err.at) : undefined
        if (!m || m.at + 1 >= m.cands.length) {
          // Asked for the guides planner (no fallback follows): say what would help.
          if (!(err instanceof GuidedLanesError && err.code === "TREE_NO_ROUTE" && typeof cfg.tree === "object" && cfg.tree.planner === "guides" && !diagnosing)) throw err
          throw diagnoseNoRoute(err, {
            guides, starts, shapes: obstacles.map(obstacleShape), maxUncoupled: rb.maxUncoupled, band: lmin + jog, width: w, clearance: rb.clearance,
            replan: (v) => {
              diagnosing = true
              try {
                const c = { ...cfg, maxUncoupled: v }
                planForWith(ctx, c, resolveBundle(srj, c, index), entry, index, "guides")
                return true
              } catch {
                return false
              } finally {
                diagnosing = false
              }
            },
          })
        }
        m.at++
        const si = starts.findIndex((x) => x.key === (err as GuidedLanesError).at)
        starts[si] = startFor(rb.connections.find((c) => c.name === starts[si]!.key)!, m.cands[m.at]!)
      }
    }
    if (!merged.size) return result
    const points = netPoints()
    const joins = accepted ? joinExtras(ctx, rb, accepted.copper, merged, w, lmin) : {}
    const planned: StagePlan = { ...result, joins: Object.keys(joins).length ? joins : undefined, netPoints: points }
    return planned
    }
    if (!comb) return planOn(guides)
    // The comb: branches for the pad groups the trunk can't reach, each candidate set checked by the
    // guides planner and stage 1; the first that routes is the tree.
    if (straightLayers || merged.size) fail("TREE_NO_ROUTE", rb, "the comb plans single-layer trees of single-pad lines only")
    const sets = combPlans({
      trunk: guide,
      // Drawn branches end on the drawn trunk: keep it where they are.
      fixedTrunk: (cfg.branches?.length ?? 0) > 0,
      starts,
      shapes: obstacles.map(obstacleShape),
      width: w,
      pitch: p,
      clearance: rb.clearance,
      maxUncoupled: rb.maxUncoupled,
      lmin,
      jog,
      cornerFor,
    })
    if (!sets.length) fail("TREE_NO_ROUTE", rb, "no comb fits: every pad group's branch is blocked or out of reach")
    let last: unknown
    for (const set of sets)
      try {
        const plan = planOn([set.trunk, ...guides.slice(1), ...set.branches])
        // Fixed pins: a comb whose order isn't the pins' would only fail at routing; the search fits trees to pins.
        if (opts.pins !== "free" && plan.order.join("|") !== slots.join("|"))
          fail("LANE_ORDER_MISMATCH", rb, `the comb delivers the lanes as ${plan.order.join(", ")}, the end pads are wired ${slots.join(", ")}`)
        if (set.trunk !== guide) movedCombs.add(plan)
        return plan
      } catch (e) {
        // The comb is only a first try: any refusal hands over to the next candidate, then the search.
        if (!(e instanceof GuidedLanesError)) throw e
        last = e
      }
    throw last
  }
  try {
    const problem: Parameters<typeof planTree>[0] = {
      starts,
      end,
      endDir,
      tail: Math.min(dist(guide[guide.length - 2]!, end), 3 * minRun(N)),
      // Holes may need more clearance than pads: grow them by the difference.
      obstacles: obstacles.map((o) => {
        const sh = obstacleShape(o)
        const extra = o.isNonPlatedHole ? Math.max(0, rb.rules.traceToHole - rb.clearance) : 0
        return { ...sh, width: sh.width + 2 * extra, height: sh.height + 2 * extra }
      }),
      copper,
      guides: [guide, ...(cfg.branches ?? []).map((b) => cleanPath(b, rb))],
      width: w,
      pitch: p,
      clearance: rb.clearance,
      maxLeg: rb.maxUncoupled - jog * (Math.SQRT2 - 1),
      minRun,
      tapRun: (n) => jog + lmin + Math.SQRT1_2 * cornerFor(n),
      tapBack: (n) => Math.SQRT1_2 * cornerFor(n) + lmin,
      exitBase: lmin + jog,
      jog,
      maxUncoupled: rb.maxUncoupled,
      // Fixed pins: the order stage 1 will expect, from the end pads (as it computes it).
      endOrder: opts.pins === "free" ? undefined : slots,
      // The fan from the end to its pads, with room for a lane's clearance around it.
      endZone: (() => {
        const pts = [end, ...endPads.map((x) => x.pos)]
        const m = rb.clearance + w + p
        return { minX: Math.min(...pts.map((q) => q.x)) - m, maxX: Math.max(...pts.map((q) => q.x)) + m, minY: Math.min(...pts.map((q) => q.y)) - m, maxY: Math.max(...pts.map((q) => q.y)) + m }
      })(),
      // With free pins stage 1 would refuse the order (the pins aren't wired for it yet): no check. A plan
      // for lane swaps is checked: stage 1 routes it with the real pins and swaps the lanes into their order.
      validate: opts.pins === "free" && !swapPlan ? undefined : (t) => {
        try {
          // Checked without the plan's approach bends (the bundle's own, none), as it always has been.
          routeBundle(ctx, { ...stageConfig(cfg, t), approach: cfg.approach }, index)
          return undefined
        } catch (err) {
          if (!(err instanceof GuidedLanesError)) throw err
          // The order is the planner's own check; a mismatch here names no single line.
          if (err.code === "LANE_ORDER_MISMATCH") return undefined
          return culprit(err, rb.connections.map((c) => c.name)) ?? rb.connections[0]!.name
        }
      },
      bounds: srj.bounds,
      layers: planLayers ? treeLayers(ctx, cfg, rb, planLayers, endLayer, obstacles, copperLayer, [cfg.path!, ...(cfg.branches ?? [])], [guide, ...(cfg.branches ?? []).map((b) => cleanPath(b, rb))], lmin) : undefined,
      merge: opts.merge ?? 0.5,
      guideWeight: opts.guideWeight ?? 0.5,
      bendCost: parseLength(opts.bendCost ?? 2, "bendCost"),
      step: parseLength(opts.gridStep ?? 0.5, "gridStep"),
      rounds: opts.rounds ?? 4,
      diagonal: opts.runs === "45",
      branchRounds: opts.branchRounds ?? 0,
      courtesy: treeCourtesy(srj, rb, [...starts.map((x) => x.pos), ...endPads.map((x) => x.pos)], layerIx),
    }
    // Which lines go first decides which takes a contested way in. Thorough: build the tree from
    // several starting orders and keep the cheapest; a failure counts only if every one fails.
    let plan: TreePlan | undefined
    let first: unknown
    const thorough = opts.thorough ?? true
    // With fixed pins every seed also has to be fitted to the pins, which costs far more than the plan
    // itself; the shuffles there rarely win, so only free pins (choosing the pins) try them.
    const seeds = !thorough ? (["farthest"] as const) : problem.endOrder ? TREE_SEEDS_FIXED : TREE_SEEDS
    for (const seed of seeds) {
      try {
        // Fixed pins: a later seed gives up once it costs clearly more than the plan in hand.
        const p = planTree({ ...problem, seed, thorough, ...(problem.endOrder && plan ? { bound: plan.cost } : {}) })
        if (!plan || p.cost < plan.cost - 1e-6) plan = p
      } catch (err) {
        if (!(err instanceof TreePlanError)) throw err
        first ??= err
      }
    }
    if (!plan) throw first
    return { ...plan, slots }
  } catch (err) {
    if (err instanceof TreePlanError) return fail(err.kind === "order" ? "LANE_ORDER_MISMATCH" : "TREE_NO_ROUTE", rb, err.message, err.key)
    throw err
  }
}

/** The layers `tree.layers` asks for (undefined: the bundle's layer alone). */
function treeLayerNames(srj: SimpleRouteJsonInput, opts: TreeOptions, rb: ResolvedBundle): string[] | undefined {
  if (opts.layers === undefined) return undefined
  const board = copperLayers(srj.layerCount)
  const names = opts.layers === "all" ? board : [...new Set(opts.layers)]
  const unknown = names.filter((l) => !board.includes(l))
  if (unknown.length) fail("LAYER_MISMATCH", rb, `tree.layers names ${unknown.join(", ")}, not a copper layer of this ${srj.layerCount}-layer board (${board.join(", ")})`, "tree.layers")
  if (!names.includes(rb.layer)) fail("LAYER_MISMATCH", rb, `tree.layers (${names.join(", ")}) leaves out the bundle's layer ${rb.layer}, where it ends`, "tree.layers")
  return names.length > 1 ? names : undefined
}

/**
 * The search planner's layer dimension (TreeLayers): which layers each obstacle and copper segment is on,
 * each guide segment's layer (from its vertices' `layer`), the per-line via cost, and the via row a block
 * takes, from `placeViaRow` (src/viarow.ts), so the planner sizes rows as stage 1 builds them.
 */
function treeLayers(
  ctx: RouteContext, cfg: BundleConfig, rb: ResolvedBundle, names: string[], endLayer: string, obstacles: SrjObstacle[], copperLayer: number[],
  rawGuides: GuidedPt[][], guides: Pt[][], lmin: number,
): TreeLayers {
  const all = (1 << names.length) - 1
  const obstacleMask = obstacles.map((o) => (o.isNonPlatedHole ? all : o.layers.reduce((m, l) => (names.includes(l) ? m | (1 << names.indexOf(l)) : m), 0)))
  const guideLayers = guides.map((g, gi) => guideSegmentLayers(rawGuides[gi] ?? g, g, rb.layer).map((l) => Math.max(0, names.indexOf(l))))
  const opts = typeof cfg.tree === "object" ? cfg.tree : {}
  // The dearest via a row may need (a through via unless the layers are adjacent), from the stackup when known.
  const barrel = ctx.stackup ? Math.max(0, ...names.flatMap((a) => names.map((b) => (a === b ? 0 : viaBarrelLength(ctx.stackup!, a, b))))) : 0
  const rules = rb.rules
  const other = names.find((l) => l !== rb.layer)!
  const row = (n: number) => {
    const r = placeViaRow({
      at: { x: 0, y: 0 }, dir: { x: 1, y: 0 },
      lanes: Array.from({ length: n }, (_, i) => ({ name: String(i), offset: laneOffset(i, n, rb.pitch) })),
      pitch: rb.pitch,
      via: { pad: rb.viaDiameter, hole: rb.viaHoleDiameter },
      clearance: { viaToVia: rules.viaToVia, holeToHole: rules.viaHoleToViaHole, viaToTrace: rules.viaToTrace },
      from: rb.layer, to: other, width: rb.width, minSegment: lmin,
    })
    return { length: r.length, halfWidth: r.halfWidth }
  }
  const shapes = ctx.srj.obstacles.filter((o) => !o.isCopperPour).map((o) => ({ shape: obstacleShape(o), clear: o.isNonPlatedHole ? rules.traceToHole : rules.viaToPad }))
  return {
    names,
    base: names.indexOf(endLayer),
    start: names.indexOf(rb.layer),
    // Stage 1 places a via row on any line, before or after taps; only the centre takes no join (src/viarow.ts).
    trunkOnly: false,
    obstacleMask,
    copperLayer,
    guideLayers,
    viaCost: parseLength(opts.viaCost ?? 3, "viaCost") + barrel,
    row,
    // The row's vias are clear of every pad and hole, on every layer (they go through).
    ok: (at, n) => {
      const hw = row(n).halfWidth
      return shapes.every(({ shape, clear }) => segShapeDist(at, at, shape) - hw >= clear - 1e-9)
    },
  }
}

/** A cleaned guide with every vertex's layer, and each layer change of the drawn guide back in as a vertex. */
export function withGuideLayers(raw: GuidedPt[], cleaned: Pt[], base: string): GuidedPt[] {
  const { changes } = layerChanges(raw, base)
  const out: GuidedPt[] = cleaned.map((q) => ({ x: q.x, y: q.y }))
  for (const c of changes) {
    if (out.some((q) => dist(q, c.at) < 1e-6)) continue
    const k = out.findIndex((q, j) => j + 1 < out.length && pointSegDist(c.at, q, out[j + 1]!) < 1e-6)
    if (k >= 0) out.splice(k + 1, 0, { x: c.at.x, y: c.at.y })
  }
  const segs = guideSegmentLayers(raw, out, base)
  return out.map((q, i) => ({ ...q, layer: segs[Math.min(i, segs.length - 1)]! }))
}

/** The layer of each segment of a cleaned guide, from the drawn one's vertices (a collinear layer change the cleaning dropped is found by position). */
export function guideSegmentLayers(raw: GuidedPt[], cleaned: Pt[], base: string): string[] {
  const { layers } = layerChanges(raw, base)
  return cleaned.slice(0, -1).map((a, i) => {
    const b = cleaned[i + 1]!
    const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
    const k = raw.findIndex((r, j) => j + 1 < raw.length && pointSegDist(m, r, raw[j + 1]!) < 1e-6)
    return k >= 0 ? layers[k]! : base
  })
}

/**
 * The guides planner: the drawn lines are the tree. Connect each line to the nearest straight it can
 * reach square (room for its exit and jog beside the lanes there, no pad in the way, no other guide
 * crossed, within maxUncoupled, clear of corners), count each arm's lanes, and reconnect with corners
 * sized for those counts until nothing moves. The order then follows leaves-up from the taps.
 */
function guidesPlan(
  rb: ResolvedBundle,
  lines: Pt[][],
  starts: TreeStart[],
  shapes: RectShape[],
  k: {
    cornerFor: (n: number) => number; lmin: number; jog: number; N: number; slots: string[]; skewLimit?: number
    /** Each straight's layer (per line, per segment), when the guides name layers or `tree.layers` is set. */
    straightLayers?: string[][]
    /** Straights no line may tap (the trunk from its first layer change on: stage 1 has no taps there). */
    tapClosed?: (node: number, i: number) => boolean
    /** A tap onto a straight on another layer than its pad's: what its via costs, in mm. */
    viaCost?: number
    /**
     * Pads too close to the trunk for a square exit may still tap it: stage 1 slides the trunk so their lane
     * runs through the pad (an end-on join, see slide.ts). Off with `slide: false`.
     */
    endOnTrunk?: boolean
  },
  validate?: (plan: TreePlan) => { names: string[]; message: string; error?: GuidedLanesError } | undefined,
  fixed: { key: string; a: Pt; b: Pt }[] = [],
): TreePlan {
  /**
   * What stage 1 refused: a line's tap at one spot of a straight ("line|node|straight|t"), then, the
   * second time on that straight, the whole straight ("line|node|straight").
   */
  const banned = new Set<string>()
  /** The last thing stage 1 said against each line's taps. */
  const lastRefusal = new Map<string, string>()
  /** The same, as the error stage 1 threw (attached to TREE_NO_ROUTE as `stage1`). */
  const lastError = new Map<string, GuidedLanesError>()
  const pickOf = new Map<string, { node: number; i: number; cost: number; spot: string }>()
  const spotOf = (key: string, node: number, i: number, t: number) => `${key}|${node}|${i}|${t.toFixed(3)}`
  const tree = treeParents(lines)
  if ("error" in tree) return fail("TAP_OFF_PATH", rb, `branch ${tree.line - 1} doesn't end on the path or another branch`, `branch ${tree.line - 1}`)
  const parents = tree.parents
  const w = rb.width
  const p = rb.pitch
  const straights = lines.flatMap((line, node) => line.slice(0, -1).map((C, i) => ({ node, i, C, D: line[i + 1]! })))
  /** A line's way onto the tree: optionally out along the straight to a bend B, then square to F on it. */
  type Pick = { node: number; i: number; F: Pt; lat: number; B?: Pt; cost: number }
  // Lanes each line carries: its own taps plus every branch below it.
  const counts = (picks: (Pick | undefined)[]) => {
    const own = lines.map((_, n) => picks.filter((q) => q?.node === n).length)
    const total = (n: number): number => own[n]! + lines.reduce((a, _, c) => a + (parents[c] === n ? total(c) : 0), 0)
    return lines.map((_, n) => total(n))
  }
  /** Stubs already placed this round (other lines' copper to keep clear of). */
  let placed: { key: string; a: Pt; b: Pt }[] = []
  /** What a stub a-b of line s runs into, as words (undefined: nothing). */
  const blockerOf = (s: TreeStart, a: Pt, b: Pt, st: (typeof straights)[number]): string | undefined => {
    const q = placed.find((q) => q.key !== s.key && segSegDist(a, b, q.a, q.b) - w < rb.clearance - 1e-6)
    if (q) return `the stub of line ${q.key} near ${fmt(q.a)}`
    const oi = shapes.findIndex((sh, oi) => !s.own.has(oi) && segShapeDist(a, b, sh) - w / 2 < rb.clearance - 1e-6)
    if (oi >= 0) return `the pad/obstacle at ${fmt(shapes[oi]!.center)}`
    const o = straights.find((o) => o !== st && segSegDist(a, b, o.C, o.D) < 1e-6 && pointSegDist(b, o.C, o.D) > 1e-6)
    if (o) return `another guide's straight from ${fmt(o.C)} to ${fmt(o.D)}`
    return undefined
  }
  const clearOf = (s: TreeStart, a: Pt, b: Pt, st: (typeof straights)[number]) => !blockerOf(s, a, b, st)
  // A bend costs this much more than its length; the out-run is tried in these steps.
  const bendCost = 2
  const outs = [0, ...Array.from({ length: 16 }, (_, j) => (j + 1) * 0.5).flatMap((a) => [a, -a])]
  /**
   * Skew term (buses with maxLengthSkew): the longest line's estimated length from the last round. A way in
   * that leaves its line more than the limit short of it costs the shortfall, so a short line prefers a
   * spot that evens the lengths (a farther straight, or an out-run back along it) where one is free.
   */
  let longest: number | undefined
  const skewCost = (node: number, F: Pt, wayIn: number) =>
    k.skewLimit === undefined || longest === undefined ? 0 : Math.max(0, longest - k.skewLimit - estimateLine(lines, parents, node, F, wayIn))
  const pick = (s: TreeStart, carry: number[]): Pick | undefined => {
    let best: Pick | undefined
    for (const st of straights) {
      const { node, i, C, D } = st
      const L = dist(C, D)
      if (L < 1e-9 || banned.has(`${s.key}|${node}|${i}`)) continue
      // Layers: a straight on one of the pad's layers costs its way in; one on another layer a via more
      // (the stub runs on the pad's layer and drops through a via beside the lanes, as vias: "auto" does).
      if (k.tapClosed?.(node, i)) continue
      const sl = k.straightLayers?.[node]?.[i]
      const via = sl !== undefined && s.layerNames !== undefined && !s.layerNames.includes(sl) ? k.viaCost ?? 3 : 0
      const u = dir(C, D)
      const t0 = dot(sub(s.pos, C), u)
      const lat = dot(sub(s.pos, C), perpLeft(u))
      const n = Math.max(1, carry[node]!)
      // Clear of the corner cuts at either end (a line's own first point has none).
      const cut = Math.SQRT1_2 * k.cornerFor(node === 0 ? k.N : n) + k.lmin
      const line = lines[node]!
      const lo = i === 0 ? 0 : cut
      // A branch's last straight also loses the parent's lanes it merges into, and its tap's jog.
      const merge = node > 0 && i === line.length - 2 ? ((Math.max(1, carry[parents[node]!]!) - 1) * p) / 2 + k.jog : 0
      const hi = L - (i === line.length - 2 && node === 0 ? 0 : cut + merge)
      const e = mul(perpLeft(u), -Math.sign(lat))
      // Room for the exit and jog only: how far out the lane sits is stage 1's check.
      const band = k.lmin + k.jog
      if (Math.abs(lat) > rb.maxUncoupled) continue
      for (const a of outs) {
        const t = t0 + a
        const F = add(C, mul(u, t))
        const cost = Math.abs(lat) + Math.abs(a) + (a ? bendCost : 0) + via + skewCost(node, F, Math.abs(lat) + Math.abs(a))
        if (t < lo || t > hi || (best && cost >= best.cost) || banned.has(spotOf(s.key, node, i, t))) continue
        if (!a) {
          const close = Math.abs(lat) < s.half(e) + band
          if ((close && !(k.endOnTrunk && node === 0 && Math.abs(lat) > 1e-6)) || !clearOf(s, s.pos, F, st)) continue
          best = { node, i, F, lat, cost }
          continue
        }
        // Out along the straight first: the pad's own exit, then a bend, then square onto the straight.
        const B = add(s.pos, mul(u, a))
        if (Math.abs(a) < s.half(mul(u, Math.sign(a))) + k.lmin || Math.abs(lat) < w / 2 + band) continue
        if (!clearOf(s, s.pos, B, st) || !clearOf(s, B, F, st)) continue
        best = { node, i, F, lat, B, cost }
      }
    }
    return best
  }
  const nameOf = (node: number) => (node === 0 ? "the trunk" : `branch ${node - 1}`)
  /** Why line s found no straight, in words with numbers: the nearest straight and the check that refused it. */
  const whyLost = (s: TreeStart, carry: number[]): string => {
    let near: { st: (typeof straights)[number]; d: number } | undefined
    for (const st of straights) {
      const d = pointSegDist(s.pos, st.C, st.D)
      if (dist(st.C, st.D) > 1e-9 && (!near || d < near.d - 1e-9)) near = { st, d }
    }
    if (!near) return "there is no guide straight at all"
    const { node, i, C, D } = near.st
    const L = dist(C, D)
    const u = dir(C, D)
    const t0 = dot(sub(s.pos, C), u)
    const lat = dot(sub(s.pos, C), perpLeft(u))
    const n = node === 0 ? k.N : Math.max(1, carry[node]!)
    const where = `the nearest straight (${nameOf(node)}, ${fmt(C)} to ${fmt(D)}) is ${near.d.toFixed(2)} mm away`
    const line = lines[node]!
    const cut = Math.SQRT1_2 * k.cornerFor(n) + k.lmin
    const lo = i === 0 ? 0 : cut
    const merge = node > 0 && i === line.length - 2 ? ((Math.max(1, carry[parents[node]!]!) - 1) * p) / 2 + k.jog : 0
    const hi = L - (i === line.length - 2 && node === 0 ? 0 : cut + merge)
    const e = mul(perpLeft(u), -Math.sign(lat))
    const band = k.lmin + k.jog
    if (Math.abs(lat) > rb.maxUncoupled) {
      // The stub is the pad's distance to the straight plus the run along it to the nearest usable spot.
      const need = Math.abs(lat) + Math.max(0, lo - t0, t0 - hi)
      return `${where}, over maxUncoupled ${+rb.maxUncoupled.toFixed(3)} mm (the way in is ${need.toFixed(2)} mm); raise maxUncoupled to at least ${Math.ceil(need + 1)} mm`
    }
    let inRange = false
    let blocked: string | undefined
    let close: string | undefined
    for (const a of outs) {
      const t = t0 + a
      if (t < lo - 1e-9 || t > hi + 1e-9) continue
      inRange = true
      const F = add(C, mul(u, t))
      const need = (a ? w / 2 : s.half(e)) + band
      if (Math.abs(lat) < need) {
        close ??= `the pad is only ${Math.abs(lat).toFixed(2)} mm from the straight, which needs ${need.toFixed(2)} mm for its exit and jog; draw the guide at least ${(Math.ceil(need * 10) / 10).toFixed(1)} mm from the pad`
        continue
      }
      if (a) {
        const B = add(s.pos, mul(u, a))
        if (Math.abs(a) < s.half(mul(u, Math.sign(a))) + k.lmin) continue
        blocked ??= blockerOf(s, s.pos, B, near.st) ?? blockerOf(s, B, F, near.st)
      } else blocked ??= blockerOf(s, s.pos, F, near.st)
    }
    if (!inRange) return `${where}, but no room for ${n} lane${n > 1 ? "s" : ""} on that straight: its usable stretch (after the corner cuts) is ${Math.max(0, lo).toFixed(2)} to ${hi.toFixed(2)} mm along it of ${L.toFixed(2)}, and the pad's foot is at ${t0.toFixed(2)} mm; lengthen the straight or draw one nearer the pad`
    if (blocked) return `${where}, but its tap is blocked by ${blocked}${blocked.startsWith("the pad") ? "; draw the guide clear of it or move the pad" : ""}`
    return `${where}, but ${close ?? "no tap position along it is clear"}`
  }
  const build = (): TreePlan => {
    let carry = lines.map(() => 1)
    let picks: (Pick | undefined)[] = []
    for (let round = 0; round < 4; round++) {
      // Hardest first: the lines farthest from any arm place their stubs before the easy ones.
    placed = [...fixed]
    const alone = starts.map((s) => pick(s, carry)?.cost ?? Infinity)
    const seq = starts.map((_, si) => si).sort((x, y) => alone[y]! - alone[x]!)
    picks = starts.map(() => undefined)
    for (const si of seq) {
      const s = starts[si]!
      const q = pick(s, carry)
      // The last leg stops short of the guide: lanes run beside it, and stage 1 checks what's there.
      if (q) {
        const from = q.B ?? s.pos
        const F = add(q.F, mul(dir(q.F, from), Math.min(dist(q.F, from), 2 * k.jog + k.lmin)))
        for (const [a, b] of q.B ? [[s.pos, q.B], [q.B, F]] : [[s.pos, F]]) placed.push({ key: s.key, a: a!, b: b! })
      }
      picks[si] = q
    }
      const next = counts(picks)
      // With a skew limit, rebuild once more when the longest line's estimate moved (the picks' skew term uses it).
      const prev = longest
      if (k.skewLimit !== undefined)
        longest = Math.max(0, ...picks.flatMap((q, si) => (q ? [estimateLine(lines, parents, q.node, q.F, Math.abs(q.lat) + (q.B ? dist(starts[si]!.pos, q.B) : 0))] : [])))
      const settled = k.skewLimit === undefined || (prev !== undefined && Math.abs(prev - longest!) < 1e-6)
      if (next.every((c, n) => c === carry[n]) && settled) break
      carry = next
    }
    const lost = starts.find((_, si) => !picks[si])
    if (lost) {
      const refused = lastRefusal.get(lost.key)
      const why = refused ? `stage 1 refused every straight it tried (last: ${refused})` : whyLost(lost, carry)
      fail("TREE_NO_ROUTE", rb, `no guide straight beside pad ${lost.key} has room for its tap: ${why}. Draw a guide nearer the pad, give the bundle more room, or raise maxUncoupled`, lost.key, { stage1: lastError.get(lost.key) })
    }
    // Drop arms nothing reaches and the leading straights of each arm before its first joiner.
    const used = counts(picks).map((c) => c > 0)
    const firstUse = lines.map((line, n) => {
      let f = line.length - 2
      picks.forEach((q) => { if (q!.node === n) f = Math.min(f, q!.i) })
      lines.forEach((bl, c) => {
        if (parents[c] === n && used[c]) f = Math.min(f, along(line, bl[bl.length - 1]!).k)
      })
      return n === 0 ? 0 : f
    })
    const tapPoints: Record<string, Pt> = {}
    starts.forEach((s, si) => (tapPoints[s.key] = picks[si]!.F))
    const branches = lines.slice(1).map((l, b) => l.slice(firstUse[b + 1]!)).filter((_, b) => used[b + 1])
    const kept = [lines[0]!, ...branches]
    const kp = treeParents(kept) as { parents: number[] }
    pickOf.clear()
    starts.forEach((x, si) => {
      const q = picks[si]!
      const st = straights.find((o) => o.node === q.node && o.i === q.i)!
      pickOf.set(x.key, { ...q, spot: spotOf(x.key, q.node, q.i, dot(sub(q.F, st.C), dir(st.C, st.D))) })
    })
    const approach: Record<string, Pt[]> = {}
    starts.forEach((s, si) => { if (picks[si]!.B) approach[s.key] = [picks[si]!.B!] })
    const taps = starts.map((s) => ({ key: s.key, ...locateTap(kept, picks[starts.indexOf(s)]!.B ?? s.pos, tapPoints[s.key])! }))
    const order = nodeOrders(kept, kp.parents, taps)[0]!
    const cost = picks.reduce((a, q) => a + q!.cost, 0)
  return { order, path: lines[0]!, branches, tapPoints, approach, cost, rounds: 0, slots: k.slots }
  }
  // Route each tree with stage 1; a line it refuses gives up that straight and the tree is rebuilt.
  // Every pass bans a spot or a straight, so there are finitely many; the cap is a backstop, and giving
  // up reports what stage 1 last said about the line.
  const giveUp = (bad: string, why: string): never => {
    const said = lastRefusal.get(bad)
    return fail("TREE_NO_ROUTE", rb, `no guide straight beside pad ${bad} has room for its tap: ${why}${said ? ` (stage 1 said: ${said})` : ""}. Draw a guide nearer the pad, give the bundle more room, or raise maxUncoupled`, bad, { stage1: lastError.get(bad) })
  }
  const cap = 8 * starts.length + 8
  for (let tries = 0; ; tries++) {
    const plan = build()
    const named = validate?.(plan)
    if (!named) return plan
    // Of the lines it names, the one with the longest way in gives up its straight.
    const costOf = (n: string) => pickOf.get(n)?.cost ?? -1
    // Ties go to the smaller name, so the choice doesn't depend on the lane order (a mirrored board reverses it).
    const bad = named.names.reduce((m, n) => (costOf(n) > costOf(m) || (costOf(n) === costOf(m) && n < m) ? n : m))
    lastRefusal.set(bad, named.message)
    if (named.error) lastError.set(bad, named.error)
    const q = pickOf.get(bad)
    if (!q) return giveUp(bad, "stage 1 refused the tree and the refusal could not be pinned on a tap")
    if (tries >= cap) return giveUp(bad, `gave up after ${tries + 1} rebuilds`)
    const whole = `${bad}|${q.node}|${q.i}`
    const next = [...banned].some((b) => b.startsWith(`${whole}|`)) ? whole : q.spot
    if (banned.has(next)) return giveUp(bad, "stage 1 refused the same straight again")
    banned.add(next)
  }
}

/** The connection a stage-1 error is about: the first one named where it happened (else in the message). */
function culprit(err: GuidedLanesError, names: string[]): string | undefined {
  for (const text of [err.at ?? "", err.message]) {
    let best: { at: number; name: string } | undefined
    for (const name of names) {
      const m = new RegExp(`(^|[^\\w])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w])`).exec(text)
      if (m && (!best || m.index < best.at || (m.index === best.at && name.length > best.name.length))) best = { at: m.index, name }
    }
    if (best) return best.name
  }
  return undefined
}

export interface RouteContext {
  srj: SimpleRouteJsonInput
  /** Copper from bundles routed earlier in this phase. */
  routed: CopperSeg[]
  /** Places a split bundle's via rows (src/split.ts); default `placeViaRow` (src/viarow.ts). */
  viaRow?: ViaRowFn
  /** The phase's stackup, when known: via barrel lengths for the planners' via cost, lane delays. */
  stackup?: Stackup
  /** Delay per mm by layer (ps/mm); default src/delay.ts's `defaultDelayPerMm` (the impedance solver's). */
  delayPerMm?: DelayPerMmFn
  /**
   * Set on the last try of a bundle refused for jogs under the minimum segment (D-040): a stub whose 45° jog would
   * be that short joins its lane at a shallower angle instead, the minimum long; each such stub is listed here.
   */
  shallowJogs?: string[]
}

/**
 * Stage 1 on a tree a planner found (or a relaxed copy of one): the plan's path, branches, taps, vias and
 * same-net joins become the bundle's, and the bundle is routed as drawn. `tweak` may change the bundle config
 * stage 1 gets (the pipeline's tune step).
 */
export function routePlan(ctx: RouteContext, cfg: BundleConfig, plan: StagePlan, index: number, tweak: (c: BundleConfig) => BundleConfig = (c) => c): RoutedBundle {
  const { srj } = ctx
  const rb = resolveBundle(srj, cfg, index)
  const joins = plan.joins ?? {}
  const joinSegs = Object.entries(joins).flatMap(([name, lines]) => lines.map((l) => ({ name, l })))
  const joinCopper: CopperSeg[] = joinSegs.flatMap(({ name, l }) => l.slice(0, -1).map((a, i) => ({ a, b: l[i + 1]!, width: rb.width, layer: rb.layer, connection: name, bundle: rb.label, role: "extra" as const })))
  const inner = routeBundle({ ...ctx, srj: withTaps(srj, plan.netPoints ?? {}), routed: [...ctx.routed, ...joinCopper] }, tweak(stageConfig({ ...cfg, ...(cfg.maxUncoupled === undefined && plan.maxUncoupledUsed !== undefined && rb.kind === "bus" ? { maxUncoupled: plan.maxUncoupledUsed } : {}) }, plan)), index)
  const routed = { ...inner, traces: [...inner.traces, ...joinSegs.map(({ name, l }, k) => toTrace(`${name}_guided_join_${k}`, name, l, rb.width, rb.layer))], copper: [...inner.copper, ...joinCopper] }
  return { ...routed, tree: plan, report: { ...routed.report, tree: { path: tidyPlan(plan).path, branches: tidyPlan(plan).branches, tapPoints: plan.tapPoints, cost: plan.cost, rounds: plan.rounds, maxUncoupledUsed: plan.maxUncoupledUsed, ...(plan.attempts ? { attempts: plan.attempts } : {}) } } }
}

/**
 * Fanout exits too close for a via each, on a pitch too tight for a via on each lane: route the bundle on the
 * exits' layer for a stretch of its first (or last) straight and change layer there through a via row, by
 * adding a layer-change vertex to the guide. Tries a few distances from the path end; returns the first route,
 * or the last refusal.
 */
function rowFromExits(ctx: RouteContext, cfg: BundleConfig, index: number, end: "start" | "end", exitLayer: string, bundleLayer: string): RoutedBundle | GuidedLanesError {
  const gp = cfg.path as GuidedPt[]
  const A = end === "start" ? gp[0]! : gp[gp.length - 1]!
  const B = end === "start" ? gp[1]! : gp[gp.length - 2]!
  const L = dist(A, B)
  let last: GuidedLanesError = new GuidedLanesError("SEGMENT_TOO_SHORT", bundleLabel(cfg, index), `the guide's ${end} straight is ${L.toFixed(2)} mm, too short for a via row`, `${end} of the path`)
  for (const D of [2, 3, 4, 6, 8, 12]) {
    if (D > L - 1) break
    const V = add(A, mul(dir(A, B), D))
    const path: GuidedPt[] =
      end === "start"
        ? [{ x: A.x, y: A.y, layer: exitLayer }, { x: V.x, y: V.y, layer: bundleLayer }, ...gp.slice(1)]
        : [...gp.slice(0, -1), { x: V.x, y: V.y, layer: exitLayer }, { x: A.x, y: A.y, layer: exitLayer }]
    try {
      const r = routeBundle(ctx, { ...cfg, ...(end === "start" ? { layer: exitLayer } : {}), path }, index)
      r.report.warnings.push(
        `fanout exits on ${exitLayer} sit too close for a via each and the pitch is too tight for one on each lane, so the bundle runs on ${exitLayer} for ${D} mm from its ${end} and changes layer through a via row there`,
      )
      return r
    } catch (err) {
      if (!(err instanceof GuidedLanesError)) throw err
      last = err
    }
  }
  return last
}

/**
 * Route one bundle. A direct-entry bundle on a drawn guide that fails only on jogs under the minimum segment
 * (its end a hair off the pads) is snapped: that end's last straight shifts sideways and the bundle routes again
 * (see snap.ts). The report says how far each end moved (`snapped`).
 */
export function routeBundle(ctx: RouteContext, cfg: BundleConfig, index: number): RoutedBundle {
  try {
    return routeBundleOnce(ctx, cfg, index)
  } catch (err) {
    const snapped = snapAndRetry(ctx, cfg, index, err)
    if (snapped) return snapped
    const slid = slideAndRetry(ctx, cfg, index, err)
    if (slid) return slid
    const shallow = shallowAndRetry(ctx, cfg, index, err)
    if (shallow) return shallow
    throw err
  }
}

/**
 * Last try for a bundle refused for jogs under the minimum segment that snapping didn't clear (a bus at another
 * pitch than its pads, D-040): route again with those stubs joining their lanes at a shallower angle than 45°, the
 * minimum segment long. The report lists them (`shallowJogs`). A bundle that routes at 45° never gets here, nor
 * one with `snap: false` (it refuses, as before).
 */
function shallowAndRetry(ctx: RouteContext, cfg: BundleConfig, index: number, first: unknown): RoutedBundle | undefined {
  if (ctx.shallowJogs || cfg.snap === false || !(first instanceof GuidedLanesError) || !shortJogs(first).length) return undefined
  const shallowJogs: string[] = []
  try {
    const r = routeBundleOnce({ ...ctx, shallowJogs }, cfg, index)
    if (shallowJogs.length) r.report.shallowJogs = [...new Set(shallowJogs)]
    return r
  } catch (e) {
    if (!(e instanceof GuidedLanesError)) throw e
    return undefined
  }
}

/**
 * A tap tree's lanes refused beside pads that sit inside the band: slide the trunk off them and route again
 * (see slide.ts), a few times at most, each time from the last try's refusals. The report says by how much (`slid`).
 */
function slideAndRetry(ctx: RouteContext, cfg: BundleConfig, index: number, first: unknown): RoutedBundle | undefined {
  if (!(first instanceof GuidedLanesError) || !slideable(first)) return undefined
  if (cfg.tree || cfg.entry !== "taps" || !cfg.path || cfg.path.length < 2 || cfg.slide === false) return undefined
  const rb = resolveBundle(ctx.srj, cfg, index)
  const pads = new Map<string, SlidePad>()
  for (const o of ctx.srj.obstacles) {
    const port = o.circuitJsonMetadata?.pcb_port_id
    if (port !== undefined && o.type === "rect" && o.layers.includes(rb.layer)) pads.set(String(port), { center: o.center, width: o.width, height: o.height })
  }
  // Breadth-first over slides, smallest first at each depth (each try is one more route of the bundle).
  type At = { path: GuidedPt[]; branches?: GuidedPt[][]; tapPoints?: Record<string, Pt> }
  let queue: { at: At; err: GuidedLanesError; by: number }[] = [{ at: { path: cfg.path, branches: cfg.branches, tapPoints: cfg.tapPoints }, err: first, by: 0 }]
  let tries = 0
  for (let depth = 0; depth < SLIDE_DEPTH && queue.length; depth++) {
    const next: typeof queue = []
    for (const { at, err, by } of queue)
      for (const moved of slideTrunk(err, { ...at, width: rb.width, clearance: rb.clearance, lmin: minSegmentLength(rb.width), pad: (p) => pads.get(p) })) {
        if (tries++ >= SLIDE_TRIES) return undefined
        const to: At = { path: moved.path, branches: moved.branches, tapPoints: moved.tapPoints }
        try {
          const r = routeBundleOnce(ctx, { ...cfg, ...to }, index)
          r.report.slid = { by: Math.round((by + moved.by) * 1e4) / 1e4, why: first.message, path: to.path, ...(to.branches?.length ? { branches: to.branches } : {}) }
          return r
        } catch (e) {
          if (!(e instanceof GuidedLanesError)) throw e
          if (slideable(e)) next.push({ at: to, err: e, by: by + moved.by })
        }
      }
    queue = next
  }
  return undefined
}

function snapAndRetry(ctx: RouteContext, cfg: BundleConfig, index: number, first: unknown): RoutedBundle | undefined {
  if (!(first instanceof GuidedLanesError) || first.code !== "SEGMENT_TOO_SHORT") return undefined
  if (cfg.tree || (cfg.entry ?? "direct") !== "direct" || !cfg.path || cfg.path.length < 2 || cfg.snap === false) return undefined
  const lmin = minSegmentLength(resolveBundle(ctx.srj, cfg, index).width)
  const path0 = cfg.path
  // Breadth-first over shifts of the end nearest each failing jog (each try is one more route of the bundle), so
  // a one-shift fix is always found before a deeper one.
  let tries = 0
  let queue: { path: GuidedPt[]; err: GuidedLanesError; shifts: [number, number] }[] = [{ path: path0, err: first, shifts: [0, 0] }]
  for (let depth = 0; depth < 3 && queue.length; depth++) {
    const next: typeof queue = []
    for (const { path, err, shifts } of queue) {
      const jogs = shortJogs(err)
      if (!jogs.length) continue
      const A = path[0]!
      const B = path[path.length - 1]!
      const endOf = (q: Pt): 0 | 1 => (dist(q, A) <= dist(q, B) ? 0 : 1)
      const end = endOf(jogs[0]!.at)
      for (const d of snapCandidates(jogs.filter((j) => endOf(j.at) === end), lmin)) {
        const moved = shiftEnd(path, end, d, lmin)
        if (!moved) continue
        if (tries++ >= SNAP_TRIES) return undefined
        const s: [number, number] = end === 0 ? [shifts[0] + d, shifts[1]] : [shifts[0], shifts[1] + d]
        try {
          const r = routeBundleOnce(ctx, { ...cfg, path: moved }, index)
          r.report.snapped = { start: Math.round(s[0] * 1e4) / 1e4, end: Math.round(s[1] * 1e4) / 1e4 }
          return r
        } catch (e) {
          if (e instanceof GuidedLanesError && e.code === "SEGMENT_TOO_SHORT" && e.segment) next.push({ path: moved, err: e, shifts: s })
          // The jog is gone but the guide fails on something else: keep the first such shift as a local fix
          // (src/local-fix.ts). It moves the loop on to the next refusal instead of the same short jog again.
          else if (e instanceof GuidedLanesError && !first.snapTried)
            first.snapTried = {
              why: `shift the guide's ${s[0] && s[1] ? "ends" : s[0] ? "start" : "end"} sideways (${[s[0] && `start ${+s[0].toFixed(4)} mm`, s[1] && `end ${+s[1].toFixed(4)} mm`].filter(Boolean).join(", ")}, + is left looking along the guide) onto the pads, which clears the short jog; routed that way it then fails ${e.code}${e.at ? ` at ${e.at}` : ""}`,
              moves: movesOf(path0, moved),
            }
        }
      }
    }
    queue = next
  }
  return undefined
}

/** Route one bundle on its guide as given: trees go to the planner; tapered taps and T ends fall back when they fail. */
function routeBundleOnce(ctx: RouteContext, cfg: BundleConfig, index: number): RoutedBundle {
  if (cfg.tree) {
    const rb = resolveBundle(ctx.srj, cfg, index)
    return routePlan(ctx, cfg, planFor(ctx, cfg, rb, cfg.entry ?? "direct", index), index)
  }
  // Tapered taps (src/taper.ts): if the tapered lanes fail a check, route with every lane in its final slot.
  // T ends (src/tee.ts) likewise: if a T fails a check, the bundle is routed with its usual stubs there.
  const group = cfg.entry === "taps" ? (cfg.taper === undefined ? DEFAULT_TAPER : cfg.taper || 0) : 0
  const tees: TeeEnd[] = cfg.tee === true ? ["start", "end"] : cfg.tee === "start" || cfg.tee === "end" ? [cfg.tee] : []
  let teeFailed: string | undefined
  if (tees.length) {
    const state = { jogs: 0, tees: 0 }
    try {
      return routeStage1(ctx, cfg, index, { taperGroup: group, tees }, state)
    } catch (e) {
      if (!(e instanceof GuidedLanesError)) throw e
      // No T was planned (each end refused one): route as if tee were off, tapered-taps fallback included.
      if (state.tees) teeFailed = `${e.code}: ${e.message}`
    }
  }
  const withTee = (r: RoutedBundle) => {
    if (teeFailed) r.report.tee = { ...r.report.tee, fallback: teeFailed }
    return r
  }
  const state = { jogs: 0, tees: 0 }
  try {
    return withTee(routeStage1(ctx, cfg, index, { taperGroup: group, tees: [] }, state))
  } catch (e) {
    if (!(e instanceof GuidedLanesError) || !state.jogs) throw e
    // Leave out the last groups' jogs, a few at a time, before giving up on tapering: one jog too many can
    // bring a lane onto a pad the tapered lanes run past.
    const why = `${e.code}: ${e.message}`
    for (let n = 1; n < state.jogs && n <= TAPER_DROP_TRIES; n++) {
      try {
        return withTee(routeStage1(ctx, cfg, index, { taperGroup: group, tees: [], taperDrop: { n, why } }, { jogs: 0, tees: 0 }))
      } catch (e2) {
        if (!(e2 instanceof GuidedLanesError)) throw e2
      }
    }
    const r = routeStage1(ctx, cfg, index, { taperGroup: 0, tees: [] }, { jogs: 0, tees: 0 })
    r.report.taper = { group, jogs: [], untapered: `${e.code}: ${e.message}` }
    return withTee(r)
  }
}

type TeeEnd = "start" | "end"

/** How many of the last jogs a failed tapered bundle leaves out, one more per retry, before routing untapered. */
const TAPER_DROP_TRIES = 2

/** Taps per jog when a tap bundle doesn't set `taper`. */
export const DEFAULT_TAPER = 3

type Stage1Opts = { taperGroup: number; tees: TeeEnd[]; taperDrop?: { n: number; why: string } }

/** Stage 1 on one guide; the route keeps the config it was routed from (`used`, what `report.guide` is read from). */
function routeStage1(ctx: RouteContext, cfg: BundleConfig, index: number, opts: Stage1Opts, taperState: { jogs: number; tees: number }): RoutedBundle {
  return { ...routeStage1Once(ctx, cfg, index, opts, taperState), used: cfg }
}

function routeStage1Once(ctx: RouteContext, cfg: BundleConfig, index: number, opts: Stage1Opts, taperState: { jogs: number; tees: number }): RoutedBundle {
  const { taperGroup } = opts
  const { srj } = ctx
  const rb = resolveBundle(srj, cfg, index)
  const entry = cfg.entry ?? "direct"
  const N = rb.connections.length
  const w = rb.width
  const p = rb.pitch
  const lmin = minSegmentLength(w)

  if (N > 1 && p - w < Math.min(rb.clearance, rb.gap ?? Infinity) - 1e-9)
    fail("PITCH_TOO_SMALL", rb, `pitch ${p.toFixed(3)} mm leaves ${(p - w).toFixed(3)} mm between ${w} mm lanes, under the ${rb.clearance} mm clearance`)

  // Pads for every lane.
  // With tap vias, a start pad may sit on the other layer only: its layer is checked once its via is known.
  // A tap tree that changes layer anywhere (a via row on the trunk before taps, or on a branch): each tap's pad
  // is checked against the layer its line runs on where it joins, once the lines' layers are known.
  const layeredTree =
    entry === "taps" &&
    ((cfg.branches ?? []).some((br) => br.some((q) => q.layer !== undefined)) || (cfg.path ? layerChanges(cfg.path, rb.layer).changes.length > 0 : false))
  const deferLayers = entry === "taps" && (cfg.vias !== undefined || layeredTree)
  // Layer changes on the path (Phase 3): the far end's pads are on the path's last layer.
  const endLayer = cfg.path ? layerChanges(cfg.path, rb.layer).layers[cfg.path.length - 1]! : rb.layer
  const splitEnds = endLayer !== rb.layer
  const padsByConn = new Map(rb.connections.map((c) => [c.name, padsOf(srj, c, rb, entry, !deferLayers && !splitEnds && !rb.layers)]))
  // A split bundle's pads may be on either of its layers (a lane changes layer near a pad that isn't on its own).
  if (rb.layers)
    for (const pads of padsByConn.values())
      for (const pad of pads)
        if (!rb.layers.some((l) => pad.layers.includes(l) || pad.point.layer === l))
          fail("LAYER_MISMATCH", rb, `pad ${pad.label} is on ${pad.layers.join("/")}, the bundle is on ${rb.layers.join(" and ")}`, pad.label)
  const onLayer = (pad: Pad, layer: string) => pad.layers.includes(layer) || pad.point.layer === layer
  const onBundleLayer = (pad: Pad) => onLayer(pad, rb.layer)
  const layerMismatch = (pad: Pad, layer = rb.layer) =>
    fail("LAYER_MISMATCH", rb, `pad ${pad.label} is on ${pad.layers.join("/")}, the bundle ${layer === rb.layer ? "is" : "ends"} on ${layer}`, pad.label)
  for (const [name, pads] of padsByConn)
    if (pads.length < 2) fail("MULTI_DROP_NET", rb, `connection ${name} has ${pads.length} pad(s); a lane needs one at each end`, name)

  // Step 2: the centerline (default: a straight line between the two pad-group centres).
  let rawPath = cfg.path
  if (!rawPath) {
    const first = padsByConn.get(rb.connections[0]!.name)!
    let A = first[0]!.pos
    let B = first[1]!.pos
    for (const x of first) for (const y of first) if (dist(x.pos, y.pos) > dist(A, B)) [A, B] = [x.pos, y.pos]
    const starts: Pt[] = []
    const ends: Pt[] = []
    for (const pads of padsByConn.values()) {
      for (const pad of pads) (dist(pad.pos, A) <= dist(pad.pos, B) ? starts : ends).push(pad.pos)
    }
    rawPath = [centroid(starts), centroid(ends)]
  }
  const geometry = cfg.geometry ?? "45"
  const guided = cleanPath(rawPath, rb, geometry)
  // Where the bundle changes layer: a via row centres on each change (src/viarow.ts). The corner work below
  // runs on the path without those vertices (each sits on a straight).
  const { changes } = layerChanges(guided, rb.layer)
  const path = changes.length ? removeCollinear(guided.map((q) => ({ x: q.x, y: q.y }))) : guided
  const P0 = path[0]!
  const Pn = path[path.length - 1]!

  // Assign each lane's pads to the start or the far end; extra pads must sit in a tight cluster.
  const clusterRadius = Math.max(3 * p, 2.5)
  const taps = entry === "taps"
  const lanes: LanePlan[] = rb.connections.map((conn) => {
    const pads = padsByConn.get(conn.name)!
    let startPads = pads.filter((x) => dist(x.pos, P0) <= dist(x.pos, Pn))
    let endPads = pads.filter((x) => dist(x.pos, P0) > dist(x.pos, Pn))
    if (!taps && pads.length === 2 && (!startPads.length || !endPads.length)) {
      // Both pads nearer the same end (ends close together or side by side): the one relatively nearer the
      // start starts.
      const rel = (x: Pad) => dist(x.pos, P0) - dist(x.pos, Pn)
      const [s, e] = rel(pads[0]!) <= rel(pads[1]!) ? [pads[0]!, pads[1]!] : [pads[1]!, pads[0]!]
      startPads = [s]
      endPads = [e]
    }
    if (taps) {
      // Taps sit anywhere along the path: the end pad is the one nearest the path end, the start is the other.
      const term = pads.reduce((m, x) => (dist(x.pos, Pn) < dist(m.pos, Pn) ? x : m))
      endPads = pads.filter((x) => dist(x.pos, term.pos) <= clusterRadius)
      startPads = pads.filter((x) => !endPads.includes(x))
      if (startPads.length > 1)
        fail("MULTI_DROP_NET", rb, `connection ${conn.name} has ${startPads.length} pads away from the path end; a tap lane has one`, conn.name)
    }
    if (!startPads.length || !endPads.length)
      fail("MULTI_DROP_NET", rb, `connection ${conn.name} has no pad at the ${startPads.length ? "far" : "start"} end of the path`, conn.name)
    const start = startPads.reduce((m, x) => (dist(x.pos, P0) < dist(m.pos, P0) ? x : m))
    const end = endPads.reduce((m, x) => (dist(x.pos, Pn) < dist(m.pos, Pn) ? x : m))
    for (const [group, term] of [[startPads, start], [endPads, end]] as const)
      for (const x of group)
        if (dist(x.pos, term.pos) > clusterRadius)
          fail("MULTI_DROP_NET", rb, `pad ${x.label} is ${dist(x.pos, term.pos).toFixed(2)} mm from the lane's end pad, not at either end`, x.label)
    if (splitEnds) {
      // A fanout exit on another layer takes a via of its own (below), on boards with two layers.
      const viaExit = (pad: Pad) => entry === "fanout" && isFanoutExit(pad) && rb.rules.layerCount >= 2
      if (!deferLayers) for (const pad of startPads) if (!onBundleLayer(pad) && !viaExit(pad)) layerMismatch(pad)
      for (const pad of endPads) if (!onLayer(pad, endLayer) && !viaExit(pad)) layerMismatch(pad, endLayer)
    }
    return { conn, startPads, endPads, start, end }
  })
  // Free pins (the planner checking a tree): line freeEnds.order[i] lands on the pad slots[i] is wired to.
  const free = (cfg as { freeEnds?: { order: string[]; slots: string[] } }).freeEnds
  if (free) {
    const was = new Map(lanes.map((l) => [l.conn.name, { ...l }]))
    free.order.forEach((name, i) => {
      const l = lanes.find((x) => x.conn.name === name)!
      const o = was.get(free.slots[i]!)!
      Object.assign(l, { end: o.end, endPads: o.endPads })
    })
  }

  // Each pad's exit direction, checked before ordering: an ambiguous pad cluster has no meaningful order.
  const u0 = dir(path[0]!, path[1]!)
  const uN = dir(path[path.length - 1]!, path[path.length - 2]!)

  // Fanout exits (src/fanout.ts): lanes keep the exits' order along the fanout's edge, and an exit on
  // another layer than the bundle changes layer through a via of its own.
  const exitVia = new Map<Pad, { layer: string; place: ExitViaPlace }>()
  // A split bundle (layers) takes each exit on whichever of its layers it is, and changes layer in its own rows.
  if (entry === "fanout" && !rb.layers)
    for (const [end, u] of [["start", u0], ["end", uN]] as const) {
      const group = lanes.map((l) => l[end]).filter(isFanoutExit)
      if (!group.length) continue
      if (group.length === lanes.length) {
        const cross = crossingExits(srj.obstacles, group.map((g) => ({ key: g.label, pos: g.pos })), u)
        if (cross)
          fail("FANOUT_EXITS_CROSS", rb, `fanout exits ${cross[0]} and ${cross[1]} lie on both sides of the bundle's ${end} in an order that would cross: their order along the fanout's edge differs from their order across the bundle`, `${end} of the path`)
      }
      const here = end === "start" ? rb.layer : endLayer
      const off = group.filter((g) => g.point.layer !== here)
      if (!off.length) continue
      const place = exitViaPlace(group.map((g) => g.pos), {
        pad: rb.viaDiameter,
        viaToVia: rb.rules.viaToVia,
        viaToTrace: rb.rules.viaToTrace,
        traceWidth: Math.max(w, ...(srj.traces ?? []).flatMap((t) => (t.connection_name && rb.connections.some((c) => c.name === t.connection_name) ? t.route.flatMap((r) => (r.route_type === "wire" ? [Number(r.width)] : [])) : []))),
      })
      if (place === "lane" && p - rb.viaDiameter / 2 - w / 2 < rb.rules.viaToTrace - 1e-9) {
        // No room for a via on each lane at this pitch: when every exit at this end is on the other layer,
        // the bundle stays on the exits' layer for a stretch and changes layer through a via row (src/viarow.ts),
        // which fans the lanes out to fit the vias and back in to the exact pitch.
        const viaLayer = String(off[0]!.point.layer)
        const whole = off.length === lanes.length && off.every((g) => g.point.layer === viaLayer)
        const viaRowed = whole && cfg.path && !taps ? rowFromExits(ctx, cfg, index, end, viaLayer, here) : undefined
        if (viaRowed && "traces" in viaRowed) return viaRowed
        fail(
          "PITCH_TOO_SMALL",
          rb,
          `fanout exits on ${viaLayer} sit too close for a via each, and a ${rb.viaDiameter} mm via on a lane at pitch ${p.toFixed(3)} mm leaves ${(p - rb.viaDiameter / 2 - w / 2).toFixed(3)} mm to the next lane, under the ${rb.rules.viaToTrace} mm via clearance${viaRowed ? `; a via row near the ${end} didn't fit either (${viaRowed.message.replace(/\. Fix:.*$/, "")})` : ""}. Raise the pitch, give the guide a straight of room by the exits, or route the fanout on ${here} (fanoutRoutingLayers)`,
          `${end} of the path`,
        )
      }
      for (const g of off) exitVia.set(g, { layer: String(g.point.layer), place })
      const back = fanoutLayerChanges(srj, lanes.filter((l) => off.includes(l[end])).map((l) => l.conn.name))
      if (back.length)
        rb.warnings.push(`${back.length} fanout trace(s) change layer inside the fanout region and their lanes change back at the exits (${back.length} extra via(s)); route the fanout on ${here} (fanoutRoutingLayers) to save them`)
    }

  const exits = new Map<Pad, Pt>()
  const crowd = cfg.inwardExits ? undefined : padCrowd(srj)
  for (const [end, u, towards] of [["start", u0, P0], ["end", uN, Pn]] as const) {
    if (taps && end === "start") continue
    const group = lanes.map((l) => l[end])
    // A guide that starts on the inner side of a chip's pins (as a returned path: "auto" guide that left inward does)
    // leaves them inward there: the outward flip would turn the pads away from their own guide.
    const turned = crowd ? group.filter((pad) => dot(padExitDirection(pad, group, u, towards, rb, geometry === "any-angle", crowd), padExitDirection(pad, group, u, towards, rb, geometry === "any-angle")) < 0) : []
    const inner = turned.length > 0 && turned.every((pad) => insideChip(srj, pad, padExitDirection(pad, group, u, towards, rb, geometry === "any-angle"), towards))
    for (const pad of group) exits.set(pad, padExitDirection(pad, group, u, towards, rb, geometry === "any-angle", inner ? undefined : crowd))
  }
  // Corner ends (src/corner.ts): at a plain end whose pads face more than one way, each pad that doesn't face
  // along the path gets a lead of its own (out of its pad, then turned along the path) before its stub.
  const leads = new Map<Pad, CornerLead>()
  const cornerEnd = { start: false, end: false }
  if (entry === "direct" && geometry !== "any-angle")
    for (const [end, u] of [["start", u0], ["end", uN]] as const) {
      if (taps && end === "start") continue
      const group = lanes.map((l) => l[end])
      const got = cornerLeads(
        group.map((pad) => ({ key: pad, pos: pad.pos, e: exits.get(pad)!, half: padHalfExtent(pad, exits.get(pad)!), reach: (d: Pt) => padHalfExtent(pad, d) })),
        u,
        p,
        lmin,
      )
      if (!got) continue
      cornerEnd[end] = true
      for (const [pad, lead] of got) leads.set(pad, lead)
    }
  // Threaded ends (src/thread.ts): pads behind another row of pads (a two-row header's far row) leave through the
  // gaps between that row's pads, on a lead of their own, as a corner end's side pads do.
  const threaded: Record<"start" | "end", string[]> = { start: [], end: [] }
  if (entry === "direct" && geometry !== "any-angle")
    for (const [which, u, P] of [["start", u0, P0], ["end", uN, Pn]] as const) {
      if (cornerEnd[which] || (taps && which === "start")) continue
      const group = lanes.map((l) => l[which])
      const laneOf = new Map(lanes.map((l) => [l[which], l]))
      const layerHere = which === "start" ? rb.layer : endLayer
      const xs = group.map((g) => g.pos.x)
      const ys = group.map((g) => g.pos.y)
      const box = { minX: Math.min(...xs) - 6, maxX: Math.max(...xs) + 6, minY: Math.min(...ys) - 6, maxY: Math.max(...ys) + 6 }
      const sameNet = netMatcher(srj)
      const padAt = (o: SrjObstacle) => group.find((g) => g.shape && dist(g.pos, o.center) < 1e-6 && o.connectedTo.some((c) => sameNet(c, laneOf.get(g)!.conn.name)))
      const obstacles = srj.obstacles
        .filter((o) => !o.isCopperPour && o.layers.includes(layerHere) && o.center.x > box.minX && o.center.x < box.maxX && o.center.y > box.minY && o.center.y < box.maxY)
        .map((o) => {
          const lanePad = padAt(o)
          return {
            shape: obstacleShape(o),
            gap: o.isNonPlatedHole ? rb.rules.traceToHole : rb.clearance,
            own: (k: unknown) => o.connectedTo.some((c) => sameNet(c, laneOf.get(k as Pad)!.conn.name)),
            ...(lanePad ? { lane: lanePad } : {}),
          }
        })
      // The far end's order, in this end's frame: lane a before lane b there means a on the -m side here.
      const other = which === "start" ? "end" : "start"
      const otherU = which === "start" ? uN : u0
      const otherP = which === "start" ? Pn : P0
      const farOrder = orderAtEnd(lanes.map((l) => ({ key: l.conn.name, pos: l[other].pos })), otherP, otherU).reverse()
      const ix = (pad: unknown) => farOrder.indexOf(laneOf.get(pad as Pad)!.conn.name)
      const got = threadLeads(
        group.map((pad) => ({ key: pad, pos: pad.pos, e: exits.get(pad)!, half: padHalfExtent(pad, exits.get(pad)!), label: pad.label })),
        obstacles,
        { u, width: w, pitch: p, towards: P, order: (a, b) => (ix(a) < ix(b) ? -1 : ix(a) > ix(b) ? 1 : 0) },
      )
      if (!got) continue
      cornerEnd[which] = true
      for (const [pad, lead] of got.leads) leads.set(pad, lead), threaded[which].push(pad.label)
    }
  const orderPos = (pad: Pad) => (leads.has(pad) ? leadEnd(leads.get(pad)!) : pad.pos)

  // Step 4–5 (centerline only): corner cuts. Lane offsets follow the order below.
  // A split bundle's corners carry one layer's lanes, the larger half.
  const dMax = ((rb.layers ? Math.ceil(N / 2) - 1 : N - 1) * p) / 2
  const c0 = cfg.cornerLength !== undefined ? parseLength(cfg.cornerLength, "cornerLength") : defaultCornerLength(dMax, w)
  // With corners: "arc", every corner is an arc instead (src/geometry.ts arcCorners); its chords are exempt
  // from the minimum segment length, so the checks below skip any segment arcChord recognises.
  let centerline: Pt[]
  let arcs: CornerArc[] = []
  let cornerRadius: number | undefined
  if (cfg.corners === "arc") {
    cornerRadius = cfg.cornerRadius !== undefined ? parseLength(cfg.cornerRadius, "cornerRadius") : dMax + Math.max(3 * w, lmin)
    const chordError = cfg.maxChordError !== undefined ? parseLength(cfg.maxChordError, "maxChordError") : DEFAULT_MAX_CHORD_ERROR
    if (path.length > 2 && cornerRadius - dMax < w - 1e-9)
      fail("SEGMENT_TOO_SHORT", rb, `a ${cornerRadius.toFixed(3)} mm corner radius leaves the innermost lane a ${(cornerRadius - dMax).toFixed(3)} mm radius, under its ${w} mm width`, "corner arc")
    const r = arcCorners(path, cornerRadius, cornerRadius + dMax, chordError)
    r.used.forEach((u, i) => {
      if (u > dist(path[i]!, path[i + 1]!) + 1e-9)
        fail("SEGMENT_TOO_SHORT", rb, `path segment is ${dist(path[i]!, path[i + 1]!).toFixed(3)} mm, too short for its corner arcs (${u.toFixed(3)} mm)`, `path segment ${i}`)
    })
    centerline = r.pts
    arcs = r.arcs
  } else {
    // Each corner over 45° is cut; the innermost lane's cut is shortest.
    let sharpest = 0
    for (let i = 1; i < path.length - 1; i++) {
      const t = Math.abs(turnDeg(dir(path[i - 1]!, path[i]!), dir(path[i]!, path[i + 1]!)))
      if (t > 45 + 1e-6) sharpest = Math.max(sharpest, t)
    }
    if (sharpest && c0 - innerCutFactor(sharpest) * dMax < lmin - 1e-9)
      fail("SEGMENT_TOO_SHORT", rb, `the innermost lane's corner cut would be ${(c0 - innerCutFactor(sharpest) * dMax).toFixed(3)} mm, under the ${lmin.toFixed(3)} mm minimum`, "corner cut")
    centerline = chamferPath(path, c0, rb)
  }
  const arcChord = (a: Pt, b: Pt) => arcs.length > 0 && isArcChord(a, b, arcs, dMax + p)

  // A tree of paths (taps only): each branch ends on the trunk or on another branch, and its lanes
  // carry on into its parent. nodeLines[0] is the trunk's centerline, nodeLines[i + 1] branch i as drawn.
  if (cfg.branches?.length && !taps) fail("CONFIG_INVALID", rb, 'branches need entry: "taps"')
  const branchPaths = (cfg.branches ?? []).map((b) => cleanPath(b, rb, geometry))
  const nodeLines: Pt[][] = [centerline, ...branchPaths]
  const tree = treeParents(nodeLines)
  if ("error" in tree) {
    if (tree.error === "off-tree") fail("TAP_OFF_PATH", rb, `branch ${tree.line - 1} ends at ${fmt(tree.at!)}, which isn't on the trunk or another branch`, `branch ${tree.line - 1}`)
    fail("TAP_OFF_PATH", rb, `branches ${tree.loop!.map((q) => q - 1).join(", ")} end on each other in a loop`, `branch ${tree.line - 1}`)
  }
  const parentOf = (tree as { parents: number[] }).parents

  // Each line's layers (src/line-layers.ts): the trunk's from its guide; a branch's from its own vertices, else the
  // layer its parent runs on where it merges. A branch must arrive on its parent's layer.
  const lineLayers = buildLineLayers({
    layer: rb.layer,
    nodeLines,
    parentOf,
    trunkChanges: changes,
    rawBranches: cfg.branches ?? [],
    mismatch: (bi, endL, mergeLayer) =>
      fail("LAYER_MISMATCH", rb, `branch ${bi} arrives on ${endL}, but its parent runs on ${mergeLayer} where it merges; change layer on the branch before it merges`, `branch ${bi}`),
  })
  const lineLayerAt = (ni: number, s: number) => lineLayers.at(ni, s)

  // Taps: each start pad (or its via) joins the path beside it.
  const tapOf = new Map<string, Tap>()
  if (taps) {
    const viaD = rb.viaDiameter
    const viaHole = rb.viaHoleDiameter
    const viaLayer = cfg.viaLayer ?? (rb.layer === "top" ? "bottom" : "top")
    /** The far-side via for a start pad at q: on the line square from q to the nearest straight of the path, past the bundle's far edge. */
    const farViaOf = (pad: Pad, name: string): Pt => {
      const q = pad.pos
      // An elongated pad is left along its long axis: only a straight square to that axis will do.
      const sh = pad.shape
      const axis =
        sh && !sh.circle && Math.max(sh.width, sh.height) / Math.max(Math.min(sh.width, sh.height), EPS) >= 1.25
          ? rotate(sh.width >= sh.height ? { x: 1, y: 0 } : { x: 0, y: 1 }, sh.rotation ?? 0)
          : undefined
      let best: { d: number; f: Pt } | undefined
      for (const line of nodeLines)
        for (let i = 0; i + 1 < line.length; i++) {
          const a = line[i]!, b = line[i + 1]!
          const ab = sub(b, a)
          const L2 = dot(ab, ab)
          if (L2 < 1e-12) continue
          const t = dot(sub(q, a), ab) / L2
          if (t <= 0 || t >= 1) continue
          const f = add(a, mul(ab, t))
          const d = dist(q, f)
          if (axis && d > 1e-9 && Math.abs(dot(norm(sub(f, q)), axis)) < 0.99) continue
          if (!best || d < best.d) best = { d, f }
        }
      if (!best || best.d < 1e-9) fail("TAP_OFF_PATH", rb, `pad ${pad.label} isn't beside any straight of the path, so vias: "far" has no side to cross to`, `lane ${name}`)
      // Past the outermost lane by room for the run back (a square exit and a 45° jog, as Step 7 lays a tap
      // out), and never closer than the via's clearance to that lane.
      const back = Math.max(lmin + Math.max(lmin, rb.pitch), w / 2 + Math.max(rb.clearance, rb.rules.viaToTrace))
      const reach = ((lanes.length - 1) / 2) * rb.pitch + viaD / 2 + back + 0.01
      return add(best!.f, mul(norm(sub(best!.f, q)), reach))
    }
    // Each via (or chain of vias) belongs to the start pad nearest its first via. Runs alternate layers,
    // ending on viaLayer into the last via, which changes onto the bundle layer.
    const viaFor = new Map<string, { vias: Pt[]; runLayers: string[] }>()
    const autoVias = cfg.vias === "auto"
    // vias: "far": each start pad runs square across the bundle, over its lanes on viaLayer, to a via just past
    // its far edge, and joins from that side. Joining from the far side mirrors the order the taps join in, so a
    // tap row that would reach the far end reversed (a QFP corner into a connector) needs no lane swaps.
    const farVias = cfg.vias === "far" ? lanes.map((l) => farViaOf(l.start, l.conn.name)) : undefined
    ;(autoVias ? [] : farVias ?? (cfg.vias as (Pt | Pt[])[] | undefined) ?? []).forEach((entry, vi) => {
      const chain = Array.isArray(entry) ? entry : [entry]
      if (!chain.length) return
      const lane = farVias ? lanes[vi]! : lanes.reduce((m, l) => (dist(l.start.pos, chain[0]!) < dist(m.start.pos, chain[0]!) ? l : m))
      const at = `via ${vi} ${fmt(chain[0]!)}`
      if (viaFor.has(lane.conn.name)) fail("MULTI_DROP_NET", rb, `two vias are nearest to ${lane.start.label}`, at)
      const runLayers = chain.map((_, i) => ((chain.length - 1 - i) % 2 === 0 ? viaLayer : rb.layer))
      if (!lane.start.layers.includes(runLayers[0]!))
        fail("LAYER_MISMATCH", rb, `pad ${lane.start.label} isn't on ${runLayers[0]}, so it can't reach its ${chain.length > 1 ? "first " : ""}via`, at)
      ;[lane.start.pos, ...chain].forEach((a, i) => {
        const b = chain[i]
        if (b && dist(a, b) > 1e-6 && !isMultipleOf45(dir(a, b), 1e-3))
          fail("UNSUPPORTED_ANGLE", rb, `the run from ${i === 0 ? lane.start.label : `via ${i - 1}`} to via ${i} isn't at a multiple of 45°`, at)
      })
      viaFor.set(lane.conn.name, { vias: chain, runLayers })
    })
    // Vias the planner placed: each belongs to its line by name.
    for (const [name, v] of Object.entries(cfg.plannedVias ?? {})) {
      const lane = lanes.find((l) => l.conn.name === name)
      if (lane) viaFor.set(name, { vias: [v], runLayers: [viaLayer] })
    }
    // vias: "auto": a line comes in on the other layer, through one via, when its pad isn't on the
    // bundle layer or when every bit of its net's existing copper runs on the other layer.
    const sameNet = netMatcher(srj)
    const wantsVia = (l: LanePlan, here: string) => {
      if (!l.start.layers.includes(here)) return true
      const layers = new Set<string>()
      for (const t of srj.traces ?? [])
        if (sameNet(t.connection_name ?? t.pcb_trace_id, l.conn.name))
          for (const r of t.route) if (r.route_type === "wire") layers.add(String(r.layer))
      return layers.size > 0 && !layers.has(here)
    }
    // Approach waypoints: each list belongs to the start pad nearest its first point.
    const approachFor = new Map<string, Pt[]>()
    if (cfg.approach && !Array.isArray(cfg.approach)) for (const [name, pts] of Object.entries(cfg.approach)) if (pts.length) approachFor.set(name, pts)
    ;(Array.isArray(cfg.approach) ? cfg.approach : []).forEach((pts, ai) => {
      if (!pts.length) return
      const lane = lanes.reduce((m, l) => (dist(l.start.pos, pts[0]!) < dist(m.start.pos, pts[0]!) ? l : m))
      if (approachFor.has(lane.conn.name)) fail("MULTI_DROP_NET", rb, `two approach lists are nearest to ${lane.start.label}`, `approach ${ai}`)
      approachFor.set(lane.conn.name, pts)
    })
    for (const l of lanes) {
      const chain = viaFor.get(l.conn.name) ?? { vias: [], runLayers: [] }
      const approach = approachFor.get(l.conn.name) ?? []
      if (approach.length && chain.vias.length) fail("MULTI_DROP_NET", rb, `pad ${l.start.label} has both vias and approach waypoints; give it one or the other`, `lane ${l.conn.name}`)
      const via = chain.vias[chain.vias.length - 1]
      const T = via ?? approach[approach.length - 1] ?? l.start.pos
      const place = locateTap(nodeLines, T, cfg.tapPoints?.[l.conn.name])
      // The layer the tap's line runs on where it joins; vias and pads are checked against it.
      const here = place ? lineLayerAt(place.node, place.s) : rb.layer
      const vl = here === rb.layer ? viaLayer : here === "top" ? (cfg.viaLayer && cfg.viaLayer !== here ? cfg.viaLayer : "bottom") : "top"
      const runs = here === rb.layer ? chain.runLayers : chain.vias.map((_, i) => ((chain.vias.length - 1 - i) % 2 === 0 ? vl : here))
      let best: Tap | undefined = place && { ...place, T, ...chain, runLayers: runs, approach, viaD, viaHole, layer: here }
      if (!best) fail("TAP_OFF_PATH", rb, `${via ? "its via" : `pad ${l.start.label}`} at ${fmt(T)} isn't beside any straight of the path`, `lane ${l.conn.name}`)
      if (autoVias && !approach.length && wantsVia(l, here)) {
        // The via goes where the line, run straight from its pad, crosses its own lane; the lane starts there.
        // Its place along the lane is known now, its offset only once the lanes are ordered (Step 7).
        const at = `lane ${l.conn.name}`
        if (!l.start.layers.includes(vl)) fail("LAYER_MISMATCH", rb, `pad ${l.start.label} isn't on ${vl}, the layer its net runs on`, at)
        if (rb.pitch - viaD / 2 - w / 2 < rb.clearance - 1e-9)
          fail("PITCH_TOO_SMALL", rb, `a ${viaD} mm via on a lane leaves ${(rb.pitch - viaD / 2 - w / 2).toFixed(3)} mm to the next lane, under the ${rb.clearance} mm clearance`, at)
        best = { ...best!, autoVia: vl }
      }
      // Deferred layer check: everything but a start pad that leaves through a via must be on the bundle layer.
      if (deferLayers) {
        for (const pad of l.endPads) if (!onLayer(pad, endLayer)) layerMismatch(pad, endLayer)
        if (!best!.vias.length && !best!.autoVia && !onLayer(l.start, here)) layerMismatch(l.start, here)
      }
      tapOf.set(l.conn.name, best!)
    }
  }

  // Step 3: order the lanes at both ends. Taps: right-hand joiners fill from the right, the last to join
  // nearest its pads, so no stub crosses a lane that is already running; left-hand joiners mirror that.
  // In a tree, each node is ordered on its own and a branch joins its parent as one block, where it
  // ends, from the side it comes in on (a turn keeps left and right, so the block stays in order).
  const nodeOrder = taps
    ? nodeOrders(nodeLines, parentOf, lanes.map((l) => ({ key: l.conn.name, ...tapOf.get(l.conn.name)! })))
    : []
  const startOrder = taps
    ? nodeOrder[0]!
    : orderAtEnd(lanes.map((l) => ({ key: l.conn.name, pos: orderPos(l.start) })), P0, u0)
  const endOrder = orderAtEnd(lanes.map((l) => ({ key: l.conn.name, pos: orderPos(l.end) })), Pn, uN).reverse()
  // Lane swaps (src/swap.ts): when the far end wants another order, route every lane in the start's order to
  // the far-end slot of that order (virtual ends), and splice swap blocks in after stage 1's lanes are built.
  const swapCfg = cfg.swaps === undefined || cfg.swaps === "auto" ? {} : cfg.swaps === "off" ? undefined : cfg.swaps
  const noSwap =
    swapCfg === undefined ? 'swaps is "off"' : rb.kind === "pair" ? (rb.rules.layerCount < 2 ? "" : undefined) : free ? "free" : rb.rules.layerCount < 2 ? "a one-layer board has no layer to cross under on" : undefined
  let swapEnds: { real: Map<string, { end: Pad; endPads: Pad[] }>; endOrder: string[]; splitBlocks?: (0 | 1)[] } | undefined
  if (startOrder.join("|") !== endOrder.join("|") && noSwap === undefined) {
    const real = new Map(lanes.map((l) => [l.conn.name, { end: l.end, endPads: l.endPads }]))
    startOrder.forEach((name, i) => Object.assign(lanes.find((l) => l.conn.name === name)!, real.get(endOrder[i]!)!))
    swapEnds = { real, endOrder: [...endOrder] }
    // A split bus swaps by choosing which lanes drop: each layer's lanes must keep their order at both ends.
    if (rb.layers) {
      const blocks = splitChains(startOrder.map((k) => swapEnds!.endOrder.indexOf(k)))
      if (!blocks)
        fail(
          "LANE_ORDER_MISMATCH",
          rb,
          `lane order at the start (${startOrder.join(", ")}) differs from the far end (${swapEnds.endOrder.join(", ")}), and no choice of lanes for ${rb.layers.join(" and ")} keeps each layer's lanes in order at both ends (three lanes arrive in reversed order). A split bus swaps lanes only by choosing which lanes drop; wire the far end so no three lanes are reversed`,
        )
      swapEnds.splitBlocks = blocks
    }
    endOrder.splice(0, endOrder.length, ...startOrder)
  }
  if (startOrder.join("|") !== endOrder.join("|")) {
    if (rb.kind === "pair")
      fail("PAIR_POLARITY_SWAP", rb, `the positive and negative traces swap sides between the ends${swapCfg === undefined ? ' (swaps is "off": with swaps on, the pair crosses over once, through two vias)' : " (a one-layer board has no layer to cross over on)"}`)
    // The far end has to take the lanes in the start's order: lane startOrder[i] goes to the pad endOrder[i] holds now.
    // Listed by pin label (pin1, pin2, ...), so the message needs no notion of which side is "first".
    const endPad = new Map(lanes.map((l) => [l.conn.name, l.end]))
    const wiring = startOrder
      .map((k, i) => ({ pin: pinLabel(srj, endPad.get(endOrder[i]!)!), conn: k }))
      .sort((a, b) => a.pin.localeCompare(b.pin, undefined, { numeric: true }))
    fail(
      "LANE_ORDER_MISMATCH",
      rb,
      `lane order at the start (${startOrder.join(", ")}) differs from the far end (${endOrder.join(", ")}). ` +
        `To keep the start's order, wire the far end as ${wiring.map((x) => `${x.pin}: ${x.conn}`).join(", ")}; or reorder the start pads` +
        (noSwap ? ` (lane swaps: ${noSwap})` : ""),
    )
  }
  const signalOrder = startOrder.filter((k) => !isGuard(k))
  if (Array.isArray(cfg.order) && cfg.order.join("|") !== signalOrder.join("|"))
    fail("LANE_ORDER_MISMATCH", rb, `the configured order (${cfg.order.join(", ")}) differs from the pads' order (${signalOrder.join(", ")})`)
  const ordered = startOrder.map((k) => lanes.find((l) => l.conn.name === k)!)

  // Step 4: offsets.
  const offsets = ordered.map((_, i) => laneOffset(i, N, p))
  // Each tree node's lanes sit around its own line; a branch's line carries on along its block of lanes
  // in the parent (the parent's line offset to the block's centre), so its lanes become the parent's.
  const virtual: Pt[][] = [centerline]
  /** Each branch's own stretch of its virtual line (before it merges into its parent), by length along it. */
  const ownLength = new Map<number, number>()
  const virtualOf = (ni: number): Pt[] => {
    if (virtual[ni]) return virtual[ni]!
    const parent = parentOf[ni]!
    const PV = virtualOf(parent)
    const po = nodeOrder[parent]!
    const block = nodeOrder[ni]!
    const a = po.indexOf(block[0]!)
    const shift = laneOffset(a + (block.length - 1) / 2, po.length, p)
    const PD = offsetPolyline(PV, shift)
    const bp = branchPaths[ni - 1]!
    const from = bp[bp.length - 2]!
    const dB = dir(from, bp[bp.length - 1]!)
    const at = `branch ${ni - 1}`
    // Where the branch's last straight meets its block of lanes in the parent: the hit nearest its drawn end.
    let hit: { x: Pt; i: number } | undefined
    for (let i = 0; i < PD.length - 1; i++) {
      const x = lineIntersection(from, dB, PD[i]!, dir(PD[i]!, PD[i + 1]!))
      if (!x || dot(sub(x, from), dB) <= 1e-9) continue
      const tt = dot(sub(x, PD[i]!), dir(PD[i]!, PD[i + 1]!))
      if (tt < -1e-9 || tt > dist(PD[i]!, PD[i + 1]!) + 1e-9) continue
      if (!hit || dist(x, bp[bp.length - 1]!) < dist(hit.x, bp[bp.length - 1]!)) hit = { x, i }
    }
    if (!hit) return fail("TAP_OFF_PATH", rb, `branch ${ni - 1}'s last straight never meets its lanes in the parent; end it square or at 45° onto a straight`, at)
    const turn = Math.abs(turnDeg(dB, dir(PD[hit.i]!, PD[hit.i + 1]!)))
    if (turn > 90 + 1e-6) fail("UNSUPPORTED_ANGLE", rb, `branch ${ni - 1} meets its parent at ${turn.toFixed(0)}°, heading back against it; it must merge at 90° or less`, at)
    const m = block.length
    const dM = ((m - 1) * p) / 2
    const cB = defaultCornerLength(dM, w)
    const v = chamferPath([...bp.slice(0, -1), hit.x, ...PD.slice(hit.i + 1)], cB, { label: `${rb.label}" ${at} "` })
    virtual[ni] = v
    ownLength.set(ni, polylineLength([...bp.slice(0, -1), hit.x]) - cB)
    return v
  }
  /** Each lane: its tree node and its offset there. */
  const placeOf = new Map<string, { node: number; d: number }>()
  if (taps)
    nodeOrder.forEach((order, ni) => {
      for (const name of order) if (!placeOf.has(name) && tapOf.get(name)!.node === ni) placeOf.set(name, { node: ni, d: 0 })
    })
  for (const [name, pl] of placeOf) {
    const order = nodeOrder[pl.node]!
    pl.d = laneOffset(order.indexOf(name), order.length, p)
  }
  const cores = ordered.map((l, i) => {
    const pl = placeOf.get(l.conn.name)
    return pl ? offsetPolyline(virtualOf(pl.node), pl.d) : offsetPolyline(centerline, offsets[i]!)
  })

  // Step 5b: tapered taps (src/taper.ts): lanes beside a row of taps run close to the pads and step out
  // before each group of taps joins. Bundles whose lanes change layer, swap, carry guards or come in through
  // vias or approaches keep every lane in its final slot.
  let taper: TaperResult | undefined
  let taperReport: BundleReport["taper"] | undefined
  if (taps && taperGroup > 0) {
    const off =
      rb.kind === "pair"
        ? "a pair"
        : rb.layers
          ? "a split bundle"
          : rb.guards
            ? "guard lanes"
            : swapEnds
              ? "lane swaps"
              : layeredTree || deferLayers || changes.length
                ? "layer changes or vias"
                : undefined
    if (off) taperReport = { group: taperGroup, jogs: [], off }
    else {
      const byName = new Map(ordered.map((l, i) => [l.conn.name, cores[i]!]))
      taper = taperCores({
        group: taperGroup,
        pitch: p,
        lmin,
        stubJog: lmin,
        nodeLines,
        parentOf,
        // Lines that come in through vias or approach waypoints stay in their slots; a jog they'd have to take is left out.
        ...(() => {
          const all = ordered.flatMap((l) => {
            const t = tapOf.get(l.conn.name)
            const pl = placeOf.get(l.conn.name)
            return t && pl ? [{ name: l.conn.name, node: t.node, s: t.s, lat: t.lat, segA: t.segA, segB: t.segB, T: t.T, d: pl.d, fixed: t.vias.length > 0 || t.approach.length > 0 || !!t.autoVia }] : []
          })
          return { taps: all.filter((t) => !t.fixed), fixed: all.filter((t) => t.fixed) }
        })(),
        cores: byName,
        ...(opts.taperDrop ? { drop: opts.taperDrop.n, dropWhy: opts.taperDrop.why } : {}),
      })
      ordered.forEach((l, i) => (cores[i] = byName.get(l.conn.name)!))
      taperState.jogs = taper.jogs.length
      taperReport = {
        group: taperGroup,
        jogs: taper.jogs.map(({ before, width, moved }) => ({ before, width, moved })),
        ...(taper.skipped.length ? { skipped: taper.skipped.map(({ before, reason }) => ({ before, reason })) } : {}),
      }
    }
  }

  // Step 6: segment lengths on the lane cores (stub-adjusted ends are checked below).
  // All of them are collected, as in step 7 below: the first would depend on the lane order.
  const checkCores = (cs: Pt[][]) => {
    const shorts: GuidedLanesError[] = []
    // How much each short falls under the minimum: the worst one leads (its stretch's length need covers the rest).
    const under = new Map<GuidedLanesError, number>()
    cs.forEach((core, li) => {
      for (let s = 1; s < core.length - 2; s++) {
        const L = dist(core[s]!, core[s + 1]!)
        // A lane offset straight from the centerline: its segment s runs along the guide's stretch s, and one that
        // runs backwards (the inside of two bends closer than they take off it) is folded, however long.
        const own = !placeOf.has(ordered[li]!.conn.name) && core.length === centerline.length
        // Only a lane's own stretch has a guide stretch to name (a tap tree's cores have more points than it).
        const A = own ? centerline[s]! : core[s]!
        const B = own ? centerline[s + 1]! : core[s + 1]!
        const folded = own && dist(A, B) > EPS && dot(sub(core[s + 1]!, core[s]!), sub(B, A)) < -1e-9
        if ((L < lmin - 1e-9 || folded) && !arcChord(core[s]!, core[s + 1]!)) {
          const xy = (q: Pt) => `(${q.x.toFixed(3)}, ${q.y.toFixed(3)})`
          // Name the guide's stretch, and how long it must be for the lanes inside its bends at this pitch (each
          // bend takes its share off the inside lanes' straight).
          const signed = folded ? -L : L
          const need = dist(A, B) - signed + lmin
          const err = new GuidedLanesError(
              "SEGMENT_TOO_SHORT",
              rb.label,
              own
                ? `the guide's stretch ${xy(A)}–${xy(B)} is ${dist(A, B).toFixed(3)} mm, too short for the lanes inside its bends: lane ${ordered[li]!.conn.name} keeps ${signed.toFixed(3)} mm of it, under the ${lmin.toFixed(3)} mm minimum; make the stretch at least ${need.toFixed(2)} mm, or narrow the pitch`
                : `segment is ${L.toFixed(3)} mm, under the ${lmin.toFixed(3)} mm minimum`,
              `lane ${ordered[li]!.conn.name}, segment ${s} ${xy(core[s]!)}–${xy(core[s + 1]!)}`,
            )
          shorts.push(err)
          under.set(err, lmin - signed)
        }
      }
    })
    if (!shorts.length) return
    const worst = shorts.reduce((a, b) => (under.get(b)! > under.get(a)! + 1e-9 ? b : a))
    throw Object.assign(worst, { also: [worst, ...shorts.filter((e) => e !== worst)] })
  }
  // A split bundle's lanes run these full-width cores only as far as their stubs; their own cores are checked below.
  if (!rb.layers) checkCores(cores)

  // Step 7: stubs.
  const startGroup = ordered.map((l) => l.start)
  const endGroup = ordered.map((l) => l.end)
  // Every lane is checked, and the first refusal carries all of them: which lane is named first depends on
  // the lane order, so a planner reading only that one would blame differently on a mirrored board.
  const refusals: GuidedLanesError[] = []
  const buildLane = (lane: (typeof ordered)[number], li: number) => {
    const core = cores[li]!.slice()
    const name = lane.conn.name
    const mk = (pad: Pad, group: Pad[], S: Pt, u: Pt, which: string) => {
      const staggered = exitStubs.get(pad)
      if (staggered) return staggered
      const e = exits.get(pad)!
      const at = `${which} stub of ${name} (${pad.label})`
      const a0 = padHalfExtent(pad, e) + lmin
      const minJog = ctx.shallowJogs ? lmin : 0
      // Lengthen the straight exit until the jog clears the other pads at this end (a second row of pins).
      // The lane line is checked too, up to just past the farthest pad at this end.
      const others = group.filter((g) => g !== pad && g.shape)
      const reach = Math.max(0, ...others.map((g) => dot(sub(g.pos, S), u) + Math.max(g.shape!.width, g.shape!.height) / 2 + rb.clearance + w))
      const clear = (st: Stub) => {
        const J = st.pts[st.pts.length - 1]!
        const pts = reach > st.j ? [...st.pts, add(S, mul(u, reach))] : st.pts
        return pts.every((q, k) => k === 0 || (k === pts.length - 1 && q === J) || others.every((g) => segShapeDist(pts[k - 1]!, q, g.shape!) - w / 2 >= rb.clearance - 1e-6))
      }
      const tag = (st: Stub, a: number): Stub => Object.assign(st, { grow: (extra: number) => buildStub(pad.pos, e, S, u, a + extra, rb, at, minJog) })
      const noted = (st: Stub) => (st.shallow && ctx.shallowJogs?.push(`${name} (${pad.label})`), st)
      const first = tag(buildStub(pad.pos, e, S, u, a0, rb, at, minJog), a0)
      if (clear(first)) return noted(first)
      for (let a = a0 + 0.25; a <= a0 + 8; a += 0.25) {
        const st = buildStub(pad.pos, e, S, u, a, rb, at, minJog)
        if (clear(st)) return noted(tag(st, a))
      }
      return noted(first)
    }
    let tap = tapOf.get(name)
    if (tap && branchPaths.length) {
      // The tap's straight, as drawn, within its node's line (corner cuts and the merge add vertices).
      const V = virtualOf(tap.node)
      const ud = dir(tap.segA, tap.segB)
      const k = V.slice(0, -1).findIndex((a, i) => {
        const uv = dir(a, V[i + 1]!)
        if (dot(uv, ud) < 1 - 1e-9 || Math.abs(dot(sub(a, tap!.segA), perpLeft(ud))) > 1e-6) return false
        const t = dot(sub(tap!.T, a), uv)
        return t >= -1e-6 && t <= dist(a, V[i + 1]!) + 1e-6
      })
      if (k < 0) fail("TAP_OFF_PATH", rb, `pad ${lane.start.label} sits beside a stretch of the path that corner cuts or a merge took away`, `lane ${name}`)
      tap = { ...tap, k }
    }
    if (tap?.autoVia) {
      // Straight from the pad (on the via layer) to the via on the lane line; the lane starts at the via.
      const k = tap.k
      const S = core[k]!
      const u = dir(S, core[k + 1]!)
      const v = add(S, mul(u, dot(sub(lane.start.pos, S), u)))
      const j = dot(sub(v, S), u)
      const at = `start via of ${name} (${lane.start.label})`
      if (dist(v, lane.start.pos) < padHalfExtent(lane.start, perpLeft(u)) + tap.viaD / 2 + lmin)
        fail("SEGMENT_TOO_SHORT", rb, `pad ${lane.start.label} sits too close to its lane for a via between them`, at)
      const last = k + 1 === core.length - 1
      const eStub = mk(lane.end, endGroup, core[core.length - 1]!, uN, "end")
      const room = dist(S, core[k + 1]!) - j - (last ? eStub.j : 0)
      if ((k > 0 && j < -1e-9) || room < lmin - 1e-9)
        fail("SEGMENT_TOO_SHORT", rb, `the via joins ${room.toFixed(3)} mm before the lane's next bend; move the path`, at)
      tap = { ...tap, T: v, vias: [v], runLayers: [tap.autoVia] }
      const trimmed = [v, ...core.slice(k + 1)]
      trimmed[trimmed.length - 1] = eStub.pts[eStub.pts.length - 1]!
      return { lane, name, core: trimmed, sStub: { pts: [lane.start.pos, v], j }, eStub, tap }
    }
    if (tap) {
      // Leave square to the path, then one 45° jog of about a pitch onto the lane, on segment tap.k.
      const k = tap.k
      const S = core[k]!
      const u = dir(S, core[k + 1]!)
      const n = perpLeft(u)
      const qLat = dot(sub(tap.T, S), n)
      const e = mul(n, -Math.sign(qLat))
      const half = tap.vias.length ? tap.viaD / 2 : tap.approach.length ? w / 2 : padHalfExtent(lane.start, e)
      // A tapered node's taps step onto their lane at the minimum segment: its jogs sit between the taps.
      const jog = taper?.nodes.has(tap.node) ? lmin : Math.max(lmin, p)
      const at = `start tap of ${name} (${lane.start.label})`
      const dLat = Math.abs(qLat)
      // End-on join: the lane's line runs through the pad (a slid trunk's outer lane, level with a key beside
      // it), so the lane starts in the pad, on its own line, and leaves it straight along the lane.
      const halfAcross = padHalfExtent(lane.start, n)
      const endOn = !tap.vias.length && !tap.approach.length && !tap.autoVia && dLat <= halfAcross - w / 2 - 1e-9 && halfAcross < padHalfExtent(lane.start, u) + 1e-9
      if (!endOn && qLat * Math.sign(tap.lat) <= 0)
        fail("SEGMENT_TOO_SHORT", rb, `the tap sits on the wrong side of its lane`, at, {
          refusal: { kind: "short-tap", pad: lane.start.label, ...(tap.node === 0 && !tap.vias.length && !tap.approach.length ? { inside: { at: tap.T, by: qLat } } : {}) },
        })
      let st: Stub
      if (endOn) {
        const Q = add(tap.T, mul(n, -qLat))
        const J = add(Q, mul(u, padHalfExtent(lane.start, u) + lmin))
        st = { pts: [Q, J], j: dot(sub(J, S), u) }
      } else if (dLat >= half + lmin + jog - 1e-9) st = buildStub(tap.T, e, S, u, dLat - jog, rb, at)
      else {
        // Too close for a square exit and a jog (a big through-hole pad beside its lane): leave the pad at
        // 45° straight onto the lane, when what sticks out of the pad (or the tap's via) is still a segment.
        const g = norm(add(u, e))
        const halfDiag = tap.vias.length ? tap.viaD / 2 : padRayExit(lane.start, g)
        if (tap.approach.length || dLat * Math.SQRT2 < halfDiag + lmin - 1e-9)
          fail("SEGMENT_TOO_SHORT", rb, `the tap sits ${dLat.toFixed(2)} mm from its lane, too close for a square exit and a 45° jog, or a 45° exit`, at, {
            refusal: { kind: "short-tap", pad: lane.start.label, ...(tap.node === 0 && !tap.vias.length && !tap.approach.length ? { inside: { at: tap.T, by: qLat } } : {}) },
          })
        const J = add(tap.T, mul(g, dLat * Math.SQRT2))
        st = { pts: [tap.T, J], j: dot(sub(J, S), u) }
      }
      st.pts.unshift(lane.start.pos, ...tap.vias.slice(0, -1), ...tap.approach.slice(0, -1))
      if (tap.approach.length) {
        // Pad → waypoints → T → square exit: cut each 90° corner to two 45° turns; refuse sharper ones.
        const m = tap.approach.length
        const head = st.pts.slice(0, m + 2)
        for (let i = 1; i < head.length - 1; i++) {
          const a = dir(head[i - 1]!, head[i]!)
          const b = dir(head[i]!, head[i + 1]!)
          if (!isMultipleOf45(a, 1e-3) || Math.abs(turnDeg(a, b)) > 90 + 1e-6)
            fail("UNSUPPORTED_ANGLE", rb, `the approach turns more than 90° or runs off 45° at ${fmt(head[i]!)}`, at)
        }
        st.pts = [...chamferPath(head, Math.max(2 * lmin, p), { label: `${rb.label}" approach of "${name}` }), ...st.pts.slice(m + 2)]
      }
      const segLen = dist(S, core[k + 1]!)
      const last = k + 1 === core.length - 1
      const eStub = mk(lane.end, endGroup, core[core.length - 1]!, uN, "end")
      const room = segLen - st.j - (last ? eStub.j : 0)
      if ((k > 0 && st.j < -1e-9) || room < lmin - 1e-9)
        fail("SEGMENT_TOO_SHORT", rb, `the tap joins ${room.toFixed(3)} mm before the lane's next bend; move the tap or the bend`, at)
      const trimmed = [st.pts[st.pts.length - 1]!, ...core.slice(k + 1)]
      trimmed[trimmed.length - 1] = eStub.pts[eStub.pts.length - 1]!
      return { lane, name, core: trimmed, sStub: st, eStub, tap }
    }
    const sStub = mk(lane.start, startGroup, core[0]!, u0, "start")
    const eStub = mk(lane.end, endGroup, core[core.length - 1]!, uN, "end")
    // Move the lane's ends to the join points.
    const firstLen = dist(core[0]!, core[1]!)
    const lastLen = dist(core[core.length - 2]!, core[core.length - 1]!)
    const single = core.length === 2
    const room = single ? firstLen - sStub.j - eStub.j : Math.min(firstLen - sStub.j, lastLen - eStub.j)
    if (room < lmin - 1e-9) {
      if (single) fail("SEGMENT_TOO_SHORT", rb, `the stubs join the lane with ${room.toFixed(3)} mm of straight; move the path ends towards the pads`, `lane ${name}`)
      // Name the end whose straight is short, and how much longer it must be (src/local-fix.ts lengthens it).
      const end: 0 | 1 = firstLen - sStub.j <= lastLen - eStub.j ? 0 : 1
      fail(
        "SEGMENT_TOO_SHORT",
        rb,
        `the stubs join the lane past the path's ${end === 0 ? "first" : "last"} bend, leaving ${room.toFixed(3)} mm of straight (needs ${lmin.toFixed(3)} mm); lengthen the path's ${end === 0 ? "first" : "last"} straight, or move that end towards the pads`,
        `lane ${name}, ${end === 0 ? "start" : "far"} end`,
        { lengthen: { end, by: Math.ceil((lmin - room) * 100 - 1e-6) / 100 + 0.01 } },
      )
    }
    core[0] = sStub.pts[sStub.pts.length - 1]!
    core[core.length - 1] = eStub.pts[eStub.pts.length - 1]!
    return { lane, name, core, sStub, eStub, tap: undefined as Tap | undefined }
  }
  // Fanout exits (points with no pad shape) can sit closer together than the pitch, so neighbouring jogs
  // would run into each other. At each end, a lane jogs only after the lanes it jogs towards have,
  // its straight exit lengthened until its stub clears theirs.
  const exitStubs = new Map<Pad, Stub>()
  if (entry === "fanout")
    for (const which of ["start", "end"] as const) {
      const u = which === "start" ? u0 : uN
      const n = perpLeft(u)
      const items = ordered
        .map((lane, li) => {
          const pad = which === "start" ? lane.start : lane.end
          const core = cores[li]!
          const S = which === "start" ? core[0]! : core[core.length - 1]!
          const qLat = dot(sub(pad.pos, S), n)
          return { pad, S, name: lane.conn.name, qLat, side: dot(pad.pos, n) }
        })
        .filter((x) => !x.pad.shape)
      // Straight lanes first; then, for lanes moving towards -n, the one farthest along -n first (and mirrored).
      const rank = (x: (typeof items)[number]) => (Math.abs(x.qLat) < 1e-4 ? -Infinity : x.qLat > 0 ? x.side : -x.side)
      items.sort((a, b) => rank(a) - rank(b))
      const inner = Math.min(rb.clearance, p - w) - 1e-6
      // An exit on another layer has a via, on the exit or where its stub joins the lane (exitVia); a via spans
      // both layers, so it keeps the via clearances from every other stub and via at this end.
      const viaPad = rb.viaDiameter
      const viaTrace = viaPad / 2 + w / 2 + rb.rules.viaToTrace - 1e-6
      const viaVia = viaPad + rb.rules.viaToVia - 1e-6
      const viaAt = (pad: Pad, st: Stub) => {
        const v = exitVia.get(pad)
        return v ? (v.place === "exit" ? st.pts[0]! : st.pts[st.pts.length - 1]!) : undefined
      }
      const nearVia = (pts: Pt[], v: Pt) => pts.some((r, m) => m > 0 && segSegDist(v, v, pts[m - 1]!, r) < viaTrace)
      const done: { st: Stub; via?: Pt }[] = []
      const clears = (st: Stub, via?: Pt) =>
        done.every(
          (o) =>
            st.pts.every((q, k) => k === 0 || o.st.pts.every((r, m) => m === 0 || segSegDist(st.pts[k - 1]!, q, o.st.pts[m - 1]!, r) - w >= inner)) &&
            !(via && nearVia(o.st.pts, via)) &&
            !(o.via && nearVia(st.pts, o.via)) &&
            !(via && o.via && dist(via, o.via) < viaVia),
        )
      for (const x of items) {
        const at = `${which} stub of ${x.name} (${x.pad.label})`
        const e = exits.get(x.pad)!
        let st = buildStub(x.pad.pos, e, x.S, u, lmin, rb, at)
        for (let a = lmin + 0.05; !clears(st, viaAt(x.pad, st)) && a <= lmin + 8; a += 0.05) st = buildStub(x.pad.pos, e, x.S, u, a, rb, at)
        exitStubs.set(x.pad, st)
        done.push({ st, via: viaAt(x.pad, st) })
      }
    }
  const sameNetHere = netMatcher(srj)
  // Corner ends: every stub at the end is built here, from its lead's end (or its pad) along the path, then one
  // jog onto its lane. As for fanout exits, a lane jogs only after the lanes it jogs towards have, its straight
  // lengthened until its stub clears theirs and the end's other pads.
  for (const which of ["start", "end"] as const) {
    if (!cornerEnd[which]) continue
    const u = which === "start" ? u0 : uN
    const n = perpLeft(u)
    const group = ordered.map((l) => l[which])
    const items = ordered.map((lane, li) => {
      const pad = lane[which]
      const core = cores[li]!
      const S = which === "start" ? core[0]! : core[core.length - 1]!
      const V = orderPos(pad)
      return { pad, S, V, lead: leads.get(pad), name: lane.conn.name, qLat: dot(sub(V, S), n), side: dot(V, n) }
    })
    const rank = (x: (typeof items)[number]) => (Math.abs(x.qLat) < 1e-4 ? -Infinity : x.qLat > 0 ? x.side : -x.side)
    items.sort((a, b) => rank(a) - rank(b))
    const inner = Math.min(rb.clearance, p - w) - 1e-6
    const done: Stub[] = []
    // The chip's other pins (and anything else near the end): leads and jogs wrap round them, so they count too.
    const layerHere = which === "start" ? rb.layer : endLayer
    const xs = group.map((g) => g.pos.x)
    const ys = group.map((g) => g.pos.y)
    const box = { minX: Math.min(...xs) - 8, maxX: Math.max(...xs) + 8, minY: Math.min(...ys) - 8, maxY: Math.max(...ys) + 8 }
    const nearby = srj.obstacles
      .filter((o) => !o.isCopperPour && o.layers.includes(layerHere) && o.center.x > box.minX && o.center.x < box.maxX && o.center.y > box.minY && o.center.y < box.maxY)
      .map((o) => ({ o, shape: obstacleShape(o), gap: o.isNonPlatedHole ? rb.rules.traceToHole : rb.clearance }))
    const apart = (st: Stub) => done.every((o) => st.pts.every((q, k) => k === 0 || o.pts.every((r, m) => m === 0 || segSegDist(st.pts[k - 1]!, q, o.pts[m - 1]!, r) - w >= inner)))
    for (const x of items) {
      const at = `${which} stub of ${x.name} (${x.pad.label})`
      const others = group.filter((g) => g !== x.pad && g.shape)
      const reach = Math.max(0, ...others.map((g) => dot(sub(g.pos, x.S), u) + Math.max(g.shape!.width, g.shape!.height) / 2 + rb.clearance + w))
      const padsClear = (st: Stub) => {
        const J = st.pts[st.pts.length - 1]!
        const pts = reach > st.j ? [...st.pts, add(x.S, mul(u, reach))] : st.pts
        if (!pts.every((q, k) => k === 0 || (k === pts.length - 1 && q === J) || others.every((g) => segShapeDist(pts[k - 1]!, q, g.shape!) - w / 2 >= rb.clearance - 1e-6))) return false
        const mine = nearby.filter((b) => !b.o.connectedTo.some((c) => sameNetHere(c, x.name)))
        return st.pts.every((q, k) => k < 2 || mine.every((b) => segShapeDist(st.pts[k - 1]!, q, b.shape) - w / 2 >= b.gap - 1e-6))
      }
      const a0 = x.lead ? lmin : padHalfExtent(x.pad, u) + lmin
      const make = (a: number): Stub => {
        const st = buildStub(x.V, u, x.S, u, a, rb, at)
        const pts = x.lead ? [...x.lead.pts.slice(0, -1), ...st.pts] : st.pts
        return { pts, j: st.j, grow: (extra: number) => make(a + extra) }
      }
      let st = make(a0)
      for (let a = a0 + 0.05; !(apart(st) && padsClear(st)) && a <= a0 + 8; a += 0.05) st = make(a)
      exitStubs.set(x.pad, st)
      done.push(st)
    }
  }
  // T ends (src/tee.ts): a row of pads square to the path at a plain end joins the bundle like a T (the
  // middle pads straight in, the others along tapered arms) instead of a V fan. Its stubs replace the usual ones.
  let teeReport: BundleReport["tee"] | undefined
  if (opts.tees.length) {
    teeReport = {}
    const off =
      rb.kind === "pair"
        ? "a pair"
        : rb.layers
          ? "a split bundle"
          : rb.guards
            ? "guard lanes"
            : swapEnds
              ? "lane swaps"
              : layeredTree || deferLayers
                ? "layer changes or vias"
                : entry === "fanout"
                  ? "fanout exits"
                  : undefined
    for (const which of opts.tees) {
      if (off || (which === "start" && taps)) {
        teeReport[which] = off ?? "the lines tap in along the path"
        continue
      }
      const u = which === "start" ? u0 : uN
      const pads = ordered.map((l) => (which === "start" ? l.start : l.end))
      const facing = pads.every((pd) => pd.shape && dot(exits.get(pd)!, u) > 1 - 1e-6)
      if (!facing) {
        teeReport[which] = "the pads don't all face along the path"
        continue
      }
      const plan = planTee({
        origin: which === "start" ? P0 : Pn,
        u,
        pitch: p,
        lmin,
        lanes: ordered.map((l, li) => {
          const pd = pads[li]!
          const core = cores[li]!
          return { name: l.conn.name, pad: pd.pos, half: padHalfExtent(pd, u), core: which === "start" ? core[0]! : core[core.length - 1]! }
        }),
      })
      if (typeof plan === "string") {
        teeReport[which] = plan
        continue
      }
      ordered.forEach((l, li) => exitStubs.set(pads[li]!, { pts: plan.stubs.get(l.conn.name)!, j: plan.join.get(l.conn.name)! }))
      teeReport[which] = { straight: plan.straight }
      taperState.tees++
    }
  }
  const built = ordered.flatMap((lane, li) => {
    try {
      return [buildLane(lane, li)]
    } catch (err) {
      if (!(err instanceof GuidedLanesError)) throw err
      refusals.push(err)
      return []
    }
  })
  if (refusals.length) throw Object.assign(refusals[0]!, { also: refusals })

  // Via rows (src/via-rows.ts): each lane on a line drops through its via at each of the line's layer changes.
  const builtIx = new Map(built.map((x, li) => [x.name, li]))
  const { rows, rowVias, rowExtra } = placeViaRows({
    rb,
    changes: taps ? lineLayers.changes() : changes.map((ch) => ({ ni: 0, ch })),
    line: (ni) => ({
      centre: ni === 0 ? centerline : virtualOf(ni),
      block: ni === 0 ? startOrder : nodeOrder[ni]!,
      offset: (name, bi) => (ni === 0 ? offsets[builtIx.get(name)!]! : laneOffset(bi, (ni === 0 ? startOrder : nodeOrder[ni]!).length, p)),
    }),
    lanes: built,
    pitch: p,
    width: w,
    minSegment: lmin,
  })
  // Split bundles (layers): the lanes leave their pads at full width as usual; the half on the far layer
  // changes layer in a via row, then each half shifts onto the guide as a block (exact pitch through the jog).
  // Its vias join the lanes' row vias, so copper, output and the report treat them alike.
  const split = rb.layers
    ? splitLanes(ctx, rb, cfg, centerline, ordered, offsets, built, lmin, swapEnds && { blocks: swapEnds.splitBlocks!, endOrder: swapEnds.endOrder, real: swapEnds.real })
    : undefined
  if (split && swapEnds) {
    // Each lane now ends in its own far slot: it takes that slot's end stub and its real far pad.
    const eStubs = built.map((x) => x.eStub)
    built.forEach((x) => {
      x.eStub = eStubs[swapEnds!.endOrder.indexOf(x.name)]!
      Object.assign(x.lane, swapEnds!.real.get(x.name)!)
    })
  }
  if (split) {
    checkCores(split.cores)
    split.cores.forEach((c, li) => (cores[li] = c))
    for (const [name, sl] of split.lanes) rowVias.get(name)!.push(...sl.vias.map((v) => ({ ...v, index: 0 })))
  }

  // Lane swaps (src/swap-pass.ts): each line, leaves first, sorts its lanes into the far end's order with a
  // swap block on a straight with room after its last joiner.
  const { swaps: swapsReport, trunkMoves } =
    swapEnds && !split
      ? placeSwaps({
          rb, ends: swapEnds, options: swapCfg!, lanes: built, startOrder,
          ...(taps ? { tree: { nodeOrder, parentOf, nodeLines, tapOf } } : {}),
          centre: (ni) => (ni === 0 ? centerline : virtualOf(ni)),
          length: (ni) => (ni === 0 ? polylineLength(centerline) : (virtualOf(ni), ownLength.get(ni)!)),
          baseLayer: (ni) => lineLayers.base(ni),
          rows, rowVias, rowExtra, boardLayers: copperLayers(srj.layerCount), width: w, minSegment: lmin,
          clear: (copper) => !clearanceViolations(ctx, rb, copper, ordered).length,
          checkCores,
        })
      : { swaps: [] as SwapReport[], trunkMoves: [] as { s: number; occ: Map<string, string> }[] }

  // Uncoupled lengths.
  const uncoupled = built.map((x) => ({ s: polylineLength(x.sStub.pts), e: polylineLength(x.eStub.pts) }))
  // The refusal names the longest stub, so the limit it would take (`needUncoupled`) covers every lane.
  const longest = uncoupled.reduce((m, u, i) => (Math.max(u.s, u.e) > Math.max(uncoupled[m]!.s, uncoupled[m]!.e) ? i : m), 0)
  if (uncoupled.length) {
    const u = uncoupled[longest]!
    const worst = Math.max(u.s, u.e)
    if (worst > rb.maxUncoupled + 1e-9)
      fail("UNCOUPLED_TOO_LONG", rb, `the ${u.s >= u.e ? "start" : "end"} stub runs ${worst.toFixed(2)} mm outside the bundle, over the ${rb.maxUncoupled} mm limit`, `lane ${built[longest]!.name}`, { needUncoupled: worst })
  }

  // Lengths and skew, measured at the centerline's vertices.
  const cum = built.map((x) => {
    const c = [polylineLength(x.sStub.pts)]
    for (let k = 1; k < x.core.length; k++) c.push(c[k - 1]! + dist(x.core[k - 1]!, x.core[k]!))
    c[c.length - 1]! += polylineLength(x.eStub.pts)
    return c
  })
  // Skew along the guide path alone (stubs excluded), overall and at each centerline vertex.
  const pathCum = cores.map((core) => core.map((_, k) => polylineLength(core.slice(0, k + 1))))
  // Guard lanes (src/guard.ts) carry no signal: lengths, skew and tuning are the signal lanes' alone.
  const isSig = built.map((x) => !isGuard(x.name))
  const spread = (vals: number[]) => {
    const v = vals.filter((_, li) => isSig[li])
    return Math.max(...v) - Math.min(...v)
  }
  const pathSkew = spread(pathCum.map((c, li) => c[c.length - 1]! + rowExtra[li]!))
  // Compare lanes across a common perpendicular through each centerline segment's midpoint:
  // lane vertices sit at different places along the path, so vertex-to-vertex compares unlike sections.
  let localSkew = 0
  for (let k = 0; k < (branchPaths.length || split || swapEnds ? 0 : centerline.length - 1); k++) {
    const M = mul(add(centerline[k]!, centerline[k + 1]!), 0.5)
    const nK = perpLeft(dir(centerline[k]!, centerline[k + 1]!))
    localSkew = Math.max(localSkew, spread(pathCum.map((c, li) => c[k]! + dist(cores[li]![k]!, add(M, mul(nK, offsets[li]!))))))
  }

  // The skew each bend of the centerline adds, measured on the lanes (src/skew.ts); a later opposite bend cancels it.
  // A swapped bus: each bend's gain goes to the lane in that slot there (lanes change slots at swap blocks).
  const sigIdx = built.map((_, li) => li).filter((li) => isSig[li])
  const swapLaneAt = (k: number) => {
    const sk = polylineLength(centerline.slice(0, k + 1))
    const last = [...trunkMoves].reverse().find((m) => m.s < sk)
    const slotName = sigIdx.map((li) => ordered[li]!.conn.name)
    return slotName.map((nm) => sigIdx.findIndex((li) => ordered[li]!.conn.name === (last?.occ.get(nm) ?? nm)))
  }
  const bendSkew =
    branchPaths.length || split || (swapEnds && taps)
      ? []
      : bendSkews(centerline, cores.filter((_, li) => isSig[li]), offsets.filter((_, li) => isSig[li]), swapEnds ? swapLaneAt : undefined)

  // Pair skew correction.
  let bumps = 0
  if (rb.kind === "pair" && rb.skewLimit !== undefined) {
    // As the DRC measures: each via on a line (a crossover's, a via row's) counts DRC_VIA_LENGTH from where it is.
    const pcum = cum.map((c, li) => {
      const core = built[li]!.core
      const at = (rowVias.get(built[li]!.name) ?? []).map((v) => core.findIndex((q) => dist(q, v.at) < 1e-9)).filter((j) => j >= 0)
      return c.map((x, k) => x + at.filter((j) => j <= k).length * DRC_VIA_LENGTH)
    })
    const totals = pcum.map((c) => c[c.length - 1]!)
    const skew = Math.abs(totals[0]! - totals[1]!)
    if (skew > rb.skewLimit + 1e-9) {
      const si = totals[0]! < totals[1]! ? 0 : 1
      const oi = 1 - si
      // A crossover's two vias (3.2 mm to the DRC) take bumps up to a tuning zone's default height (6 × (width +
      // clearance), at most 2 mm), the pair being uncoupled there anyway; a bend's skew keeps the 2 × gap cap.
      const crossing = swapsReport.length > 0
      const plan = planBumps(skew, rb.skewLimit, w, rb.gap!, p, crossing ? Math.max(2 * rb.gap!, Math.min(2, 6 * (w + rb.clearance))) : undefined)
      if (!plan) fail("SKEW_UNCORRECTABLE", rb, `skew ${skew.toFixed(3)} mm can't be corrected within the bump height and leg limits`)
      // The bend that caused the skew: the first vertex after which the deficit stays over the limit.
      const deficit = pcum[0]!.map((_, k) => pcum[oi]![k]! - pcum[si]![k]!)
      let kStar = 0
      for (let k = 0; k < deficit.length; k++)
        if (deficit[k]! > rb.skewLimit) {
          kStar = k
          break
        }
      const core = built[si]!.core
      // The first straight after that bend: skip the short corner cut if we landed on one.
      let seg = Math.min(kStar, core.length - 2)
      // A cut turns half the corner at each end (45° on a 45° path).
      const isCut = (s: number) => {
        if (!(s > 0 && s < core.length - 2)) return false
        const t1 = turnDeg(dir(core[s - 1]!, core[s]!), dir(core[s]!, core[s + 1]!))
        const t2 = turnDeg(dir(core[s]!, core[s + 1]!), dir(core[s + 1]!, core[s + 2]!))
        return Math.abs(t1 - t2) < 1e-6 && Math.abs(t1) > 1e-6 && Math.abs(t1) <= 45 + 1e-6 && dist(core[s]!, core[s + 1]!) < c0 + 1e-6
      }
      if (isCut(seg)) seg++
      // Nor on an arc: bumps go on the straight after it.
      while (seg < core.length - 2 && arcChord(core[seg]!, core[seg + 1]!)) seg++
      const usableOf = (k: number) => Math.min(dist(core[k]!, core[k + 1]!) - lmin, BUMP_MAX_DISTANCE_FROM_BEND) - lmin
      // A crossover (a pair's lane swap): the bumps go on the straight right before or after it that has room,
      // the end nearest the crossover, on the side away from the other line (which has changed sides there).
      let nearEnd = false
      let outSign = Math.sign(offsets[si]!)
      const cross = crossing ? swapsReport[0] : undefined
      if (cross) {
        let best: { k: number; d: number; end: boolean } | undefined
        for (let k = 0; k < core.length - 1; k++) {
          if (usableOf(k) + 1e-9 < bumpSpan(plan!)) continue
          const dA = dist(core[k]!, cross.at)
          const dB = dist(core[k + 1]!, cross.at)
          const dd = Math.min(dA, Math.max(0, dA - cross.length), dB, Math.max(0, dB - cross.length))
          if (!best || dd < best.d - 1e-9) best = { k, d: dd, end: dB < dA }
        }
        if (best) {
          seg = best.k
          nearEnd = best.end
          const M = mul(add(core[seg]!, core[seg + 1]!), 0.5)
          const other = built[oi]!.core
          const Q = other.reduce((a, q) => (dist(q, M) < dist(a, M) ? q : a), other[0]!)
          const side = dot(sub(Q, core[seg]!), perpLeft(dir(core[seg]!, core[seg + 1]!)))
          outSign = side > 0 ? -1 : 1
        }
      }
      const A = core[seg]!
      const B = core[seg + 1]!
      const usable = usableOf(seg)
      if (bumpSpan(plan!) > usable + 1e-9)
        fail("SKEW_UNCORRECTABLE", rb, `${plan!.count} bump(s) need ${bumpSpan(plan!).toFixed(2)} mm of straight; ${Math.max(0, usable).toFixed(2)} mm is free within ${BUMP_MAX_DISTANCE_FROM_BEND} mm of the ${cross ? "crossover" : "bend"}`, `lane ${built[si]!.name}, segment ${seg}`)
      const outward = mul(perpLeft(dir(A, B)), outSign)
      core.splice(seg + 1, 0, ...(nearEnd ? insertBumps([B, A], plan!, outward, lmin).reverse() : insertBumps([A, B], plan!, outward, lmin)))
      bumps = plan!.count
    }
  }

  // Full lane polylines, their copper and the checks on them, for the lanes as built (and, when tuning, as tuned).
  type Built = (typeof built)[number]
  /** `focus`: check clearance only for copper of these lanes (the rest is known clear: see the tuner's accept). */
  const assemble = (bs: Built[], focus?: Set<string>) => {
    // Raw (stub and lane pieces kept apart, for copper roles) and cleaned (for output).
    const rawPts = bs.map((x) => [...x.sStub.pts, ...x.core.slice(1, -1), ...x.eStub.pts.slice().reverse()])
    // A via is a vertex of its own: the run to it and the run from it are on different layers.
    const lanesPts = rawPts.map((pts, li) => {
      const m = bs[li]!.tap?.vias.length ?? 0
      return [...pts.slice(0, m), ...cleanKeeping(pts.slice(m), layerVias(bs[li]!).map((v) => v.at))]
    })

    // Final segment-length check (skip segments that lie inside the lane's own pads).
    const tooShort: GuidedLanesError[] = []
    lanesPts.forEach((pts, li) => {
      const own = [...bs[li]!.lane.startPads, ...bs[li]!.lane.endPads].filter((x) => x.shape)
      // A fanout exit's jog onto its lane is as long as the exit is off the lane line: tscircuit places the
      // exits, so a jog shorter than the minimum is allowed there (and only there).
      const { lane } = bs[li]!
      const exitJog = entry === "fanout" ? [lane.start, lane.end].flatMap((pad, k) => (isFanoutExit(pad) ? [k ? bs[li]!.eStub.pts : bs[li]!.sStub.pts] : [])) : []
      const onExitJog = (a: Pt, b: Pt) => exitJog.some((st) => st.some((q) => dist(q, a) < 1e-9) && st.some((q) => dist(q, b) < 1e-9))
      // A pair fans out to its pads' pitch: each line leaves its pad straight and jogs in onto the coupled pitch.
      // At a connector a little wider than the pair (0.65 mm pads, 0.4 mm pitch) that jog is as short as the pads
      // are off the lane, so it may be under the minimum (the last, diagonal segment of a pad's stub, and only that).
      const fanIn = rb.kind === "pair" ? [bs[li]!.sStub.pts, bs[li]!.eStub.pts].filter((st) => st.length >= 3) : []
      const onFanIn = (a: Pt, b: Pt) =>
        fanIn.some((st) => {
          const n = st.length
          const [P, J] = [st[n - 2]!, st[n - 1]!]
          return ((dist(P, a) < 1e-9 && dist(J, b) < 1e-9) || (dist(P, b) < 1e-9 && dist(J, a) < 1e-9)) && Math.abs(Math.abs(dir(P, J).x) - Math.abs(dir(P, J).y)) < 1e-6
        })
      for (let s = 0; s < pts.length - 1; s++) {
        const L = dist(pts[s]!, pts[s + 1]!)
        const inPad = own.some((x) => pointInShape(pts[s]!, x.shape!) || pointInShape(pts[s + 1]!, x.shape!))
        if (L < lmin - 1e-9 && !inPad && !onExitJog(pts[s]!, pts[s + 1]!) && !onFanIn(pts[s]!, pts[s + 1]!) && !arcChord(pts[s]!, pts[s + 1]!))
          tooShort.push(Object.assign(new GuidedLanesError("SEGMENT_TOO_SHORT", rb.label, `segment is ${L.toFixed(3)} mm, under the ${lmin.toFixed(3)} mm minimum`, `lane ${bs[li]!.name}, near ${fmt(pts[s]!)}`), { segment: { at: pts[s]!, length: L } }))
      }
    })
    if (tooShort.length) throw Object.assign(tooShort[0]!, { also: tooShort })

    // Copper, including links to extra pads at a lane's end (e.g. a USB-C receptacle's doubled pads).
    const copper: CopperSeg[] = []
    const extraTraces: { name: string; pts: Pt[]; layer: string }[] = []
    rawPts.forEach((raw, li) => {
      const pts = raw.filter((q, k) => k === 0 || dist(q, raw[k - 1]!) > 1e-9)
      const x = bs[li]!
      const nS = x.sStub.pts.length
      const nE = x.eStub.pts.length
      let s0 = 0
      const rv = layerVias(x)
      laneRuns(x, pts).forEach(({ a, b, layer }, s) => {
        const role = s < nS - 1 || s >= pts.length - nE ? "stub" : "lane"
        copper.push({ a, b, width: w, layer, connection: x.name, bundle: rb.label, role, s0 })
        s0 += dist(a, b)
      })
      for (const v of x.tap?.vias ?? [])
        for (const layer of ["top", "bottom"])
          copper.push({ a: v, b: v, width: x.tap!.viaD, layer, connection: x.name, bundle: rb.label, role: "via" })
      // A row's via (and a fanout exit's) is a through via: copper on every layer.
      for (const v of rv)
        for (const layer of copperLayers(srj.layerCount))
          copper.push({ a: v.at, b: v.at, width: rb.viaDiameter, layer, connection: x.name, bundle: rb.label, role: "via", ...(v.exit ? {} : { viaRow: true }) })
      for (const [group, term, layer] of [[x.lane.startPads, x.lane.start, x.tap?.layer ?? rb.layer], [x.lane.endPads, x.lane.end, endLayer]] as const)
        for (const extra of group)
          if (extra !== term) {
            extraTraces.push({ name: x.name, pts: [term.pos, extra.pos], layer })
            copper.push({ a: term.pos, b: extra.pos, width: w, layer, connection: x.name, bundle: rb.label, role: "extra" })
          }
    })

    // Step 8: clearance.
    checkClearance(ctx, rb, copper, ordered, !!free, focus)
    return { lanesPts, copper, extraTraces }
  }
  /**
   * A lane's layer changes in order from its start: a fanout exit's via at the start (on the exit, or where its
   * stub joins the lane), the via rows, and a fanout exit's via at the far end. Tap vias are kept apart.
   */
  function layerVias(x: Built): (LayerChange & { exit?: true })[] {
    const sv = exitVia.get(x.lane.start)
    const ev = exitVia.get(x.lane.end)
    const end = (st: Stub, v: { place: ExitViaPlace }) => (v.place === "exit" ? st.pts[0]! : st.pts[st.pts.length - 1]!)
    return [
      ...(sv ? [{ at: end(x.sStub, sv), index: -1, from: sv.layer, to: rb.layer, exit: true as const }] : []),
      ...(rowVias.get(x.name) ?? []),
      ...(ev ? [{ at: end(x.eStub, ev), index: -1, from: endLayer, to: ev.layer, exit: true as const }] : []),
    ]
  }
  /** A lane's segments with their layers, from its start pad (`pts` without repeated points). */
  function laneRuns(x: Built, pts: Pt[]): { a: Pt; b: Pt; layer: string }[] {
    const rv = layerVias(x)
    let cur = split?.lanes.get(x.name)?.layer0 ?? exitVia.get(x.lane.start)?.layer ?? x.tap?.layer ?? rb.layer
    let vi = 0
    const out: { a: Pt; b: Pt; layer: string }[] = []
    for (let s = 0; s < pts.length - 1; s++) {
      if (vi < rv.length && dist(pts[s]!, rv[vi]!.at) < 1e-9) cur = rv[vi++]!.to
      out.push({ a: pts[s]!, b: pts[s + 1]!, layer: x.tap?.runLayers[s] ?? cur })
    }
    return out
  }
  /** Each via on a lane in order from its start pad: tap vias, then layer changes (via rows, fanout exits). */
  function viasOf(x: Built) {
    const tap = x.tap
    const m = tap?.vias.length ?? 0
    const layerAt = (i: number) => (i < m ? tap!.runLayers[i]! : tap!.layer ?? rb.layer)
    return [
      ...(tap?.vias ?? []).map((v, i) => ({ at: v, from: layerAt(i), to: layerAt(i + 1), d: tap!.viaD, hole: tap!.viaHole })),
      ...layerVias(x).map((v) => ({ at: v.at, from: v.from, to: v.to, d: rb.viaDiameter, hole: rb.viaHoleDiameter })),
    ]
  }
  const rawOf = (x: Built, start: Pt[], end: Pt[]) => {
    const raw = [...start, ...x.core.slice(1, -1), ...end.slice().reverse()]
    return raw.filter((q, k) => k === 0 || dist(q, raw[k - 1]!) > 1e-9)
  }

  // Delay (Phase 4 R, src/delay.ts): each segment's length at its layer's ps/mm, plus via barrels. Reported
  // whenever the stackup gives Dk; matched to (and tuned for) with `match: "delay"`.
  if (cfg.match !== undefined && cfg.match !== "length" && cfg.match !== "delay") fail("CONFIG_INVALID", rb, `match is "length" or "delay", not ${JSON.stringify(cfg.match)}`)
  const matchDelay = cfg.match === "delay"
  if (cfg.maxDelaySkew !== undefined && !matchDelay) fail("CONFIG_INVALID", rb, 'maxDelaySkew only applies with match: "delay"')
  if (matchDelay && !ctx.stackup)
    fail("NO_STACKUP_FOR_DELAY", rb, 'match: "delay" needs the board\'s stackup: a <board fabricatorPreset> (pass the circuit as the config\'s `circuit`), or the config\'s `stackup`')
  const dpmFn = ctx.delayPerMm ?? defaultDelayPerMm
  const dpmCache = new Map<string, number>()
  const dpm = (layer: string) => {
    if (!dpmCache.has(layer)) dpmCache.set(layer, dpmFn(layer, ctx.stackup!, Math.min(w, rb.impedance?.byLayer[layer]?.width ?? w)))
    return dpmCache.get(layer)!
  }
  // A lane that starts or ends at a fanout exit continues the fanout's trace from the pin; tscircuit's DRC
  // measures the connection pin to pin, so that trace's length (`lead`) counts in every length rule here
  // (and its delay, at the lane's start layer, in a delay match).
  const own = earlierLengths(srj)
  const leadOf = new Map(built.map((x) => [x.name, entry === "fanout" && (isFanoutExit(x.lane.start) || isFanoutExit(x.lane.end)) ? own.get(x.name) ?? 0 : 0]))
  const lead = built.map((x) => leadOf.get(x.name)!)
  /** A lane's delay with these stubs (ps). */
  const delayOf = (x: Built, start: Pt[] = x.sStub.pts, end: Pt[] = x.eStub.pts) => {
    const y = start === x.sStub.pts && end === x.eStub.pts ? x : { ...x, sStub: { ...x.sStub, pts: start }, eStub: { ...x.eStub, pts: end } }
    const runs = laneRuns(y, rawOf(y, start, end)).map((r) => ({ length: dist(r.a, r.b), layer: r.layer }))
    const l0 = leadOf.get(x.name)!
    return laneDelay(l0 ? [{ length: l0, layer: runs[0]!.layer }, ...runs] : runs, viasOf(y), ctx.stackup!, dpm)
  }
  /** The lanes' delays, or undefined when the stackup can't give them (no stackup, or no Dk) and the bundle doesn't need them. */
  const delaysOf = (bs: Built[]): number[] | undefined => {
    if (!ctx.stackup) return undefined
    try {
      return bs.map((x) => delayOf(x))
    } catch (err) {
      if (err instanceof GuidedLanesError && err.code === "NO_STACKUP_FOR_DELAY") {
        if (matchDelay) fail("NO_STACKUP_FOR_DELAY", rb, err.message.replace(/^NO_STACKUP_FOR_DELAY in bundle "[^"]*": /, "").replace(/\. Fix:.*$/s, ""))
        return undefined
      }
      throw err
    }
  }
  let delays = delaysOf(built)
  let delayLimit: number | undefined
  if (matchDelay) {
    if (cfg.maxDelaySkew !== undefined) {
      try {
        delayLimit = parseTime(cfg.maxDelaySkew, "maxDelaySkew")
      } catch (e) {
        fail("CONFIG_INVALID", rb, (e as Error).message.replace(/^guided-lanes: /, ""))
      }
      if (!(delayLimit! >= 0)) fail("CONFIG_INVALID", rb, `maxDelaySkew must be zero or more, not ${cfg.maxDelaySkew}`)
    } else if (rb.skewLimit !== undefined) delayLimit = rb.skewLimit * dpm(rb.layer)
    else fail("CONFIG_INVALID", rb, 'match: "delay" needs maxDelaySkew (a time such as "2ps"), or a maxLengthSkew to take it from')
  }
  const delayBroken = (ds: number[] | undefined) => matchDelay && ds !== undefined && Math.max(...ds) - Math.min(...ds) > delayLimit! + 1e-8

  let { lanesPts, copper, extraTraces } = assemble(built)

  // Length rules, as tscircuit's DRC checks them (pad to pad, planar): maxLengthSkew over the lanes and
  // the lengthMatchTo connections routed in earlier phases, and min/max length (targetLength ± tolerance).
  const signal = <T,>(xs: T[]) => xs.filter((_, li) => isSig[li])
  // tscircuit's DRC adds DRC_VIA_LENGTH per via to a trace's length (@tscircuit/checks getPcbTraceLength), so
  // the length rules count each lane's vias the same way: a lane that crosses under in a swap block or changes
  // layer in a via row is that much longer to the DRC. Reported lane lengths stay planar.
  const viaLeadOf = (bs: Built[]) => bs.map((x) => viasOf(x).length * DRC_VIA_LENGTH)
  let viaLead = viaLeadOf(built)
  const planarOf = (pts: Pt[][]) => pts.map((q, li) => polylineLength(q) + lead[li]!)
  const lengthsOf = (pts: Pt[][]) => planarOf(pts).map((l, li) => l + viaLead[li]!)
  let lengths = lengthsOf(lanesPts)
  // A part of a bus (src/around.ts) is labelled `BUS/k`: its rules are the bus's, and its siblings already routed
  // (`matchWith`) count like lengthMatchTo connections, so the whole bus is matched as one group.
  const busName = cfg.part !== undefined ? (cfg.bus ?? rb.label.replace(/\/[^/]*$/, "")) : rb.label
  const busData = rb.kind === "bus" && !rb.single ? (srj.buses ?? []).find((x) => x.busId === busName || x.name === busName) : undefined
  const matchTo = (busData?.lengthMatchToConnectionNames ?? []).filter((n) => !rb.connections.some((c) => c.name === n))
  const matchNames = [...new Set([...matchTo, ...(cfg.matchWith ?? [])])].filter((n) => !rb.connections.some((c) => c.name === n))
  const earlier = earlierLengths(srj, true)
  // Bundles routed earlier in this phase count too (a strobe pair before the bus that matches it). A via is
  // copper on every layer it spans, all at one point: it counts once.
  const seenVias = new Set<string>()
  for (const c of ctx.routed) {
    if (c.role === "lane" || c.role === "stub") earlier.set(c.connection, (earlier.get(c.connection) ?? 0) + dist(c.a, c.b))
    else if (c.role === "via") {
      const key = `${c.connection}|${c.a.x.toFixed(6)},${c.a.y.toFixed(6)}`
      if (seenVias.has(key)) continue
      seenVias.add(key)
      earlier.set(c.connection, (earlier.get(c.connection) ?? 0) + DRC_VIA_LENGTH)
    }
  }
  const fixed = matchNames.flatMap((n) => (earlier.has(n) ? [earlier.get(n)!] : []))
  const rules = { skewLimit: rb.skewLimit, minLength: rb.minLength, maxLength: rb.maxLength, fixed }
  const broken = (ls: number[]) => {
    const all = [...ls, ...fixed]
    return (
      (rb.skewLimit !== undefined && Math.max(...all) - Math.min(...all) > rb.skewLimit + 1e-8) ||
      ls.some((l) => (rb.minLength !== undefined && l < rb.minLength - 1e-8) || (rb.maxLength !== undefined && l > rb.maxLength + 1e-8))
    )
  }
  // Stub tuning: only when a rule is broken, so a valid route is never touched (src/tune.ts).
  let tuning: BundleReport["tuning"]
  let tuneShortfall: TuneResult["shortfall"] = []
  if ((broken(signal(lengths)) || delayBroken(delays && signal(delays))) && cfg.tune !== false) {
    const tuneEnd = (x: Built, which: "start" | "end"): TuneEnd => {
      const st = which === "start" ? x.sStub : x.eStub
      const pad = which === "start" ? x.lane.start : x.lane.end
      const from = which === "start" ? (x.tap?.vias.length ?? 0) : 0
      const variants = [st.pts]
      // Longer straight exits leave room for meanders; each one's join point stays on the lane's first straight.
      if (st.grow && !x.tap)
        for (let a = 0.25; a <= rb.maxUncoupled; a += 0.25) {
          let v: Stub
          try {
            v = st.grow(a)
          } catch {
            break
          }
          if (polylineLength(v.pts) > rb.maxUncoupled - lmin) break
          if (Math.abs(polylineLength(v.pts) - polylineLength(variants[variants.length - 1]!)) > 1e-6) variants.push(v.pts)
        }
      const p0 = st.pts[from]!
      const p1 = st.pts[from + 1]
      return { variants, from, keepOut: from === 0 && p1 ? padHalfExtent(pad, dir(p0, p1)) + lmin : lmin }
    }
    // Only signal lanes are tuned; guards keep their stubs (expand puts them back in lane order).
    const sigBuilt = built.filter((_, li) => isSig[li])
    const sigLead = lead.map((l, li) => l + viaLead[li]!).filter((_, li) => isSig[li])
    const lanesIn: TuneLane[] = sigBuilt.map((x, i) => ({ name: x.name, start: tuneEnd(x, "start"), end: tuneEnd(x, "end"), inner: x.core.slice(1, -1), ...(sigLead[i] ? { lead: sigLead[i] } : {}) }))
    /** The stubs of the last lanes known clear: stage 1's, then each candidate the tuner accepts. */
    let cleanStubs = built.map((x) => ({ start: x.sStub.pts, end: x.eStub.pts }))
    const expand = (stubs: { start: Pt[]; end: Pt[] }[]) => {
      let k = 0
      return built.map((x, li) => (isSig[li] ? stubs[k++]! : { start: x.sStub.pts, end: x.eStub.pts }))
    }
    /** The lanes with these stubs, their join points moved along the lane's first and last straights. */
    const withStubs = (stubs: { start: Pt[]; end: Pt[] }[]): Built[] | undefined => {
      const out: Built[] = []
      for (let i = 0; i < built.length; i++) {
        const x = built[i]!
        const { start, end } = stubs[i]!
        if (start === x.sStub.pts && end === x.eStub.pts) {
          out.push(x)
          continue
        }
        const core = x.core.slice()
        const Js = start[start.length - 1]!
        const Je = end[end.length - 1]!
        // A join point may not pass the lane's next vertex (or the other end's join point).
        const room = (J: Pt, old: Pt, next: Pt) => dot(sub(next, J), dir(old, next)) >= lmin - 1e-9
        if (!room(Js, core[0]!, core.length === 2 ? Je : core[1]!) || !room(Je, core[core.length - 1]!, core.length === 2 ? Js : core[core.length - 2]!)) return undefined
        core[0] = Js
        core[core.length - 1] = Je
        out.push({ ...x, core, sStub: { pts: start, j: x.sStub.j }, eStub: { pts: end, j: x.eStub.j } })
      }
      return out
    }
    const result = tuneStubs({
      lanes: lanesIn,
      width: w,
      clearance: rb.clearance,
      minSegment: lmin,
      maxUncoupled: rb.maxUncoupled,
      // By delay, the lanes are tuned to the delay skew alone; the planar rules are checked after, as the DRC does.
      ...(matchDelay
        ? {
            skewLimit: delayLimit,
            measure: {
              unit: "ps",
              of: (i: number, start: Pt[], end: Pt[]) => delayOf(sigBuilt[i]!, start, end),
              perMm: (i: number, which: "start" | "end") => {
                const x = sigBuilt[i]!
                const runs = laneRuns(x, rawOf(x, x.sStub.pts, x.eStub.pts))
                return dpm(which === "start" ? runs[Math.min(x.tap?.vias.length ?? 0, runs.length - 1)]!.layer : runs[runs.length - 1]!.layer)
              },
            },
          }
        : rules),
      accept: (stubs) => {
        const full = expand(stubs)
        const bs = withStubs(full)
        if (!bs) return false
        // The tuner changes one lane per candidate, and the last accepted lanes are clear (stage 1's were checked
        // above): only copper of lanes whose stubs changed since then can break clearance.
        const changed = new Set(bs.filter((x, li) => full[li]!.start !== cleanStubs[li]!.start || full[li]!.end !== cleanStubs[li]!.end).map((x) => x.name))
        try {
          assemble(bs, changed)
          cleanStubs = full
          return true
        } catch (err) {
          if (err instanceof GuidedLanesError) return false
          throw err
        }
      },
    })
    tuneShortfall = result.shortfall
    if (result.lanes.some((l) => l.added > 0)) {
      const bs = withStubs(expand(result.lanes))!
      ;({ lanesPts, copper, extraTraces } = assemble(bs))
      built.splice(0, built.length, ...bs)
      viaLead = viaLeadOf(built)
      lengths = lengthsOf(lanesPts)
      delays = delaysOf(built)
      uncoupled.splice(0, uncoupled.length, ...bs.map((x) => ({ s: polylineLength(x.sStub.pts), e: polylineLength(x.eStub.pts) })))
    }
    tuning = {
      ...(matchDelay ? { unit: "ps" as const } : {}),
      ...(result.window ? { window: result.window } : {}),
      lanes: result.lanes.filter((l) => l.added > 0).map((l) => ({ connection: l.name, added: l.added, ...(l.measured !== undefined ? { delayAdded: l.measured } : {}) })),
      ...(result.shortfall.length ? { shortfall: result.shortfall.map((s) => ({ connection: s.name, need: s.need, reason: s.reason })) } : {}),
    }
  }
  // Tuning zone: what the stubs couldn't absorb (src/meander.ts).
  // A swapped bus whose lanes cross under different numbers of times (each crossing is two vias, which the DRC
  // counts as length) tries a zone on its longest straight when the stubs can't absorb the difference.
  const zoneCfg: TuneZoneConfig | undefined =
    typeof cfg.tune === "object" ? cfg.tune : cfg.tune === undefined && swapsReport.length && rb.kind === "bus" && !split && !rb.guards ? { at: "auto" } : undefined
  let zoneShortfall: { name: string; need: number; reason: string }[] = []
  if (zoneCfg && broken(signal(lengths))) {
    if (rb.guards) fail("TUNE_ZONE_UNSUPPORTED", rb, "a bus with guard lanes doesn't take a tuning zone yet: its guards would have to fan out with it")
    if (rb.kind !== "bus" || split) fail("TUNE_ZONE_UNSUPPORTED", rb, rb.kind !== "bus" ? "a pair is tuned with its skew bumps, not a zone" : "a split bus runs on two layers; its zone would have to as well")
    const z = placeTuningZone({
      ctx,
      rb,
      cfg: zoneCfg,
      centerline,
      lanes: built.map((x, i) => ({ name: x.name, core: x.core, length: lengths[i]! })),
      lmin,
      layers: [...new Set([rb.layer, ...rows.map((r) => r.to)])],
      rules,
      accept: (cores) => {
        const bs = built.map((x, i) => ({ ...x, core: cores[i]! }))
        try {
          return { bs, ...assemble(bs) }
        } catch (err) {
          if (err instanceof GuidedLanesError) return err
          throw err
        }
      },
    })
    if ("shortfall" in z) zoneShortfall = z.shortfall
    else {
      built.splice(0, built.length, ...z.bs)
      ;({ lanesPts, copper, extraTraces } = z)
      viaLead = viaLeadOf(built)
      lengths = lengthsOf(lanesPts)
      // The zone tunes planar length; a bus matched by delay is rechecked by delay below.
      delays = delaysOf(built)
      // The zone's window is planar length (mm). Under match "delay" the stubs' window is in ps and stays as
      // tuning.window (tuning.unit says so); the zone's mm window goes on the zone, so no number carries the wrong unit.
      const delayUnit = tuning?.unit === "ps"
      tuning = {
        ...(tuning ?? { lanes: [] }),
        window: delayUnit ? tuning!.window : z.window ?? tuning?.window,
        zone: { ...z.report, ...(z.window ? { window: z.window } : {}) },
      } as BundleReport["tuning"]
      if (!tuning!.window) delete tuning!.window
    }
  }
  const why = (name?: string) => {
    const z = zoneShortfall.find((x) => name === undefined || x.name === name)
    if (z) return `; the tuning zone couldn't fix lane ${z.name}: ${z.reason}`
    const s = tuneShortfall.find((x) => name === undefined || x.name === name)
    return s ? `; stub tuning couldn't fix lane ${s.name}: ${s.reason}` : cfg.tune === false ? "; stub tuning is off (tune: false)" : ""
  }
  // A part tuned against its siblings (`matchWith`) is refused when the bus as a whole still breaks its skew, so the
  // solver learns why (src/solver.ts matchParts).
  const siblings = (cfg.matchWith ?? []).flatMap((n) => (earlier.has(n) && !rb.connections.some((c) => c.name === n) ? [earlier.get(n)!] : []))
  const sig = signal(lengths)
  const skew = siblings.length ? Math.max(...sig, ...siblings) - Math.min(...sig, ...siblings) : spread(lengths)
  const delaySkew = delays ? spread(delays) : undefined
  if (matchDelay && delaySkew! > delayLimit! + 1e-8)
    fail("DELAY_SKEW_EXCEEDED", rb, `the lanes' delays differ by ${delaySkew!.toFixed(3)} ps, over the ${+delayLimit!.toFixed(4)} ps maxDelaySkew${why()}`)
  if (rb.kind === "bus" && rb.skewLimit !== undefined && skew > rb.skewLimit + 1e-8)
    fail("SKEW_EXCEEDED", rb, `${siblings.length ? "skew with the bus's other parts" : "bus skew"} is ${skew.toFixed(3)} mm, over its ${rb.skewLimit} mm maxLengthSkew${viaLead.some((v) => v > 0) ? ` (as tscircuit's DRC measures it: each via counts ${DRC_VIA_LENGTH} mm)` : ""}${why()}`)
  lengths.forEach((len, li) => {
    const name = built[li]!.name
    if (!isSig[li]) return
    if (rb.minLength !== undefined && len < rb.minLength - 1e-8)
      fail("LENGTH_OUT_OF_BOUNDS", rb, `lane ${name} is ${len.toFixed(3)} mm, under the ${+rb.minLength.toFixed(4)} mm minimum length${why(name)}`, name)
    if (rb.maxLength !== undefined && len > rb.maxLength + 1e-8)
      fail("LENGTH_OUT_OF_BOUNDS", rb, `lane ${name} is ${len.toFixed(3)} mm, over the ${+rb.maxLength.toFixed(4)} mm maximum length; tuning only adds length, so shorten the path`, name)
  })

  // Step 9: emit and report.
  const traces: SrjTrace[] = []
  /** Each lane's vias in order from its start pad: tap vias, then via rows. */
  const laneVias = built.map(viasOf)
  // Matched lanes should take the same number of vias (a via adds delay and a discontinuity). A tree that
  // changes layer before some lines join leaves them uneven: say so whenever the bundle matches lengths.
  {
    const counts = built.map((x, li) => ({ name: x.name, n: laneVias[li]!.length })).filter((_, li) => isSig[li])
    const lo = Math.min(...counts.map((c) => c.n))
    const hi = Math.max(...counts.map((c) => c.n))
    if (rb.kind === "pair" && swapsReport.length)
      rb.warnings.push(
        `P and N cross over once (${counts.find((c) => c.n === hi)!.name} through 2 vias, its partner matched beside it). Many receivers can invert a pair's polarity themselves (PCIe, USB 3, some MIPI PHYs): swapping the pins in the schematic saves the vias`,
      )
    else if (counts.length > 1 && hi > lo && swapsReport.length && (rb.skewLimit !== undefined || matchDelay))
      rb.warnings.push(
        `lanes take ${lo} to ${hi} vias where they cross under in swap blocks; lengths are matched with the vias counted as the DRC counts them (${DRC_VIA_LENGTH} mm each)`,
      )
    else if (counts.length > 1 && hi > lo && (rb.skewLimit !== undefined || matchDelay))
      rb.warnings.push(
        `lanes take ${lo} to ${hi} vias (${counts.filter((c) => c.n === hi).map((c) => c.name).join(", ")} take ${hi}); a matched bus usually keeps via counts even. Move the layer change past the last tap, or change layer on every line`,
      )
  }
  lanesPts.forEach((pts, li) => {
    const name = built[li]!.name
    // A guard's trace carries its net's id, which tscircuit maps to the net (src/guard.ts).
    const guardNet = guardNetOf(name)
    const t = guardNet ? toTrace(`${name.replace("~", "_")}_0`, guardNet, pts, w, rb.layer) : toTrace(`${name}_guided_0`, name, pts, w, split?.lanes.get(name)?.layer ?? built[li]!.tap?.layer ?? rb.layer)
    const vias = laneVias[li]!
    if (vias.length) {
      // Each via is a vertex of its own: the run into it is on its from layer, the run out on its to layer.
      const route: SrjTrace["route"] = []
      let cur = vias[0]!.from
      let vi = 0
      pts.forEach((q, i) => {
        const v = vias[vi]
        if (v && dist(q, v.at) < 1e-9 && (i > 0 || (built[li]!.tap?.vias.length ?? 0) === 0)) {
          route.push(
            { route_type: "wire", x: q.x, y: q.y, width: w, layer: v.from },
            { route_type: "via", x: q.x, y: q.y, from_layer: v.from, to_layer: v.to, via_diameter: v.d, via_hole_diameter: v.hole },
            { route_type: "wire", x: q.x, y: q.y, width: w, layer: v.to },
          )
          cur = v.to
          vi++
        } else route.push({ route_type: "wire", x: q.x, y: q.y, width: w, layer: cur })
      })
      t.route = route
    }
    traces.push(t)
  })
  extraTraces.forEach((t, k) => traces.push(toTrace(`${t.name}_guided_extra_${k}`, t.name, t.pts, w, t.layer)))

  // Guard lanes: stitching vias along each one's run at pitch, then the report (src/guard.ts).
  let guardsReport: BundleReport["guards"]
  if (rb.guards) {
    guardsReport = []
    const sameNet = netMatcher(srj)
    const placed: Pt[] = []
    const others = [...copper, ...ctx.routed]
    built.forEach((x, li) => {
      if (isSig[li]) return
      const st = rb.guards!.opts.stitch
      const res = st !== undefined ? stitchVias({ core: x.core, connection: x.name, netId: rb.guards!.netId, layer: rb.layer, width: w, stitch: st, viaDiameter: rb.viaDiameter, viaHoleDiameter: rb.viaHoleDiameter, rules: rb.rules, copper: others, srj, sameNet, placed }) : undefined
      res?.vias.forEach((q, k) => {
        placed.push(q)
        traces.push(stitchTrace(`${x.name.replace("~", "_")}_via_${k}`, rb.guards!.netId, q, rb.layer, w, rb.rules.layerCount, rb.viaDiameter, rb.viaHoleDiameter))
        // Through the board: later bundles keep clear of it on every layer.
        for (const layer of copperLayers(rb.rules.layerCount)) copper.push({ a: q, b: q, width: rb.viaDiameter, layer, connection: x.name, bundle: rb.label, role: "via" })
      })
      guardsReport!.push({
        net: rb.guards!.netId,
        from: pinLabel(srj, x.lane.start),
        to: pinLabel(srj, x.lane.end),
        slot: li,
        length: lengths[li]!,
        vias: res?.vias ?? [],
        ...(res ? { longestGap: +res.longestGap.toFixed(3) } : {}),
      })
      if (res && res.longestGap > st! * 1.5 + 1e-9)
        rb.warnings.push(`guard ${pinLabel(srj, x.lane.start)}–${pinLabel(srj, x.lane.end)} runs ${res.longestGap.toFixed(2)} mm without a stitching via (aimed every ${st} mm): no room for one there`)
    })
  }

  const metricSegs = copper.filter((c) => c.role === "lane" || c.role === "stub")
  const metricObstacles = srj.obstacles
    .filter((o) => !o.isCopperPour && (o.layers.includes(rb.layer) || o.isNonPlatedHole))
    .map((o) => ({ shape: obstacleShape(o), connectedTo: o.connectedTo, extra: o.isNonPlatedHole ? Math.max(0, (srj.minTraceToHoleEdgeClearance ?? rb.clearance) - rb.clearance) : 0 }))
  const cell = detourCell(p, srj.bounds)
  const lanesReport: LaneReport[] = built.flatMap((x, i) => {
    if (!isSig[i]) return []
    const pts = lanesPts[i]!
    const direct = detourMemo(srj, `${rb.layer}|${rb.clearance}|${srj.minTraceToHoleEdgeClearance}|${x.name}|${pts[0]!.x},${pts[0]!.y}|${pts[pts.length - 1]!.x},${pts[pts.length - 1]!.y}|${w / 2 + rb.clearance}|${cell}`, () =>
      freePathLength(pts[0]!, pts[pts.length - 1]!, x.name, metricObstacles, w / 2 + rb.clearance, srj.bounds, cell),
    )
    return [{
      connection: x.name,
      length: lengths[i]! - viaLead[i]!,
      uncoupledStart: uncoupled[i]!.s,
      uncoupledEnd: uncoupled[i]!.e,
      ...(lead[i] ? { fanoutLength: lead[i] } : {}),
      detour: direct && direct > 1e-9 ? polylineLength(pts) / direct : 1,
      grouped: groupedShare(x.name, metricSegs, p * 1.5),
      ...(laneVias[i]!.length ? { vias: laneVias[i]!.map((v) => ({ at: v.at, from: v.from, to: v.to })) } : {}),
      ...(split ? { layer: split.lanes.get(x.name)!.layer } : {}),
      ...(delays ? { delay: delays[i]! } : {}),
    }]
  })
  return {
    traces,
    copper,
    centerline,
    report: {
      bundle: rb.label,
      kind: rb.single ? "trace" : rb.kind,
      layer: rb.layer,
      width: w,
      pitch: p,
      cornerLength: c0,
      ...(cornerRadius !== undefined ? { cornerRadius } : {}),
      lanes: lanesReport,
      skew,
      pathSkew,
      localSkew,
      bumps,
      ...(tuning ? { tuning } : {}),
      ...(rb.skewLimit !== undefined || rb.minLength !== undefined || rb.maxLength !== undefined
        ? {
            lengthRules: {
              ...(rb.skewLimit !== undefined ? { maxLengthSkew: rb.skewLimit } : {}),
              ...(rb.minLength !== undefined ? { minLength: rb.minLength } : {}),
              ...(rb.maxLength !== undefined ? { maxLength: rb.maxLength } : {}),
              ...(matchTo.length ? { lengthMatchTo: matchTo } : {}),
            },
          }
        : {}),
      ...(matchDelay ? { match: "delay" as const, maxDelaySkew: delayLimit! } : {}),
      ...(delaySkew !== undefined ? { delaySkew } : {}),
      ...(bendSkew.length ? { bendSkew } : {}),
      ...(swapsReport.length ? { swaps: swapsReport } : {}),
      ...(taperReport ? { taper: taperReport } : {}),
      ...(teeReport ? { tee: teeReport } : {}),
      ...(rows.length || split?.rows.length ? { viaRows: [...rows.map((r) => ({ at: r.at, from: r.from, to: r.to, rows: r.rows, length: r.length, halfWidth: r.halfWidth, rowPitch: r.rowPitch })), ...(split?.rows ?? [])] } : {}),
      ...(split ? { split: { layers: rb.layers!, lanes: split.byLayer } } : {}),
      totalLength: signal(planarOf(lanesPts)).reduce((a, b) => a + b, 0),
      bends: signal(lanesPts).reduce((a, pts) => a + countBends(pts, 1, arcs.length ? arcChord : undefined), 0),
      longestLine: Math.max(...signal(planarOf(lanesPts))),
      ...(guardsReport ? { guards: guardsReport } : {}),
      rules: {
        clearance: rb.clearance,
        ...(rb.spacingToOther ? { spacingToOtherSignals: rb.spacingToOther(w) } : {}),
        boardEdge: rb.rules.boardEdge,
        viaDiameter: rb.viaDiameter,
        viaHoleDiameter: rb.viaHoleDiameter,
        ...(rb.targetImpedance !== undefined ? { targetImpedance: rb.targetImpedance } : {}),
      },
      warnings: rb.warnings,
    },
  }
}



/**
 * Put a tuning zone (src/meander.ts) on a routed bus: pick the straight (`at`, else the longest one every lane
 * runs along), plan the zone there at a few meander heights, and keep the first whose widest stretch passes the
 * fit check (src/fit.ts), whose lanes `accept` takes (stage 1's checks) and whose lengths meet the rules.
 * Returns the accepted lanes and the zone's report, or the lanes no zone can fix; throws BUNDLE_DOES_NOT_FIT
 * when a zone that would fix them has nowhere to go.
 */
function placeTuningZone<T extends { lanesPts: Pt[][] }>(o: {
  ctx: RouteContext
  rb: ResolvedBundle
  cfg: TuneZoneConfig
  centerline: Pt[]
  lanes: { name: string; core: Pt[]; length: number }[]
  lmin: number
  layers: string[]
  rules: { skewLimit?: number; minLength?: number; maxLength?: number; fixed: number[] }
  accept: (cores: Pt[][]) => T | GuidedLanesError
}): (T & { window?: [number, number]; report: NonNullable<NonNullable<BundleReport["tuning"]>["zone"]> }) | { shortfall: { name: string; need: number; reason: string }[] } {
  const { rb, cfg, lanes, lmin } = o
  const w = rb.width
  const names = lanes.map((l) => l.name)
  const amplitude = cfg.amplitude !== undefined ? parseLength(cfg.amplitude, "tune.amplitude") : Math.min(2, 6 * (w + rb.clearance))
  const spacing = cfg.spacing !== undefined ? parseLength(cfg.spacing, "tune.spacing") : undefined
  const length = cfg.length !== undefined ? parseLength(cfg.length, "tune.length") : undefined
  if (spacing !== undefined && spacing < w + rb.clearance - 1e-9)
    fail("PITCH_TOO_SMALL", rb, `tune.spacing ${spacing} mm leaves under the ${rb.clearance} mm clearance between a lane's own ${w} mm loops`)
  const maxLateral = lanes.length * rb.pitch + 1
  let straights = zoneStraights(o.centerline, lanes.map((l) => l.core), lmin, maxLateral).filter((st) => st.offsets.length === lanes.length)
  const at = cfg.at
  if (at === "auto") straights.sort((a, b) => b.to - b.from - (a.to - a.from) || a.k - b.k)
  else {
    const away = (st: ZoneStraight) => pointSegDist(at, add(st.origin, mul(st.u, st.from)), add(st.origin, mul(st.u, st.to)))
    straights.sort((a, b) => away(a) - away(b) || b.to - b.from - (a.to - a.from))
    // The designer chose the straight: the zone stays on it.
    if (straights.length) straights = straights.filter((st) => st.k === straights[0]!.k)
  }
  const where = (q: Pt) => `(${q.x.toFixed(3)}, ${q.y.toFixed(3)})`
  if (!straights.length) fail("BUNDLE_DOES_NOT_FIT", rb, "no straight of the guide carries every lane straight for the tuning zone (bends, joins and via rows break them up)", "tuning zone")
  let shortfall: { name: string; need: number; reason: string }[] | undefined
  let tooShort: { need: number; has: number; st: ZoneStraight } | undefined
  let misfit: { spot: FitSpot; plan: ZonePlan } | undefined
  let refused: { err: GuidedLanesError; from: Pt } | undefined
  let checks = 0
  for (const st of straights) {
    const plans = planZones({
      lanes: lanes.map((l, i) => ({ name: l.name, offset: st.offsets[i]!, length: l.length })),
      width: w,
      clearance: rb.clearance,
      minSegment: lmin,
      amplitude,
      ...(spacing !== undefined ? { spacing } : {}),
      ...(length !== undefined ? { length } : {}),
      ...o.rules,
    })
    for (const plan of plans) {
      if (plan.shortfall.length) {
        shortfall ??= plan.shortfall
        continue
      }
      const room = st.to - st.from
      if (plan.length > room + 1e-9) {
        if (!tooShort || room > tooShort.has) tooShort = { need: plan.length, has: room, st }
        continue
      }
      const s0 = at === "auto" ? (st.from + st.to - plan.length) / 2 : Math.min(Math.max(dot(sub(at, st.origin), st.u) - plan.length / 2, st.from), st.to - plan.length)
      const [m0, m1] = plan.meanders
      if (m1 - m0 > 1e-6) {
        const fit = checkZoneFit(o.ctx.srj, rb, names, add(st.origin, mul(st.u, s0 + m0)), add(st.origin, mul(st.u, s0 + m1)), plan.envelope, o.layers)
        if (fit.misfit) {
          misfit ??= { spot: fit.misfit, plan }
          continue
        }
      }
      const cores = lanes.map((l, i) => spliceZone(l.core, zoneToWorld(st, s0, plan.lanes[i]!.pts)))
      if (cores.some((c) => !c)) continue
      if (++checks > 24) break
      const r = o.accept(cores as Pt[][])
      if (r instanceof GuidedLanesError) {
        refused ??= { err: r, from: add(st.origin, mul(st.u, s0)) }
        continue
      }
      const env = plan.envelope
      return {
        ...r,
        ...(plan.window ? { window: plan.window } : {}),
        report: {
          from: add(st.origin, mul(st.u, s0)),
          to: add(st.origin, mul(st.u, s0 + plan.length)),
          length: plan.length,
          width: Math.max(...env) - Math.min(...env),
          lanes: plan.lanes.filter((l) => l.added > 1e-9).map((l) => ({ connection: l.name, added: l.added, meanders: l.bumps, amplitude: l.amplitude })),
        },
      }
    }
    if (checks > 24) break
  }
  if (misfit) {
    const { spot, plan } = misfit
    const names3 = spot.blockers.slice(0, 3).join(", ") + (spot.blockers.length > 3 ? ` and ${spot.blockers.length - 3} more` : "")
    const hi = Math.max(...plan.lanes.map((l) => l.amplitude))
    throw Object.assign(
      new GuidedLanesError(
        "BUNDLE_DOES_NOT_FIT",
        rb.label,
        `the tuning zone spreads its lanes ${(Math.max(...plan.envelope) - Math.min(...plan.envelope) + w).toFixed(3)} mm wide (meanders up to ${hi.toFixed(2)} mm high) but near ${where(spot.near)} runs into ${names3 || "something"}${spot.shift !== undefined ? `; it fits ${Math.abs(spot.shift).toFixed(3)} mm to the ${spot.shift > 0 ? "left" : "right"}` : ""}. Move tune.at to a straight with room, lower tune.amplitude, or give it a longer tune.length`,
        `tuning zone ${where(spot.from)}–${where(spot.to)}`,
      ),
      { fit: spot },
    )
  }
  if (refused) fail("BUNDLE_DOES_NOT_FIT", rb, `the tuning zone breaks a rule where it goes: ${refused.err.message.replace(/\. Fix: .*$/, "")}`, `tuning zone at ${where(refused.from)}`)
  if (tooShort)
    fail(
      "BUNDLE_DOES_NOT_FIT",
      rb,
      `the tuning zone needs ${tooShort.need.toFixed(2)} mm of straight${length !== undefined ? "" : " for its fan-out, meanders and fan-in"}; the longest straight every lane runs along has ${tooShort.has.toFixed(2)} mm`,
      `tuning zone on ${where(add(tooShort.st.origin, mul(tooShort.st.u, tooShort.st.from)))}–${where(add(tooShort.st.origin, mul(tooShort.st.u, tooShort.st.to)))}`,
    )
  return { shortfall: shortfall ?? lanes.map((l) => ({ name: l.name, need: 0, reason: "no zone placement brought the lanes into the window" })) }
}

/** Planar length of every connection earlier phases routed, summed over its traces (as the solver's lengthMatchTo check measures it). */
/** Stage 1 sees a merged net as its tap pad and end pads only: each net's points are replaced by `points`. */
function withTaps(srj: SimpleRouteJsonInput, points: Record<string, SrjPoint[]>): SimpleRouteJsonInput {
  if (!Object.keys(points).length) return srj
  return { ...srj, connections: srj.connections.map((c) => (points[c.name] ? { ...c, pointsToConnect: points[c.name]! } : c)) }
}

/**
 * Same-net merging for the guides planner: every net with several pads away from the bundle's end is one
 * lane, tapping at one of them; each other pad is joined to the net's copper (the lane, its stub, an earlier
 * join) by a path found against the routed lanes and everything else on the layer (see joins.ts). Returns
 * the joins by net, each from the copper it ends on to the new pad's centre.
 */
function joinExtras(
  ctx: RouteContext,
  rb: ResolvedBundle,
  lanes: CopperSeg[],
  merged: Map<string, { cands: Pad[]; keep: SrjPoint[]; at: number }>,
  w: number,
  lmin: number,
): Record<string, Pt[][]> {
  const { srj } = ctx
  const sameNet = netMatcher(srj)
  const out: Record<string, Pt[][]> = {}
  const holeClear = rb.rules.traceToHole
  const all: CopperSeg[] = [...ctx.routed, ...lanes]
  for (const t of srj.traces ?? []) {
    const wires = t.route.filter((r): r is SrjWire => r.route_type === "wire")
    for (let i = 0; i < wires.length - 1; i++)
      if (wires[i]!.layer === wires[i + 1]!.layer) all.push({ a: wires[i]!, b: wires[i + 1]!, width: wires[i]!.width, layer: wires[i]!.layer, connection: t.connection_name ?? t.pcb_trace_id, bundle: "(earlier phase)", role: "lane" })
    for (const r of t.route)
      if (r.route_type === "via")
        for (const layer of [String(r.from_layer), String(r.to_layer)])
          all.push({ a: r as unknown as Pt, b: r as unknown as Pt, width: Number(r.via_diameter ?? rb.rules.existingViaDiameter), layer, connection: t.connection_name ?? t.pcb_trace_id, bundle: "(earlier phase)", role: "via" })
  }
  // The board's outline box; the joins keep inside it by the edge clearance, and checkClearance checks the outline itself.
  const boardBox = outlineBox(rb.rules.outline)
  // Nets with the fewest pads first: the big net (a ground) finds its way around the small ones, not the other way round.
  for (const [name, m] of [...merged].sort((x, y) => x[1].cands.length - y[1].cands.length)) {
    const tap = m.cands[m.at]!
    const extras = m.cands.filter((_, k) => k !== m.at)
    const mine = (n: string) => sameNet(n, name)
    const world: JoinWorld = {
      width: w,
      clearance: rb.clearance,
      bounds: boardBox,
      spacingToOther: rb.spacingToOther,
      edge: rb.rules.boardEdge + w / 2 + 0.1,
      lmin,
      shapes: srj.obstacles.filter((o) => !o.isCopperPour && (o.layers.includes(rb.layer) || o.isNonPlatedHole) && !o.connectedTo.some(mine)).map((o) => ({ shape: obstacleShape(o), clear: o.isNonPlatedHole ? holeClear : rb.clearance })),
      copper: all.filter((c) => c.layer === rb.layer && !mine(c.connection)),
    }
    const own = all.filter((c) => c.layer === rb.layer && mine(c.connection) && c.role !== "via")
    // What a join may end on inside a pad: an oval pad's bounding box has corners with no copper, so use its inscribed circle.
    const inner = (x: Pad): RectShape | undefined => {
      const o = srj.obstacles.find((q) => (q.type as string) === "oval" && dist(q.center, x.pos) < 1e-6)
      return o ? { center: o.center, width: Math.min(o.width, o.height), height: Math.min(o.width, o.height), circle: true } : x.shape
    }
    const goal: JoinGoal = { shapes: [inner(tap)].filter((q): q is RectShape => !!q), segs: own.map((c) => ({ a: c.a, b: c.b })) }
    const r = joinNet(world, goal, extras.map((x) => ({ label: x.label, pos: x.pos, shape: inner(x) })))
    if (r.failed) fail("TREE_NO_ROUTE", rb, `no clear path joins pad ${r.failed} to the rest of net ${name}; other nets' pads and lanes hem it in. Fix: move the pad's neighbours, free a channel, or leave the net on a plane`, name)
    out[name] = r.joins
    // The next net keeps clear of these.
    for (const l of r.joins) for (let i = 0; i < l.length - 1; i++) all.push({ a: l[i]!, b: l[i + 1]!, width: w, layer: rb.layer, connection: name, bundle: rb.label, role: "extra" })
  }
  return out
}

/* ------------------------------------------------------------------ */
/* Split bundles: a bus on two layers along one guide                  */
/* ------------------------------------------------------------------ */

/** A split lane's layers: the one it runs the guide on, the one it leaves its start pad on, and its vias in order. */
export interface LaneLayers {
  layer: string
  layer0: string
  vias: { at: Pt; from: string; to: string }[]
}

/** What `splitLanes` hands back to stage 1. */
interface SplitResult {
  /** Each lane's core from the full-width end to the full-width end, as `cores` (for the length report). */
  cores: Pt[][]
  lanes: Map<string, LaneLayers>
  rows: ViaRowReport[]
  byLayer: Record<string, string[]>
}

/**
 * Split bundles (`layers`): stage 1 has built every lane at full width, stubs and all. Each half of the lanes
 * (src/order.ts laneLayers) now becomes a block around a line of its own: at full width out to past the stubs,
 * where the lanes that must change layer drop through a via row (src/viarow.ts), then one 45° shift onto the
 * guide, the guide, and the same back at the far end. Lanes are offsets of their block's line, so every lane
 * keeps its exact pitch through the shift; the half that stays starts its shift only past the other half's vias.
 */
function splitLanes(
  ctx: RouteContext,
  rb: ResolvedBundle,
  cfg: BundleConfig,
  centerline: Pt[],
  ordered: LanePlan[],
  offsets: number[],
  built: { lane: LanePlan; name: string; core: Pt[]; sStub: Stub; eStub: Stub }[],
  lmin: number,
  swap?: { blocks: (0 | 1)[]; endOrder: string[]; real: Map<string, { end: Pad }> },
): SplitResult {
  const layers = rb.layers!
  const p = rb.pitch
  const w = rb.width
  const place = laneLayers(ordered.map((l) => l.conn.name), layers, cfg.split, swap?.blocks)
  const blocks = [0, 1].map((k) => {
    const idx = ordered.map((_, i) => i).filter((i) => place.get(ordered[i]!.conn.name)!.block === k)
    return { idx, dM: ((idx.length - 1) * p) / 2, layer: layers[k]! }
  })
  // Lane swaps: a lane leaves its start slot and reaches its own far slot (each layer keeps its lanes' order at
  // both ends, so it only gathers them into its block and spreads them out again, no crossings).
  const slotAt = (i: number, start: boolean) => (start || !swap ? i : swap.endOrder.indexOf(ordered[i]!.conn.name))
  // Each slot's join point at full width, before any lane's core changes.
  const joinAt = built.map((x) => ({ s: x.core[0]!, e: x.core[x.core.length - 1]! }))
  const builtIx = new Map(built.map((x, k) => [x.name, k]))
  const need = w + rb.clearance
  const placer = ctx.viaRow ?? defaultViaRow
  const rules = rb.rules
  const rows: ViaRowReport[] = []
  /** The layer a pad leaves its lane on: the lane's own when the pad is on it, else the pad's. */
  const padLayer = (pad: Pad, layer: string) => (pad.layers.includes(layer) || pad.point.layer === layer ? layer : (layers.find((l) => pad.layers.includes(l)) ?? pad.point.layer))
  const last = centerline.length - 1
  const ends = (["start", "end"] as const).map((which) => {
    const start = which === "start"
    const P = centerline[start ? 0 : last]!
    const u = start ? dir(centerline[0]!, centerline[1]!) : dir(centerline[last]!, centerline[last - 1]!)
    // Lane offsets are + left looking along the guide; at the far end u looks back along it.
    const nF = start ? perpLeft(u) : mul(perpLeft(u), -1)
    const jMax = Math.max(...built.map((x) => (start ? x.sStub.j : x.eStub.j)))
    // Each block's lanes that change layer here, grouped by the layer they leave their pads on.
    const rowOf = new Map<number, { pts: Pt[]; via: Pt; from: string }>()
    let rowEnd = -Infinity
    let viaEnd = -Infinity
    for (const [k, b] of blocks.entries()) {
      const groups = new Map<string, number[]>()
      for (const i of b.idx) {
        const pad = start ? ordered[i]!.start : (swap?.real.get(ordered[i]!.conn.name)?.end ?? ordered[i]!.end)
        const from = padLayer(pad, b.layer)
        if (from !== b.layer) groups.set(from, [...(groups.get(from) ?? []), i])
      }
      // A via row takes lanes side by side at the pitch: with lane swaps a layer's lanes may sit apart at this
      // end, so each run of neighbouring slots gets its own row.
      const runs: [string, number[]][] = []
      for (const [from, idx] of groups) {
        const bySlot = [...idx].sort((a, b) => slotAt(a, start) - slotAt(b, start))
        bySlot.forEach((i, k) => {
          if (k > 0 && slotAt(i, start) === slotAt(bySlot[k - 1]!, start) + 1) runs[runs.length - 1]![1].push(i)
          else runs.push([from, [i]])
        })
      }
      for (const [from, idx] of runs) {
        const cG = idx.reduce((s, i) => s + offsets[slotAt(i, start)]!, 0) / idx.length
        const input = {
          at: add(P, mul(nF, cG)),
          dir: u,
          // Offsets + left of u (at the far end, the guide's right), listed right to left as placeViaRow takes them.
          lanes: idx.map((i) => ({ name: ordered[i]!.conn.name, offset: (offsets[slotAt(i, start)]! - cG) * (start ? 1 : -1) })).sort((a, b) => a.offset - b.offset),
          pitch: p,
          via: { pad: rb.viaDiameter, hole: rb.viaHoleDiameter },
          clearance: { viaToVia: rules.viaToVia, holeToHole: rules.viaHoleToViaHole, viaToTrace: rules.viaToTrace },
          from,
          to: b.layer,
          width: w,
          traceGap: Math.min(rb.clearance, p - w),
          minSegment: lmin,
        }
        let row = placer(input)
        // Centre the row just past the farthest stub's join, then move every point there.
        const sV = jMax + row.length / 2
        if (row.rowPitch > p + 1e-9 && blocks[1 - k]!.idx.length)
          fail(
            "PITCH_TOO_SMALL",
            rb,
            `the ${layers[k]} half's via row needs its lanes ${+row.rowPitch.toFixed(4)} mm apart, wider than the ${p} mm pitch, and the ${layers[1 - k]} half runs beside it; raise the pitch to ${+row.rowPitch.toFixed(4)} mm or use smaller vias`,
            `${which} of the path`,
          )
        const t = mul(u, sV)
        row = { ...row, vias: row.vias.map((v) => ({ ...v, at: add(v.at, t) })), lanes: row.lanes.map((l) => ({ ...l, pts: l.pts.map((q) => add(q, t)) })) }
        // Reported along the path: the far end's row changes from the lane's layer back to the pad's.
        rows.push({ at: add(input.at, t), from: start ? from : b.layer, to: start ? b.layer : from, rows: row.rows, length: row.length, halfWidth: row.halfWidth, rowPitch: row.rowPitch })
        rowEnd = Math.max(rowEnd, sV + row.length / 2)
        for (const v of row.vias) viaEnd = Math.max(viaEnd, dot(sub(v.at, P), u) + rb.viaDiameter / 2)
        row.lanes.forEach((rl) => {
          const i = ordered.findIndex((l) => l.conn.name === rl.lane)
          rowOf.set(i, { pts: rl.pts, via: rl.pts[rl.via]!, from })
        })
      }
    }
    // Each block's centre at this end: its lanes' slots' mean (the halves' centres when nobody swaps).
    const cF = blocks.map((b) => (b.idx.length ? b.idx.reduce((s, i) => s + offsets[slotAt(i, start)]!, 0) / b.idx.length : 0))
    // Where each block's lanes gather at pitch (lane swaps only), and where its 45° shift starts (its centre
    // line): past the stubs, past any via row, and past the gathering.
    const gather = new Map<number, { t: number; o: number; b: number }>()
    const shiftAt = blocks.map((b, k) => {
      const hasRow = b.idx.some((i) => rowOf.has(i))
      // A half that stays on its layer shifts over the other half's vias: only once its copper clears them.
      let base = hasRow ? rowEnd + lmin : Math.max(jMax + lmin, viaEnd + rules.viaToTrace + w / 2 + 1e-3)
      // Gathering: each lane jogs at 45° from its slot to its place in the block, the smallest moves first;
      // a lane starts its jog where its copper clears the jogs already placed (same layer, so `need` apart).
      const moves = b.idx
        .map((i, j) => ({ i, o: offsets[slotAt(i, start)]!, b: cF[k]! + laneOffset(j, b.idx.length, p) }))
        .filter((m) => Math.abs(m.b - m.o) > 1e-9)
        .sort((x, y) => Math.abs(x.b - x.o) - Math.abs(y.b - y.o))
      if (moves.length) {
        const far = base + 1e4
        const pl = (o: number, bb: number, t: number): Pt[] => [{ x: base - 1e4, y: o }, { x: t, y: o }, { x: t + Math.abs(bb - o), y: bb }, { x: far, y: bb }]
        const placed: Pt[][] = b.idx.filter((i) => !moves.some((m) => m.i === i)).map((i) => pl(offsets[slotAt(i, start)]!, offsets[slotAt(i, start)]!, base))
        let end = base
        for (const m of moves) {
          let t = base
          const clear = (q: Pt[]) => placed.every((o) => q.slice(0, -1).every((a, x) => o.slice(0, -1).every((c, y) => segSegDist(a, q[x + 1]!, c, o[y + 1]!) >= need - 1e-7)))
          while (!clear(pl(m.o, m.b, t))) t += 0.02
          placed.push(pl(m.o, m.b, t))
          gather.set(m.i, { t, o: m.o, b: m.b })
          end = Math.max(end, t + Math.abs(m.b - m.o))
        }
        base = end + lmin
      }
      return base + TAN_22_5 * b.dM
    })
    return { P, u, nF, shiftAt, rowOf, cF, gather }
  })

  // Room: the shifts must end before the guide's first bend (and, on a single straight, before each other).
  const [S, E] = ends as [(typeof ends)[number], (typeof ends)[number]]
  const L0 = dist(centerline[0]!, centerline[1]!)
  const LN = dist(centerline[last - 1]!, centerline[last]!)
  const needAt = (e: (typeof ends)[number]) => Math.max(...blocks.map((b, k) => e.shiftAt[k]! + Math.abs(e.cF[k]!) + TAN_22_5 * b.dM + lmin))
  const tooShort = (at: string, needs: number, has: number): never =>
    fail(
      "SEGMENT_TOO_SHORT",
      rb,
      `splitting the bus across ${layers.join(" and ")} needs ${needs.toFixed(2)} mm of straight ${at} (the stubs, the via row and a 45° shift of each half onto the guide); it has ${has.toFixed(2)} mm`,
      `${at}`,
    )
  if (last === 1) {
    if (needAt(S) + needAt(E) > L0 + 1e-9) tooShort("along the path", needAt(S) + needAt(E), L0)
  } else {
    if (needAt(S) > L0 + 1e-9) tooShort("from the path's start to its first bend", needAt(S), L0)
    if (needAt(E) > LN + 1e-9) tooShort("from the path's last bend to its end", needAt(E), LN)
  }

  const lines = blocks.map((_, k) => {
    const head = (e: (typeof ends)[number]) => {
      const c = e.cF[k]!
      if (Math.abs(c) < 1e-9) return [e.P]
      return [add(e.P, mul(e.nF, c)), add(add(e.P, mul(e.u, e.shiftAt[k]!)), mul(e.nF, c)), add(e.P, mul(e.u, e.shiftAt[k]! + Math.abs(c)))]
    }
    return [...head(S), ...centerline.slice(1, -1), ...head(E).reverse()]
  })
  const cores: Pt[][] = []
  const lanes = new Map<string, LaneLayers>()
  const byLayer: Record<string, string[]> = { [layers[0]]: [], [layers[1]]: [] }
  ordered.forEach((lane, i) => {
    const name = lane.conn.name
    const pl = place.get(name)!
    const b = blocks[pl.block]!
    const core = offsetPolyline(lines[pl.block]!, laneOffset(pl.index, b.idx.length, p))
    cores.push(core)
    byLayer[b.layer]!.push(name)
    const x = built[builtIx.get(name)!]!
    const Js = joinAt[slotAt(i, true)]!.s
    const Je = joinAt[slotAt(i, false)]!.e
    const rs = S.rowOf.get(i)
    const re = E.rowOf.get(i)
    const from = (r: Pt[], J: Pt) => (r.length && dist(r[0]!, J) < 1e-9 ? r.slice(1) : r)
    const headPts = rs ? from(rs.pts, Js) : []
    const tailPts = re ? from(re.pts, Je).reverse() : []
    // A gathering jog (lane swaps): along its slot to the jog, then at 45° to its place in the block.
    const jog = (e: (typeof ends)[number]) => {
      const g = e.gather.get(i)
      return g ? [add(add(e.P, mul(e.u, g.t)), mul(e.nF, g.o)), add(add(e.P, mul(e.u, g.t + Math.abs(g.b - g.o))), mul(e.nF, g.b))] : []
    }
    x.core = [Js, ...headPts, ...jog(S), ...core.slice(1, -1), ...jog(E).reverse(), ...tailPts, Je]
    const vias: LaneLayers["vias"] = []
    if (rs) vias.push({ at: rs.via, from: rs.from, to: b.layer })
    if (re) vias.push({ at: re.via, from: b.layer, to: re.from })
    lanes.set(name, { layer: b.layer, layer0: rs ? rs.from : b.layer, vias })
  })
  return { cores, lanes, rows, byLayer }
}

/** removeSlivers, run by run between the points in `keep` (vias), which stay as vertices. */
function cleanKeeping(pts: Pt[], keep: Pt[]): Pt[] {
  if (!keep.length) return removeSlivers(pts)
  const out: Pt[] = []
  let start = 0
  const push = (run: Pt[]) => out.push(...(out.length ? run.slice(1) : run))
  for (const v of keep) {
    const i = pts.findIndex((q, k) => k > start && dist(q, v) < 1e-9)
    if (i < 0) continue
    push(removeSlivers(pts.slice(start, i + 1)))
    start = i
  }
  push(removeSlivers(pts.slice(start)))
  return out
}

const toTrace = (id: string, connection: string, pts: Pt[], width: number, layer: string): SrjTrace => ({
  type: "pcb_trace",
  pcb_trace_id: id,
  connection_name: connection,
  route: pts.map((q) => ({ route_type: "wire" as const, x: q.x, y: q.y, width, layer })),
})


/**
 * Stage 1's clearance check: every violation, in the order an all-pairs walk finds them (board edge; then
 * by obstacle, then by copper segment; earlier copper; then this bundle's segments pairwise). The first is
 * thrown with the rest in `also`, as SEGMENT_TOO_SHORT does. Candidates come from spatial indexes
 * (src/spatial.ts); each is then measured exactly as before.
 */
function checkClearance(ctx: RouteContext, rb: ResolvedBundle, copper: CopperSeg[], lanes: LanePlan[], freeEnds = false, focus?: Set<string>) {
  const found = clearanceViolations(ctx, rb, copper, lanes, freeEnds, focus)
  if (found.length) throw Object.assign(found[0]!, { also: found })
}

/** Every clearance violation of a bundle's copper (see checkClearance), first first; empty when it's clear. */
export function clearanceViolations(ctx: RouteContext, rb: ResolvedBundle, copper: CopperSeg[], lanes: LanePlan[], freeEnds = false, focus?: Set<string>): GuidedLanesError[] {
  const { srj } = ctx
  count("clearanceChecks")
  /**
   * With `focus`, only copper of those connections is checked (alone, and in pairs with any other): the caller
   * knows the rest was clear before and hasn't moved.
   */
  const checked = (c: CopperSeg) => !focus || focus.has(c.connection)
  const endPorts = new Set(lanes.flatMap((l) => l.endPads.map((x) => x.point.pcb_port_id ?? x.point.pointId)))
  const ownPadPorts = new Set(lanes.flatMap((l) => [...l.startPads, ...l.endPads].map((x) => x.point.pcb_port_id ?? x.point.pointId)))
  const holeClear = rb.rules.traceToHole
  const where = (c: CopperSeg) => `${c.role} of ${c.connection} near ${fmt(c.a)}–${fmt(c.b)}`
  const sameNet = netMatcher(srj)
  const out: GuidedLanesError[] = []
  const flag = (code: GuidedLanesErrorCode, detail: string, at: string, extra?: Pick<GuidedLanesError, "refusal">) =>
    out.push(Object.assign(new GuidedLanesError(code, rb.label, detail, at), extra))
  /** Violations found out of order, sorted by their place in the all-pairs walk before they're flagged. */
  const inOrder = (hits: { i: number; k: number; report: () => void }[]) => {
    hits.sort((x, y) => x.i - y.i || x.k - y.k)
    for (const h of hits) h.report()
  }
  // The board edge: copper keeps the board's edge clearance inside its outline, as the DRC measures it.
  const { outline, boardEdge } = rb.rules
  for (const c of copper) {
    if (!checked(c)) continue
    const d = edgeClearance(c.a, c.b, c.width, outline)
    if (d < boardEdge - 1e-6)
      flag("OBSTACLE_COLLISION", d < 0 ? `copper leaves the board near ${fmt(c.a)}` : `copper comes within ${d.toFixed(3)} mm of the board edge; needs ${boardEdge} mm`, where(c))
  }
  // Pads, holes and other fixed copper on this layer (the index leaves copper pours out: they're filled
  // after routing and keep their own clearance from everything).
  const obstacles = obstacleIndex(srj)
  const needMax = Math.max(holeClear, rb.rules.viaToPad, rb.clearance)
  const padHits: { i: number; k: number; report: () => void }[] = []
  // A stub into a pad just in front of its own (src/thread.ts's REACH, plus both pads): the far row of a two-row part.
  const padRow = (c: CopperSeg, o: SrjObstacle, port: string): Pick<GuidedLanesError, "refusal"> | undefined => {
    const lane = lanes.find((l) => l?.conn?.name === c.connection)
    const own = lane?.start && lane.end && [lane.start, lane.end].sort((a, b) => dist(a.pos, o.center) - dist(b.pos, o.center))[0]
    if (!own?.shape) return undefined
    const reach = Math.max(own.shape.width, own.shape.height) / 2 + Math.max(o.width, o.height) / 2 + 1.5
    if (dist(own.pos, o.center) > reach) return undefined
    const through = copperLayers(rb.rules.layerCount).every((l) => o.layers.includes(l))
    return { refusal: { kind: "pad-row", pad: port, behind: own.point.pcb_port_id ?? own.label, through } }
  }
  copper.forEach((c, k) => {
    if (!checked(c)) return
    for (const i of obstacles.querySegment(c.layer, c.a, c.b, needMax + c.width / 2 + 1e-6)) {
      const o = srj.obstacles[i]!
      const need = o.isNonPlatedHole ? holeClear : c.role === "via" ? rb.rules.viaToPad : rb.clearance
      if (o.connectedTo.some((n) => sameNet(n, c.connection))) continue
      const d = segShapeDist(c.a, c.b, obstacleShape(o)) - c.width / 2
      if (d < need - 1e-6) {
        const port = o.circuitJsonMetadata?.pcb_port_id
        if (freeEnds && port !== undefined && endPorts.has(port)) continue
        const bundlePad = port !== undefined && ownPadPorts.has(port)
        padHits.push({
          i,
          k,
          report: () =>
            flag(
              bundlePad && c.role !== "lane" ? "ENTRY_PITCH_TOO_SMALL" : "OBSTACLE_COLLISION",
              `${d <= -c.width / 2 ? "overlaps" : `passes ${Math.max(0, d).toFixed(3)} mm from`} ${port ? `pad ${port}` : `obstacle ${o.obstacleId ?? fmt(o.center)}`}; needs ${need} mm`,
              where(c),
              port !== undefined && c.role === "lane"
                ? { refusal: { kind: "near-pad", pad: port, lane: [c.a, c.b], padAt: o.center, short: need - d } }
                : port !== undefined && c.role === "stub"
                  ? padRow(c, o, port)
                  : undefined,
            ),
        })
      }
    }
  })
  inOrder(padHits)
  // Traces from earlier phases, and bundles routed earlier in this one (in that order).
  const routed = new LayerIndex(ctx.routed, (o) => [o.layer], (o) => segBox(o.a, o.b, o.width / 2))
  const traces = traceIndex(srj, rb.rules.existingViaDiameter)
  const fromTraces = (t: TraceSeg): CopperSeg => ({ a: t.a, b: t.b, width: t.width, layer: t.layer, connection: t.connection, bundle: "(earlier phase)", role: t.kind === "via" ? "via" : "lane" })
  const needOther = Math.max(rb.clearance, rb.rules.viaToVia)
  const spacingFor = new Map<number, number>()
  const spacingOf = (w: number) => {
    if (!rb.spacingToOther) return 0
    let v = spacingFor.get(w)
    if (v === undefined) spacingFor.set(w, (v = rb.spacingToOther(w)))
    return v
  }
  let spacingMax = 0
  for (const o of ctx.routed) spacingMax = Math.max(spacingMax, spacingOf(o.width))
  for (const o of traces.items) spacingMax = Math.max(spacingMax, spacingOf(o.width))
  const otherHits: { i: number; k: number; report: () => void }[] = []
  copper.forEach((c, k) => {
    if (!checked(c)) return
    // Items are boxed with their own half-width, so the margin covers this segment's side only.
    const reach = Math.max(needOther + c.width / 2, spacingMax) + 1e-6
    const cand = [
      ...routed.querySegment(c.layer, c.a, c.b, reach).map((i) => [i, ctx.routed[i]!] as const),
      ...traces.querySegment(c.layer, c.a, c.b, reach).map((i) => [ctx.routed.length + i, fromTraces(traces.items[i]!)] as const),
    ]
    for (const [i, o] of cand) {
      if (o.layer !== c.layer || sameNet(o.connection, c.connection)) continue
      const centre = segSegDist(c.a, c.b, o.a, o.b)
      const gap = centre - (c.width + o.width) / 2
      const need = c.role === "via" && o.role === "via" ? rb.rules.viaToVia : rb.clearance
      // pcbSpacingToOtherSignals is centre to centre, between traces.
      const spacing = rb.spacingToOther && c.role !== "via" && o.role !== "via" ? spacingOf(o.width) : 0
      // The all-pairs walk stopped at a pair's first failure; keep that.
      if (gap < need - 1e-6)
        otherHits.push({ i, k, report: () => flag("OBSTACLE_COLLISION", `passes ${Math.max(0, gap).toFixed(3)} mm from a ${o.role === "via" ? "via" : "trace"} of ${o.connection} (${o.bundle}); needs ${need} mm`, where(c)) })
      else if (centre < spacing - 1e-6)
        otherHits.push({ i, k, report: () => flag("OBSTACLE_COLLISION", `runs ${centre.toFixed(3)} mm centre to centre from a trace of ${o.connection} (${o.bundle}); pcbSpacingToOtherSignals needs ${+spacing.toFixed(4)} mm`, where(c)) })
    }
  })
  inOrder(otherHits)
  // Lanes of this bundle against each other, and each lane against itself (a path that folds back).
  const inner = Math.min(rb.clearance, rb.pitch - rb.width) - 1e-6
  const own = new LayerIndex(copper, (c) => [c.layer], (c) => segBox(c.a, c.b, c.width / 2))
  const ownHits: { i: number; k: number; report: () => void }[] = []
  const ownReach = Math.max(rb.clearance, inner, rb.rules.viaToVia, rb.rules.viaToTrace, rb.rules.viaHoleToViaHole) + 1e-6
  /** One pair of this bundle's segments (i < k) the walk below visits. */
  const pair = (i: number, k: number) => {
    const c = copper[i]!
    const o = copper[k]!
    if (c.layer !== o.layer || !(checked(c) || checked(o))) return
    if (c.connection === o.connection) {
      if (c.role === "extra" || o.role === "extra" || c.role === "via" || o.role === "via" || c.s0 === undefined || o.s0 === undefined) return
      // Only segments far apart along the lane can fold onto each other; near ones are a jog.
      const [first, second] = c.s0 < o.s0 ? [c, o] : [o, c]
      if (second.s0! - (first.s0! + dist(first.a, first.b)) < 4 * (c.width + rb.clearance)) return
      const gap = segSegDist(c.a, c.b, o.a, o.b) - c.width
      if (gap < rb.clearance - 1e-6)
        ownHits.push({ i, k, report: () => flag("OBSTACLE_COLLISION", `lane ${c.connection} comes within ${Math.max(0, gap).toFixed(3)} mm of itself; the path folds back too tightly`, where(c)) })
      return
    }
    const gap = segSegDist(c.a, c.b, o.a, o.b) - (c.width + o.width) / 2
    // A via of this bundle (a fanout exit's layer change) keeps the via rules from the other lanes.
    const need = c.role === "via" && o.role === "via" ? rb.rules.viaToVia - 1e-6 : c.role === "via" || o.role === "via" ? Math.min(inner, rb.rules.viaToTrace - 1e-6) : inner
    if (gap < need)
      ownHits.push({ i, k, report: () => flag(c.role === "lane" && o.role === "lane" ? "OBSTACLE_COLLISION" : "ENTRY_PITCH_TOO_SMALL", `lanes ${c.connection} and ${o.connection} come within ${Math.max(0, gap).toFixed(3)} mm`, where(c)) })
    else if (c.viaRow || o.viaRow) {
      // A via row's vias keep the board's via rules from the row's other vias and lanes.
      const both = c.role === "via" && o.role === "via"
      const need = both ? rb.rules.viaToVia : rb.rules.viaToTrace
      const holes = both ? dist(c.a, o.a) - rb.viaHoleDiameter : Infinity
      if (gap < need - 1e-6)
        ownHits.push({ i, k, report: () => flag("OBSTACLE_COLLISION", `the via row puts ${c.connection} and ${o.connection} ${Math.max(0, gap).toFixed(3)} mm apart; needs ${need} mm`, where(c)) })
      else if (holes < rb.rules.viaHoleToViaHole - 1e-6)
        ownHits.push({ i, k, report: () => flag("OBSTACLE_COLLISION", `the via row puts the holes of ${c.connection} and ${o.connection} ${holes.toFixed(3)} mm apart; needs ${rb.rules.viaHoleToViaHole} mm`, where(c)) })
    }
  }
  // Wide enough for the fold-back test too, which measures from this segment's edge to the other's centre line.
  if (!focus)
    copper.forEach((c, i) => {
      for (const k of own.querySegment(c.layer, c.a, c.b, ownReach + c.width)) if (k > i) pair(i, k)
    })
  else {
    // Only pairs with a segment in focus: query from those (wide enough for either side's reach), then keep
    // exactly the pairs the full walk visits (the higher one's box meets the lower one's query box).
    const maxW = Math.max(0, ...copper.map((c) => c.width))
    const meets = (x: Box, y: Box) => !(x.maxX < y.minX || x.minX > y.maxX || x.maxY < y.minY || x.minY > y.maxY)
    const visit: [number, number][] = []
    copper.forEach((f, j) => {
      if (!checked(f)) return
      for (const k of own.querySegment(f.layer, f.a, f.b, ownReach + maxW + f.width + 1e-6)) {
        // Both in focus: taken from the lower one.
        if (k === j || (k < j && checked(copper[k]!))) continue
        const [i, h] = j < k ? [j, k] : [k, j]
        const lo = copper[i]!
        const hi = copper[h]!
        if (meets(segBox(lo.a, lo.b, ownReach + lo.width), segBox(hi.a, hi.b, hi.width / 2))) visit.push([i, h])
      }
    })
    visit.sort((x, y) => x[0] - y[0] || x[1] - y[1])
    for (const [i, h] of visit) pair(i, h)
  }
  inOrder(ownHits)
  return out
}

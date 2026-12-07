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
import { parseLength, parseSpacing } from "./units"
import { LayerIndex, obstacleIndex, obstacleShapeOf, segBox, traceIndex, type TraceSeg } from "./spatial"
import { boardRules, DRC_DEFAULTS, edgeClearance, outlineBox, type BoardRules } from "./rules"
import { countBends, detourCell, freePathLength, groupedShare } from "./metrics"
import { along, laneLayers, locateTap, nodeOrders, splitChains, treeParents } from "./order"
import { defaultViaRow, type ViaRowFn } from "./split"
import { diagnoseNoRoute } from "./diagnose"
import { crossingExits, exitViaPlace, fanoutLayerChanges, type ExitViaPlace } from "./fanout"
import { TREE_SEEDS, planTree, TreePlanError, type TreeLayers, type TreePlan, type TreeStart } from "./tree"
import { viaBarrelLength, type Stackup } from "./stackup"
import { defaultDelayPerMm, laneDelay, parseTime, type DelayPerMmFn } from "./delay"
import { analyzeImpedance, meetsTarget, parseImpedance, solveImpedance, type ImpedanceResult } from "./impedance"
import { tuneStubs, type TuneEnd, type TuneLane, type TuneResult } from "./tune"
import { planZones, spliceZone, zoneStraights, zoneToWorld, type ZonePlan, type ZoneStraight } from "./meander"
import { checkZoneFit, type FitSpot } from "./fit"
import { bendSkews, estimateLine } from "./skew"
import { guardConnections, guardNetId, guardNetOf, guardOptions, isGuard, stitchTrace, stitchVias, type GuardOptions } from "./guard"
import { copperLayers, layerChanges, placeViaRow, type LayerChange, type ViaRow } from "./viarow"
import { cutAcross, groupSections, placePairCross, placeSwapBlock } from "./swap"
import type {
  BundleConfig,
  GuidedPt,
  Length,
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
} from "./types"

/* ------------------------------------------------------------------ */
/* Constants from the spec's routing-practice table                    */
/* ------------------------------------------------------------------ */

export const DEFAULT_MAX_UNCOUPLED = 5
/** Wider `maxUncoupled` values (mm) the guides planner retries with, in order, when the bus left it unset and the default gave TREE_NO_ROUTE. */
export const MAX_UNCOUPLED_LADDER = [14, 20, 30]
/** Clearance when the routing data has none: the DRC's own default (see rules.ts). */
export const DEFAULT_CLEARANCE = DRC_DEFAULTS.traceToPad
export const BUMP_MAX_DISTANCE_FROM_BEND = 15
/** Length tscircuit's DRC adds for each via on a trace (@tscircuit/checks getPcbTraceLength), in mm. */
import { DRC_VIA_LENGTH } from "./measure"
export { DRC_VIA_LENGTH }
/** Each bump adds 2h(√2 − 1) ≈ 0.83·h of length. */
export const BUMP_GAIN = 2 * (Math.SQRT2 - 1)
/** Aim this fraction inside the skew limit, never at it. */
const SKEW_AIM = 0.5

export const minSegmentLength = (width: number) => Math.max(1.5 * width, 0.2)
export const laneOffset = (i: number, n: number, pitch: number) => (i - (n - 1) / 2) * pitch
/** `corners: "arc"`: the default most a lane's chords may stray from its true arc, in mm. */
export const DEFAULT_MAX_CHORD_ERROR = 0.01
export const defaultCornerLength = (dMax: number, width: number) =>
  2 * TAN_22_5 * dMax + minSegmentLength(width)

/* ------------------------------------------------------------------ */
/* Types                                                               */
/* ------------------------------------------------------------------ */

export interface Pad {
  point: SrjPoint
  pos: Pt
  shape?: RectShape
  layers: string[]
  label: string
}

export interface CopperSeg {
  a: Pt
  b: Pt
  width: number
  layer: string
  connection: string
  bundle: string
  role: "stub" | "lane" | "extra" | "via"
  /** Distance along the lane where this segment starts. */
  s0?: number
  /** A via of a via row (src/viarow.ts): kept viaToVia from the row's other vias, viaToTrace from its other lanes. */
  viaRow?: boolean
}

export interface RoutedBundle {
  /** With `tree: "auto"`: the tree the planner found. */
  tree?: TreePlan
  traces: SrjTrace[]
  copper: CopperSeg[]
  report: BundleReport
  /** Centerline after cleanup and corner cuts, for debug drawing. */
  centerline: Pt[]
}

export interface ResolvedBundle {
  label: string
  kind: "bus" | "pair"
  connections: SrjConnection[]
  width: number
  pitch: number
  /** Edge-to-edge clearance to other nets' traces and pads: the board's trace-to-pad clearance. */
  clearance: number
  /** Least centre-to-centre spacing to a trace of `otherWidth` outside the bundle (`pcbSpacingToOtherSignals`), if declared. */
  spacingToOther?: (otherWidth: number) => number
  /** The phase's design rules. */
  rules: BoardRules
  /** Via pad and hole for vias this bundle places. */
  viaDiameter: number
  viaHoleDiameter: number
  targetImpedance?: number | string
  /**
   * With an impedance target and a stackup: the geometry on each layer the bundle plans to use. `width` (above)
   * is the widest of them, so pitch and clearance are planned at the wider width; each wire is narrowed to its
   * layer's width once routed (applyLaneWidths).
   */
  impedance?: BundleImpedance
  /** Pad-to-pad planar length bounds per lane (tscircuit's DRC checks them). */
  minLength?: number
  maxLength?: number
  layer: string
  /** Split bundles: the two layers, `layer` being the first. */
  layers?: [string, string]
  maxUncoupled: number
  skewLimit?: number
  gap?: number
  /** For pairs: [positive, negative]. */
  polarity?: [string, string]
  /** Guard lanes: their net's id, the options, and their connection names (also in `connections`). */
  guards?: { netId: string; opts: GuardOptions; names: string[] }
  /** A single guided net (`trace`): one line, routed as a bus of one. */
  single?: boolean
  warnings: string[]
}

/** A bundle's impedance target and the geometry the stackup gives for it on each layer. */
export interface BundleImpedance {
  /** Ω: single-ended for a bus, differential for a pair. */
  target: number
  /** Ω either side (from "50±5ohm"; default 10 % of the target). */
  tolerance: number
  kind: "single" | "differential"
  /** "solved": widths from the stackup; "tscircuit": the width tscircuit sets meets the target on every layer, so it is kept. */
  source: "solved" | "tscircuit"
  /** Per layer the bundle plans to use. */
  byLayer: Record<string, ImpedanceResult>
  stackup: Stackup
}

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
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

const fmt = (p: Pt) => `(${p.x.toFixed(3)}, ${p.y.toFixed(3)})`
const fail = (code: GuidedLanesErrorCode, b: { label: string }, detail: string, at?: string, extra?: Pick<GuidedLanesError, "refusal" | "stage1">): never => {
  throw Object.assign(new GuidedLanesError(code, b.label, detail, at), extra)
}

export const obstacleShape = obstacleShapeOf

const padHalfExtent = (pad: Pad, e: Pt) => {
  if (!pad.shape) return 0
  if (pad.shape.circle) return Math.min(pad.shape.width, pad.shape.height) / 2
  const l = rotate(e, -(pad.shape.rotation ?? 0))
  return (Math.abs(l.x) * pad.shape.width) / 2 + (Math.abs(l.y) * pad.shape.height) / 2
}

const centroid = (pts: Pt[]): Pt => ({
  x: pts.reduce((s, p) => s + p.x, 0) / pts.length,
  y: pts.reduce((s, p) => s + p.y, 0) / pts.length,
})

/* ------------------------------------------------------------------ */
/* Step 1: read the problem                                            */
/* ------------------------------------------------------------------ */

export const bundleLabel = (cfg: BundleConfig, index: number) =>
  cfg.bus ?? cfg.trace ?? (cfg.pair !== undefined ? `pair ${cfg.pair}` : `bundle ${index}`)

/** Reject config that would otherwise surface as a TypeError, a NaN-driven hang or a bare Error. */
function validateConfig(cfg: BundleConfig, b: { label: string }) {
  const bad = (detail: string): never => fail("UNKNOWN_BUNDLE", b, detail)
  const length = (v: unknown, what: string, min: "positive" | "nonneg") => {
    if (v === undefined) return
    if (typeof v !== "number" && typeof v !== "string") bad(`${what} must be a number or a length string, got ${typeof v}`)
    let n: number
    try {
      n = parseLength(v as number | string, what)
    } catch (e) {
      return bad((e as Error).message.replace(/^guided-lanes: /, ""))
    }
    if (!Number.isFinite(n) || (min === "positive" ? n <= 0 : n < 0)) bad(`${what} must be ${min === "positive" ? "greater than 0" : "0 or more"}, got ${String(v)}`)
  }
  const points = (pts: unknown, what: string, minCount: number) => {
    if (!Array.isArray(pts)) return bad(`${what} must be a list of points`)
    if (pts.length < minCount) fail("UNSUPPORTED_ANGLE", b, `${what} needs at least ${minCount} points, got ${pts.length}`)
    pts.forEach((q, i) => {
      if (!q || !Number.isFinite(q.x) || !Number.isFinite(q.y)) bad(`${what} point ${i} isn't a finite {x, y}`)
      if (q.layer !== undefined && typeof q.layer !== "string") bad(`${what} point ${i}'s layer must be a layer name, got ${typeof q.layer}`)
    })
  }
  length(cfg.maxUncoupled, "maxUncoupled", "nonneg")
  length(cfg.maxUncoupledLength, "maxUncoupledLength", "nonneg")
  length(cfg.viaDiameter, "viaDiameter", "positive")
  length(cfg.viaHoleDiameter, "viaHoleDiameter", "positive")
  length(cfg.pcbTraceWidth, "pcbTraceWidth", "positive")
  length(cfg.pcbTraceGap, "pcbTraceGap", "nonneg")
  length(cfg.clearance, "clearance", "nonneg")
  length(cfg.maxLengthSkew, "maxLengthSkew", "nonneg")
  length(cfg.cornerLength, "cornerLength", "positive")
  length(cfg.cornerRadius, "cornerRadius", "positive")
  length(cfg.maxChordError, "maxChordError", "positive")
  if (cfg.geometry !== undefined && cfg.geometry !== "45" && cfg.geometry !== "any-angle") bad(`geometry must be "45" or "any-angle", got ${JSON.stringify(cfg.geometry)}`)
  if (cfg.corners !== undefined && cfg.corners !== "chamfer" && cfg.corners !== "arc") bad(`corners must be "chamfer" or "arc", got ${JSON.stringify(cfg.corners)}`)
  // Spacing is a length or a multiple of the trace width ("3w"); check it against a unit width.
  if (cfg.pcbTraceSpacing !== undefined) {
    const sp = cfg.pcbTraceSpacing
    if (typeof sp !== "number" && typeof sp !== "string") bad(`pcbTraceSpacing must be a number or a length string, got ${typeof sp}`)
    let n: number
    try {
      n = parseSpacing(sp, 1, "pcbTraceSpacing")
    } catch (e) {
      bad((e as Error).message.replace(/^guided-lanes: /, ""))
    }
    if (!Number.isFinite(n!) || n! <= 0) bad(`pcbTraceSpacing must be greater than 0, got ${String(sp)}`)
  }
  if (cfg.tapPoints !== undefined) {
    if (typeof cfg.tapPoints !== "object" || cfg.tapPoints === null || Array.isArray(cfg.tapPoints)) bad("tapPoints must map connection names to {x, y} points")
    for (const [name, q] of Object.entries(cfg.tapPoints)) if (!q || !Number.isFinite(q.x) || !Number.isFinite(q.y)) bad(`tapPoints.${name} isn't a finite {x, y}`)
  }
  if (cfg.path !== undefined) points(cfg.path, "path", 2)
  if (cfg.branches !== undefined) {
    if (!Array.isArray(cfg.branches)) bad("branches must be a list of paths")
    cfg.branches!.forEach((br, i) => points(br, `branch ${i}`, 2))
  }
  const sw = cfg.swaps
  if (sw !== undefined && sw !== "auto" && sw !== "off") {
    if (typeof sw !== "object" || sw === null) bad('swaps must be "auto", "off" or an options object')
    if (sw.place !== undefined && sw.place !== "early" && sw.place !== "late") bad(`swaps.place must be "early" or "late", got ${JSON.stringify(sw.place)}`)
    if (sw.layer !== undefined && typeof sw.layer !== "string") bad(`swaps.layer must be a layer name, got ${JSON.stringify(sw.layer)}`)
  }
  const t = cfg.tree
  if (t === undefined || t === "auto") return
  if (typeof t !== "object" || t === null) return bad('tree must be "auto" or an options object')
  if (t.planner !== undefined && t.planner !== "search" && t.planner !== "guides") bad(`tree.planner must be "search" or "guides", got ${JSON.stringify(t.planner)}`)
  if (t.mergeNets !== undefined && typeof t.mergeNets !== "boolean") bad(`tree.mergeNets must be true or false, got ${JSON.stringify(t.mergeNets)}`)
  if (t.mergeNets && (t.planner === "search" || cfg.vias === "auto")) bad('tree.mergeNets joins a net\'s other pads with the guides planner only (not planner: "search" or vias: "auto")')
  if (t.pins !== undefined && t.pins !== "fixed" && t.pins !== "free") bad(`tree.pins must be "fixed" or "free", got ${JSON.stringify(t.pins)}`)
  length(t.gridStep, "tree.gridStep", "positive")
  length(t.bendCost, "tree.bendCost", "nonneg")
  length(t.viaCost, "tree.viaCost", "nonneg")
  const num = (v: unknown, what: string, ok: (n: number) => boolean, need: string) => {
    if (v !== undefined && !(typeof v === "number" && Number.isFinite(v) && ok(v))) bad(`${what} must be ${need}, got ${String(v)}`)
  }
  num(t.rounds, "tree.rounds", (n) => n >= 0 && Number.isInteger(n), "a whole number, 0 or more")
  num(t.branchRounds, "tree.branchRounds", (n) => n >= 0 && Number.isInteger(n), "a whole number, 0 or more")
  if (t.runs !== undefined && t.runs !== "square" && t.runs !== "45") bad(`tree.runs must be "square" or "45", got ${JSON.stringify(t.runs)}`)
  num(t.merge, "tree.merge", (n) => n >= 0 && n <= 1, "between 0 and 1")
  num(t.guideWeight, "tree.guideWeight", (n) => n > 0, "greater than 0")
}

/** A split bundle's two layers, checked against the board and the bus. */
function splitLayersOf(srj: SimpleRouteJsonInput, cfg: BundleConfig, b: { label: string }, allowed?: string[]): [string, string] {
  const ls = cfg.layers!
  const board = copperLayers(srj.layerCount)
  if (!Array.isArray(ls) || ls.length !== 2 || ls[0] === ls[1])
    fail("CONFIG_CONFLICT", b, "layers takes two different layers, e.g. [\"top\", \"bottom\"]")
  if (srj.layerCount < 2) fail("LAYER_MISMATCH", b, "the board has one copper layer; a bundle can't be split across two")
  for (const l of ls) {
    if (!board.includes(l)) fail("LAYER_MISMATCH", b, `layer ${l} isn't on this ${srj.layerCount}-layer board (${board.join(", ")})`)
    if (allowed?.length && !allowed.includes(l)) fail("CONFIG_CONFLICT", b, `layer ${l} in layers isn't one of the <bus> pcbAllowedLayers (${allowed.join(", ")})`)
  }
  if (cfg.layer !== undefined && cfg.layer !== ls[0]) fail("CONFIG_CONFLICT", b, `layer ${cfg.layer} differs from layers[0] (${ls[0]}); with layers, leave layer unset`)
  if (cfg.split !== undefined && cfg.split !== "halves") fail("CONFIG_CONFLICT", b, `split "${cfg.split as string}" isn't one the router knows; use "halves"`)
  if (cfg.path?.some((q) => q.layer !== undefined)) fail("CONFIG_CONFLICT", b, "a split bundle (layers) changes layer only near its ends; leave layer off the path's vertices")
  if (cfg.entry === "taps" || cfg.tree || cfg.branches?.length) fail("CONFIG_CONFLICT", b, 'layers splits a bus with direct or fanout entry along one guide; taps and trees run on one layer')
  return [ls[0]!, ls[1]!]
}

export function resolveBundle(srj: SimpleRouteJsonInput, cfg: BundleConfig, index: number): ResolvedBundle {
  const label = bundleLabel(cfg, index)
  const b = { label }
  if (cfg.bus !== undefined && cfg.pair !== undefined) fail("UNKNOWN_BUNDLE", b, "a bundle names both a bus and a pair")
  const guardOpts = guardOptions(cfg, label)
  validateConfig(cfg, b)
  const buses = srj.buses ?? []
  const pairs = srj.differentialPairs ?? []
  const connByName = new Map(srj.connections.map((c) => [c.name, c]))
  const rules = boardRules(srj)
  const declared = cfg.declared
  const mm = (v: number) => `${+v.toFixed(4)} mm`
  /**
   * Zero drift: where tscircuit has a value, the router uses it, and a config value that differs is an
   * error rather than silently ignored. Returns tscircuit's value, else the config's.
   */
  const fromTscircuit = (field: string, theirs: number | undefined, source: string, ours: number | undefined): number | undefined => {
    if (theirs !== undefined && ours !== undefined && Math.abs(theirs - ours) > 1e-9)
      fail("CONFIG_CONFLICT", b, `${field} is ${mm(ours)} in the bundle config but ${mm(theirs)} in tscircuit (${source}); the router only uses tscircuit's value`)
    return theirs ?? ours
  }
  const cfgLength = (v: Length | undefined, what: string) => (v !== undefined ? parseLength(v, what) : undefined)
  const clearance =
    fromTscircuit("clearance", srj.minTraceToPadEdgeClearance, "the board's minTraceToPadEdgeClearance", cfgLength(cfg.clearance, "clearance")) ??
    DEFAULT_CLEARANCE
  // Vias are the board's smallest unless the config asks for larger; smaller would fail the board's rules.
  const via = (v: Length | undefined, what: string, min: number, rule: string) => {
    const n = cfgLength(v, what)
    if (n !== undefined && n < min - 1e-9) fail("CONFIG_CONFLICT", b, `${what} ${mm(n)} is under the board's ${rule} of ${mm(min)}`)
    return n ?? min
  }
  const viaDiameter = via(cfg.viaDiameter, "viaDiameter", rules.viaPadDiameter, "minViaPadDiameter")
  const viaHoleDiameter = via(cfg.viaHoleDiameter, "viaHoleDiameter", rules.viaHoleDiameter, "minViaHoleDiameter")
  if (viaHoleDiameter >= viaDiameter) fail("CONFIG_CONFLICT", b, `the via hole (${mm(viaHoleDiameter)}) must be smaller than its pad (${mm(viaDiameter)})`)
  let widthForSpacing = 0
  const spacingToOther =
    declared?.pcbSpacingToOtherSignals === undefined
      ? undefined
      : (other: number) => parseSpacing(declared.pcbSpacingToOtherSignals!, Math.max(other, widthForSpacing), "pcbSpacingToOtherSignals")
  const warnings: string[] = []
  const common = { clearance, spacingToOther, rules, viaDiameter, viaHoleDiameter }
  // Layers named on guide vertices (Phase 3): each must be a copper layer of the board (and of the <bus>'s
  // allowed layers); the first vertex's is the bundle's layer.
  const firstLayer = cfg.path?.[0]?.layer
  if (firstLayer !== undefined && cfg.layer !== undefined && firstLayer !== cfg.layer)
    fail("CONFIG_CONFLICT", b, `the path starts on ${firstLayer} but the bundle's layer is ${cfg.layer}`)
  const checkVertexLayers = (allowed?: string[]) => {
    const names = copperLayers(srj.layerCount)
    for (const q of [...(cfg.path ?? []), ...(cfg.branches ?? []).flat()]) {
      if (q?.layer === undefined) continue
      if (!names.includes(q.layer))
        fail(
          "UNKNOWN_LAYER",
          b,
          srj.layerCount <= 1
            ? `the guide names layer ${q.layer} at ${fmt(q)}, but the board has one copper layer, so the bundle can't change layer`
            : `the guide names layer ${q.layer} at ${fmt(q)}; the board's copper layers are ${names.join(", ")}`,
          fmt(q),
        )
      if (allowed?.length && !allowed.includes(q.layer))
        fail("CONFIG_CONFLICT", b, `the guide changes to ${q.layer} at ${fmt(q)}, which isn't one of the <bus> pcbAllowedLayers (${allowed.join(", ")})`)
    }
  }

  const pickConns = (names: string[]) =>
    names.map((n) => connByName.get(n) ?? fail("UNKNOWN_BUNDLE", b, `connection ${n} isn't in this phase`))

  const checkMembers = (names: string[], min: number) => {
    if (names.length < min) fail("UNKNOWN_BUNDLE", b, `the bundle has ${names.length} connection(s); it needs ${min} or more`)
    const dup = names.find((n, i) => names.indexOf(n) !== i)
    if (dup !== undefined) fail("UNKNOWN_BUNDLE", b, `connection ${dup} is listed twice`)
  }
  /**
   * The width the traces were given (`<trace thickness>`), when it isn't just the board's default: tscircuit
   * gives every connection the board's nominal width, which an impedance target overrides as a more specific value.
   */
  const setWidth = (conns: SrjConnection[]) => {
    const w = connWidth(conns)
    const board = srj.nominalTraceWidth ?? srj.minTraceWidth
    return w !== undefined && Math.abs(w - board) > 1e-9 ? w : undefined
  }
  /** The connections' own width, as tscircuit routes them (the widest, when they differ). */
  const connWidth = (conns: SrjConnection[]) => {
    const ws = conns.map((c) => c.nominalTraceWidth ?? c.width).filter((w): w is number => w !== undefined)
    return ws.length ? Math.max(...ws) : undefined
  }

  if (cfg.trace !== undefined) {
    // A single guided net (Phase 4 S): one connection, routed as a bus of one line.
    if (cfg.bus !== undefined || cfg.pair !== undefined) fail("UNKNOWN_BUNDLE", b, "a bundle names a trace and a bus or pair; a single net is its own bundle")
    if (typeof cfg.trace !== "string" || !cfg.trace) fail("UNKNOWN_BUNDLE", b, "trace must be a connection or trace name")
    if (cfg.layers) fail("UNKNOWN_BUNDLE", b, "layers (a bundle split across two layers) is for buses; a single net runs on one layer at a time")
    const want = cfg.traceConnection ?? cfg.trace
    const conn = srj.connections.find((c) => c.name === want) ?? srj.connections.find((c) => c.source_trace_id === want)
    if (!conn)
      return fail(
        "UNKNOWN_BUNDLE",
        b,
        `trace "${cfg.trace}" isn't a connection in this phase${srj.connections.length <= 12 ? `; connections here: ${srj.connections.map((c) => c.name).join(", ") || "none"}` : ""} (pass the circuit in the config to name it by its <trace name>)`,
      )
    const width =
      fromTscircuit("pcbTraceWidth", connWidth([conn]) ?? srj.nominalTraceWidth, "the trace's width", cfgLength(cfg.pcbTraceWidth, "pcbTraceWidth")) ?? srj.minTraceWidth
    widthForSpacing = width
    const inBus = buses.find((x) => x.connectionNames.includes(conn.name))
    if (inBus) warnings.push(`${conn.name} is also in <bus> ${inBus.busId}; routed alone, so the bus's rules (skew, length) don't apply to it here`)
    return {
      label,
      kind: "bus",
      single: true,
      connections: [conn],
      width,
      pitch: parseSpacing("3w", width),
      ...common,
      layer: (checkVertexLayers(), cfg.layer ?? firstLayer ?? "top"),
      maxUncoupled: parseLength(cfg.maxUncoupled ?? DEFAULT_MAX_UNCOUPLED, "maxUncoupled"),
      skewLimit: undefined,
      warnings,
    }
  }

  const isPair = cfg.pair !== undefined || (cfg.bus === undefined && buses.length === 0)
  if (isPair && cfg.layers) fail("UNKNOWN_BUNDLE", b, "layers (a bundle split across two layers) is for buses; a pair runs on one layer")
  if (!isPair) {
    let bus = cfg.bus === undefined ? undefined : buses.find((x) => x.busId === cfg.bus || x.name === cfg.bus)
    if (cfg.bus === undefined) {
      if (buses.length !== 1)
        fail("UNKNOWN_BUNDLE", b, `no bus named and the phase holds ${buses.length} buses (${buses.map((x) => x.busId).join(", ")})`)
      bus = buses[0]
    }
    if (!bus)
      return fail(
        "UNKNOWN_BUNDLE",
        b,
        `bus "${cfg.bus}" isn't in this phase; buses here: ${buses.map((x) => x.busId).join(", ") || "none"}`,
      )
    const connections = pickConns(bus.connectionNames)
    checkMembers(bus.connectionNames, 1)
    const allowed = bus.allowedLayers
    if (cfg.layer !== undefined && allowed?.length && !allowed.includes(cfg.layer))
      fail("CONFIG_CONFLICT", b, `layer ${cfg.layer} in the bundle config isn't one of the <bus> pcbAllowedLayers (${allowed.join(", ")})`)
    checkVertexLayers(allowed)
    const split = cfg.layers ? splitLayersOf(srj, cfg, b, allowed) : undefined
    const preferred = bus.preferredLayer ?? bus.preferredLayers?.[0]
    const layer = split?.[0] ?? cfg.layer ?? firstLayer ?? preferred ?? allowed?.[0] ?? "top"
    if (preferred !== undefined && layer !== preferred) warnings.push(`routed on ${layer}, not the <bus> preferredLayer ${preferred}`)
    const givenWidth = fromTscircuit(
      "pcbTraceWidth",
      bus.traceWidth ?? connWidth(connections),
      bus.traceWidth !== undefined ? "the <bus> pcbTraceWidth" : "the traces' width",
      cfgLength(cfg.pcbTraceWidth, "pcbTraceWidth"),
    )
    const impedance = bundleImpedance(srj, cfg, b, {
      kind: "single",
      target: declared?.targetImpedance,
      layers: plannedLayers(srj, cfg, layer, split),
      givenWidth: bus.traceWidth ?? setWidth(connections) ?? cfgLength(cfg.pcbTraceWidth, "pcbTraceWidth"),
      givenSource: bus.traceWidth !== undefined ? "the <bus> pcbTraceWidth" : cfg.pcbTraceWidth !== undefined ? "the bundle config's pcbTraceWidth" : "the traces' width",
      rules,
    })
    const width = impedance ? Math.max(...Object.values(impedance.byLayer).map((r) => r.width)) : givenWidth ?? srj.minTraceWidth
    widthForSpacing = width
    const declaredPitch = declared?.pcbTraceSpacing !== undefined ? parseSpacing(declared.pcbTraceSpacing, width, "pcbTraceSpacing") : undefined
    const pitch =
      fromTscircuit(
        "pcbTraceSpacing",
        declaredPitch,
        "the <GuidedBus> pcbTraceSpacing",
        cfg.pcbTraceSpacing !== undefined ? parseSpacing(cfg.pcbTraceSpacing, width, "pcbTraceSpacing") : undefined,
      ) ?? parseSpacing("3w", width)
    const skewLimit = fromTscircuit("maxLengthSkew", bus.maxLengthSkew, "the <bus> maxLengthSkew", cfgLength(cfg.maxLengthSkew, "maxLengthSkew"))
    // Guard lanes (src/guard.ts): lanes of the guard net, pad to pad, routed with the bus.
    let guards: ResolvedBundle["guards"]
    if (guardOpts) {
      const g = guardConnections(srj, cfg, guardOpts, guardNetId(srj, cfg, guardOpts.net, label), connections, layer, pitch, cfg.bus ?? bus.busId, netMatcher(srj))
      connections.push(...g.connections)
      guards = { netId: g.netId, opts: guardOpts, names: g.connections.map((c) => c.name) }
    }
    return {
      label: cfg.bus ?? bus.busId,
      kind: "bus",
      connections,
      ...(guards ? { guards } : {}),
      width,
      pitch,
      ...common,
      targetImpedance: declared?.targetImpedance,
      ...(impedance ? { impedance } : {}),
      minLength: bus.minLength,
      maxLength: bus.maxLength,
      layer,
      ...(split ? { layers: split } : {}),
      maxUncoupled: parseLength(cfg.maxUncoupled ?? DEFAULT_MAX_UNCOUPLED, "maxUncoupled"),
      skewLimit,
      warnings,
    }
  }

  // Pair. The routing data has no pair names (checked in M0), so match by name only when one is sent,
  // or when the circuit (config.circuit) says which pair carries it.
  let pair: (typeof pairs)[number] | undefined
  if (cfg.pairIndex !== undefined) pair = pairs[cfg.pairIndex]
  else if (typeof cfg.pair === "number") pair = pairs[cfg.pair]
  else if (typeof cfg.pair === "string") {
    pair = pairs.find((p) => p.name === cfg.pair)
    if (!pair && pairs.length === 1 && pairs[0]!.name === undefined) {
      pair = pairs[0]
      warnings.push(`pair "${cfg.pair}" matched as the phase's only pair: the routing data carries no pair names`)
    }
  } else if (pairs.length === 1) pair = pairs[0]
  if (!pair)
    return fail(
      "UNKNOWN_BUNDLE",
      b,
      typeof cfg.pair === "string" && pairs.length > 1
        ? `the routing data carries no pair names and the phase holds ${pairs.length} pairs; name the pair by its index (0–${pairs.length - 1}), or pass the circuit in the config`
        : `pair ${cfg.pair ?? "(default)"} isn't in this phase; it holds ${pairs.length} pairs`,
    )
  const connections = pickConns(pair.connectionNames)
  checkMembers(pair.connectionNames, 2)
  checkVertexLayers()
  const pairLayer = cfg.layer ?? firstLayer ?? "top"
  const theirWidth = setWidth(connections)
  const givenWidth = fromTscircuit("pcbTraceWidth", connWidth(connections) ?? srj.nominalTraceWidth, "the traces' width", cfgLength(cfg.pcbTraceWidth, "pcbTraceWidth"))
  const givenGap = fromTscircuit("pcbTraceGap", pair.traceGap, "the <differentialpair> pcbTraceGap", cfgLength(cfg.pcbTraceGap, "pcbTraceGap"))
  const impedance = bundleImpedance(srj, cfg, b, {
    kind: "differential",
    target: declared?.targetDifferentialImpedance,
    layers: plannedLayers(srj, cfg, pairLayer),
    // A board-wide nominal width isn't a width set for this pair: the solve gives it.
    givenWidth: theirWidth ?? cfgLength(cfg.pcbTraceWidth, "pcbTraceWidth"),
    givenSource: theirWidth !== undefined ? "the traces' width" : "the bundle config's pcbTraceWidth",
    gap: givenGap,
    rules,
  })
  const width = impedance ? Math.max(...Object.values(impedance.byLayer).map((r) => r.width)) : givenWidth ?? srj.minTraceWidth
  widthForSpacing = width
  const gap = impedance ? impedance.byLayer[pairLayer]!.gap! : givenGap
  if (gap === undefined) return fail("MISSING_PAIR_GAP", b, "a pair needs a gap and none was given")
  const maxUncoupled =
    fromTscircuit(
      cfg.maxUncoupledLength !== undefined ? "maxUncoupledLength" : "maxUncoupled",
      pair.maxUncoupledLength,
      "the <differentialpair> maxUncoupledLength",
      cfgLength(cfg.maxUncoupledLength ?? cfg.maxUncoupled, "maxUncoupledLength"),
    ) ?? DEFAULT_MAX_UNCOUPLED
  return {
    label,
    kind: "pair",
    connections,
    width,
    pitch: width + gap,
    ...common,
    targetImpedance: declared?.targetDifferentialImpedance,
    ...(impedance ? { impedance } : {}),
    ...pairLengthBounds(declared, b),
    layer: pairLayer,
    maxUncoupled,
    // tscircuit always sends a pair's lengthTolerance (its maxLengthSkew, 0.1 mm when unset).
    skewLimit: fromTscircuit("maxLengthSkew", pair.lengthTolerance, "the <differentialpair> maxLengthSkew", cfgLength(cfg.maxLengthSkew, "maxLengthSkew")),
    gap,
    polarity: pair.connectionNames,
    warnings,
  }
}

/** The copper layers a bundle plans to run on: its layer, a split's two, the guide's vertex layers and a tree's `layers`. */
function plannedLayers(srj: SimpleRouteJsonInput, cfg: BundleConfig, layer: string, split?: [string, string]): string[] {
  const board = copperLayers(srj.layerCount)
  const tl = typeof cfg.tree === "object" ? cfg.tree.layers : undefined
  const all = [layer, ...(split ?? []), ...[...(cfg.path ?? []), ...(cfg.branches ?? []).flat()].flatMap((q) => (q?.layer ? [q.layer] : [])), ...(tl === "all" ? board : tl ?? [])]
  return [...new Set(all)].filter((l) => board.includes(l))
}

/**
 * A bundle's geometry for its impedance target, per planned layer, from the stackup. Undefined without a target.
 * A width tscircuit (or the config) sets is kept when it meets the target on every planned layer (zero drift);
 * otherwise it is CONFIG_CONFLICT. A pair keeps one pitch across layers: its first layer takes tscircuit's gap
 * (else gap = width), and the other layers solve the width at that pitch.
 */
function bundleImpedance(
  srj: SimpleRouteJsonInput,
  cfg: BundleConfig,
  b: { label: string },
  o: { kind: "single" | "differential"; target?: number | string; layers: string[]; givenWidth?: number; givenSource: string; gap?: number; rules: BoardRules },
): BundleImpedance | undefined {
  if (o.target === undefined) return undefined
  let parsed: { target: number; tolerance?: number }
  try {
    parsed = parseImpedance(o.target, o.kind === "single" ? "targetImpedance" : "targetDifferentialImpedance")
  } catch (e) {
    return fail("CONFIG_CONFLICT", b, (e as Error).message.replace(/^guided-lanes: /, ""))
  }
  const { target } = parsed
  const tolerance = parsed.tolerance ?? 0.1 * target
  const stackup = cfg.resolvedStackup
  const what = `${target} Ω ${o.kind === "single" ? "(targetImpedance)" : "differential (targetDifferentialImpedance)"}`
  if (!stackup)
    return fail(
      "NO_STACKUP_FOR_IMPEDANCE",
      b,
      `the bundle has an impedance target of ${what} but the board has no stackup: give the <board> a fabricatorPreset and pass circuit in the config, or give the config a stackup`,
    )
  const rethrow = (e: unknown): never => {
    if (e instanceof GuidedLanesError) fail(e.code, b, e.message.replace(/^[A-Z_]+ in bundle "[^"]*"(?: at [^:]*)?: /, "").replace(/\. Fix: .*$/, ""), e.at)
    throw e
  }
  const byLayer: Record<string, ImpedanceResult> = {}
  const layers = o.layers
  const z = (r: ImpedanceResult) => (r.zdiff ?? r.z0).toFixed(1)
  try {
    if (o.givenWidth !== undefined) {
      // Zero drift: tscircuit's width stands if it meets the target; the router doesn't override it.
      const gap = o.kind === "differential" ? o.gap ?? o.givenWidth : undefined
      for (const layer of layers) byLayer[layer] = analyzeImpedance({ kind: o.kind, layer, width: o.givenWidth, ...(gap !== undefined ? { gap } : {}) }, stackup)
      const miss = layers.find((l) => !meetsTarget(byLayer[l]!, target, tolerance))
      if (miss === undefined) return { target, tolerance, kind: o.kind, source: "tscircuit", byLayer, stackup }
      const solved = solveImpedance({ target, kind: o.kind, layer: miss, stackup, ...(gap !== undefined ? { gap } : {}) }, o.rules)
      return fail(
        "CONFIG_CONFLICT",
        b,
        `${o.givenSource} is ${+o.givenWidth.toFixed(4)} mm, which gives ${z(byLayer[miss]!)} Ω on ${miss} (${byLayer[miss]!.model}), outside ${target} ± ${+tolerance.toFixed(2)} Ω; ` +
          `the stackup gives ${solved.width} mm there. Remove the width and the router takes it from the stackup, or change the target`,
      )
    }
    const [first, ...rest] = layers
    let head = solveImpedance({ target, kind: o.kind, layer: first!, stackup, ...(o.gap !== undefined ? { gap: o.gap } : {}) }, o.rules)
    // A pair free to choose its gap whose width (at gap = width) comes out under the board's minimum: the
    // minimum width, and the gap that gives the target with it.
    if (o.kind === "differential" && o.gap === undefined && head.width < srj.minTraceWidth - 1e-9)
      head = solveImpedance({ target, kind: o.kind, layer: first!, stackup, width: srj.minTraceWidth }, o.rules)
    byLayer[first!] = head
    const pitch = head.gap !== undefined ? head.width + head.gap : undefined
    for (const layer of rest) byLayer[layer] = solveImpedance({ target, kind: o.kind, layer, stackup, ...(pitch !== undefined ? { pitch } : {}) }, o.rules)
  } catch (e) {
    rethrow(e)
  }
  const thin = Object.values(byLayer).find((r) => r.width < srj.minTraceWidth - 1e-9)
  if (thin)
    fail(
      "IMPEDANCE_UNREACHABLE",
      b,
      `${what} needs ${thin.width} mm traces on ${thin.layer}, under the board's minimum trace width of ${srj.minTraceWidth} mm`,
      thin.layer,
    )
  return { target, tolerance, kind: o.kind, source: "solved", byLayer, stackup }
}

/**
 * Narrow each wire of a routed bundle to its layer's impedance width. The bundle was planned at the widest
 * layer's width (pitch exact centre to centre, clearance kept at the wider width), so a narrower wire only
 * gains clearance. Adds each lane's per-layer geometry and the bundle's target to the report.
 */
export function applyLaneWidths(routed: RoutedBundle, rb: ResolvedBundle): RoutedBundle {
  const imp = rb.impedance
  if (!imp) return routed
  const pairPitch = rb.kind === "pair" ? rb.pitch : undefined
  const cache = new Map<string, ImpedanceResult | undefined>()
  /** The geometry on a layer: the planned one, else solved there (a tap run, say), never wider than the bundle. */
  const on = (layer: string): ImpedanceResult | undefined => {
    if (cache.has(layer)) return cache.get(layer)
    let r: ImpedanceResult | undefined = imp.byLayer[layer]
    if (!r) {
      try {
        const s = solveImpedance({ target: imp.target, kind: imp.kind, layer, stackup: imp.stackup, ...(pairPitch !== undefined ? { pitch: pairPitch } : {}) }, rb.rules)
        const width = Math.min(s.width, rb.width)
        r = width === s.width ? s : analyzeImpedance({ kind: imp.kind, layer, width, ...(pairPitch !== undefined ? { gap: pairPitch - width } : {}) }, imp.stackup)
      } catch {
        r = undefined
      }
    }
    cache.set(layer, r)
    return r
  }
  const widthOn = (layer: string, w: number) => {
    const r = on(layer)
    return r && r.width < w ? r.width : w
  }
  const traces = routed.traces.map((t) => ({
    ...t,
    route: t.route.map((p) => (p.route_type === "wire" ? { ...p, width: widthOn((p as SrjWire).layer, (p as SrjWire).width) } : p)),
  })) as SrjTrace[]
  const copper = routed.copper.map((c) => (c.role === "via" ? c : { ...c, width: widthOn(c.layer, c.width) }))
  const lanes = routed.report.lanes.map((l) => {
    const seen: string[] = []
    for (const c of copper) if (c.connection === l.connection && c.role !== "via" && c.role !== "extra" && !seen.includes(c.layer)) seen.push(c.layer)
    const geo = seen.flatMap((layer) => {
      const r = on(layer)
      if (!r) return []
      return [{ layer, width: r.width, ...(r.gap !== undefined ? { gap: r.gap } : {}), z0: r.z0, ...(r.zdiff !== undefined ? { zdiff: r.zdiff } : {}), model: r.model }]
    })
    return geo.length ? { ...l, impedance: geo } : l
  })
  const layers = Object.values(imp.byLayer)
  return {
    ...routed,
    traces,
    copper,
    report: {
      ...routed.report,
      lanes,
      impedance: { target: imp.target, tolerance: imp.tolerance, kind: imp.kind, source: imp.source, layers },
    },
  }
}

/** A pair's length bounds from its <GuidedPair>, combined as tscircuit combines a bus's: target ± tolerance narrows min and max. */
function pairLengthBounds(declared: BundleConfig["declared"], b: { label: string }): { minLength?: number; maxLength?: number } {
  if (!declared) return {}
  const n = (v: Length | undefined, what: string) => (v !== undefined ? parseLength(v, what) : undefined)
  let min = n(declared.minLength, "minLength")
  let max = n(declared.maxLength, "maxLength")
  const target = n(declared.targetLength, "targetLength")
  if (target !== undefined) {
    const tol = n(declared.lengthTolerance, "lengthTolerance")
    if (tol === undefined) fail("CONFIG_CONFLICT", b, "the <GuidedPair> targetLength needs a lengthTolerance")
    min = Math.max(min ?? 0, target - tol!)
    max = Math.min(max ?? Infinity, target + tol!)
  }
  return { ...(min !== undefined ? { minLength: Math.max(0, min) } : {}), ...(max !== undefined ? { maxLength: max } : {}) }
}

function padsOf(srj: SimpleRouteJsonInput, conn: SrjConnection, rb: ResolvedBundle, entry: "direct" | "fanout" | "taps", checkLayer = true): Pad[] {
  return conn.pointsToConnect.map((p, k) => {
    const pos = { x: p.x, y: p.y }
    const portId = p.pcb_port_id ?? p.pointId
    let ob = portId ? srj.obstacles.find((o) => o.circuitJsonMetadata?.pcb_port_id === portId) : undefined
    ob ??= srj.obstacles.find((o) => o.connectedTo.includes(conn.name) && pointInShape(pos, obstacleShape(o), 1e-6))
    const layers = ob?.layers ?? [p.layer]
    const label = p.port_selector ?? portId ?? `${conn.name}[${k}]`
    // A fanout exit on another layer changes layer through a via (routeBundle), where the board has two layers.
    const exitVia = entry === "fanout" && !p.pcb_port_id && rb.rules.layerCount >= 2
    if (checkLayer && !exitVia && !layers.includes(rb.layer) && p.layer !== rb.layer)
      fail("LAYER_MISMATCH", rb, `${p.pcb_port_id ? "pad" : "fanout exit"} ${label} is on ${layers.join("/")}, the bundle is on ${rb.layer}`, label)
    // A fanout exit is a point on the region's edge, no pad; the pads at a fanout bundle's other end keep their shapes.
    return { point: p, pos, shape: ob && !(entry === "fanout" && !p.pcb_port_id) ? obstacleShape(ob) : undefined, layers, label }
  })
}

/** A point that is no pad: the exit a tscircuit fanout region left on its edge (`pcb_breakout_point_*`). */
const isFanoutExit = (pad: Pad) => !pad.point.pcb_port_id

/** A pad as the designer knows it: "J1.pin3" (or "pin3" when the routing data has no part name), else its port id. */
function pinLabel(srj: SimpleRouteJsonInput, pad: Pad): string {
  const id = pad.point.pcb_port_id ?? pad.point.pointId
  const m = id ? srj.obstacles.find((o) => o.circuitJsonMetadata?.pcb_port_id === id)?.circuitJsonMetadata : undefined
  if (!m?.source_port_name) return pad.label
  return m.source_component_name ? `${m.source_component_name}.${m.source_port_name}` : m.source_port_name
}

/* ------------------------------------------------------------------ */
/* Step 2: clean the path                                              */
/* ------------------------------------------------------------------ */

export function cleanPath<T extends GuidedPt>(path: T[], b: { label: string; layer?: string }, geometry: "45" | "any-angle" = "45"): T[] {
  // A vertex that changes layer (shared contract, src/viarow.ts) is kept even on a straight: the via row centres on it.
  // The base layer is the bundle's (else the first one the path names).
  const base = path[0]?.layer ?? b.layer ?? path.find((q) => q.layer !== undefined)?.layer ?? ""
  const { changes } = layerChanges(path, base)
  const cuts = changes.map((c) => c.index)
  let pts: T[]
  if (!cuts.length) pts = removeCollinear(path) as T[]
  else {
    pts = []
    const bounds = [0, ...cuts, path.length - 1]
    for (let k = 0; k < bounds.length - 1; k++) {
      const run = removeCollinear(path.slice(bounds[k]!, bounds[k + 1]! + 1)) as T[]
      pts.push(...(k === 0 ? run : run.slice(1)))
    }
  }
  if (pts.length < 2) fail("UNSUPPORTED_ANGLE", b, "the path needs two distinct points")
  for (let i = 0; geometry === "45" && i < pts.length - 1; i++) {
    const d = dir(pts[i]!, pts[i + 1]!)
    if (!isMultipleOf45(d))
      fail("UNSUPPORTED_ANGLE", b, `segment runs at ${angleDeg(d).toFixed(2)}°, not a multiple of 45°`, `path segment ${i}`)
  }
  for (let i = 1; i < pts.length - 1; i++) {
    const t = Math.abs(turnDeg(dir(pts[i - 1]!, pts[i]!), dir(pts[i]!, pts[i + 1]!)))
    if (t > 90 + 1e-6)
      fail("UNSUPPORTED_ANGLE", b, `the path turns ${t.toFixed(0)}° here, which would leave an acute corner`, `path point ${i} ${fmt(pts[i]!)}`)
  }
  for (const c of layerChanges(pts, base).changes) {
    const i = pts.findIndex((q) => dist(q, c.at) < 1e-9)
    if (i === pts.length - 1)
      fail("UNSUPPORTED_ANGLE", b, `the path changes to ${c.to} at its last point, with nothing after it; put the change where the bundle still runs`, `path point ${i} ${fmt(c.at)}`)
    const t = Math.abs(turnDeg(dir(pts[i - 1]!, pts[i]!), dir(pts[i]!, pts[i + 1]!)))
    if (t > 1e-6)
      fail("UNSUPPORTED_ANGLE", b, `the path changes layer at a ${t.toFixed(0)}° corner; a via row sits on a straight, so move the change onto one`, `path point ${i} ${fmt(c.at)}`)
  }
  return pts
}

/* ------------------------------------------------------------------ */
/* Step 3: order the lanes                                             */
/* ------------------------------------------------------------------ */

/**
 * Order pads across a bundle end, in the end's own frame (S = path end, u = into the bundle,
 * n = left of u). Sorted by lateral position; ties (a second row of pins) are broken by distance
 * along the path so nested stubs never cross: the lane farthest from a tied pad group takes the
 * pad farthest back.
 */
export function orderAtEnd(pads: { key: string; pos: Pt }[], S: Pt, u: Pt, tieTol = 0.05): string[] {
  const n = perpLeft(u)
  const rows = pads.map((p) => ({ key: p.key, lat: dot(sub(p.pos, S), n), lon: dot(sub(p.pos, S), u) }))
  return rows
    .sort((a, b) => {
      if (Math.abs(a.lat - b.lat) > tieTol) return a.lat - b.lat
      const side = (a.lat + b.lat) / 2 >= 0 ? 1 : -1
      return side * (a.lon - b.lon)
    })
    .map((r) => r.key)
}

/* ------------------------------------------------------------------ */
/* Step 5: cut the corners                                             */
/* ------------------------------------------------------------------ */

/**
 * Replace every turn over 45° with two turns of half the angle joined by a cut of length `c0`: a 90°
 * turn becomes two 45° turns. On a 45° path that is every 90° turn; turns of 45° or less stay sharp.
 */
export function chamferPath(pts: Pt[], c0: number, b: { label: string }): Pt[] {
  const out: Pt[] = [pts[0]!]
  const used: number[] = new Array(pts.length - 1).fill(0)
  for (let i = 1; i < pts.length - 1; i++) {
    const din = dir(pts[i - 1]!, pts[i]!)
    const dout = dir(pts[i]!, pts[i + 1]!)
    const turn = Math.abs(turnDeg(din, dout))
    if (turn > 45 + 1e-6) {
      // The cut joins two points a back and a on: |din + dout| = 2·cos(θ/2), so a = c0 / (2·cos(θ/2)).
      const a = Math.abs(turn - 90) < 1e-6 ? c0 / Math.SQRT2 : c0 / (2 * Math.cos((turn * Math.PI) / 360))
      used[i - 1]! += a
      used[i]! += a
      out.push(sub(pts[i]!, mul(din, a)), add(pts[i]!, mul(dout, a)))
    } else out.push(pts[i]!)
  }
  out.push(pts[pts.length - 1]!)
  for (let i = 0; i < used.length; i++) {
    if (used[i]! > dist(pts[i]!, pts[i + 1]!) + 1e-9)
      fail("SEGMENT_TOO_SHORT", b, `path segment is ${dist(pts[i]!, pts[i + 1]!).toFixed(3)} mm, too short for its corner cuts (${used[i]!.toFixed(3)} mm)`, `path segment ${i}`)
  }
  return removeCollinear(out)
}

/* ------------------------------------------------------------------ */
/* Step 4: offset the lanes                                            */
/* ------------------------------------------------------------------ */

/** Offset a polyline by d along its left normal; neighbouring segments join where their offset lines meet. */
export function offsetPolyline(pts: Pt[], d: number): Pt[] {
  const segs = pts.slice(0, -1).map((p, i) => {
    const u = dir(p, pts[i + 1]!)
    return { p: add(p, mul(perpLeft(u), d)), u }
  })
  const out: Pt[] = [segs[0]!.p]
  for (let i = 1; i < segs.length; i++) {
    const x = lineIntersection(segs[i - 1]!.p, segs[i - 1]!.u, segs[i]!.p, segs[i]!.u)
    out.push(x ?? segs[i]!.p)
  }
  const last = segs[segs.length - 1]!
  out.push(add(pts[pts.length - 1]!, mul(perpLeft(last.u), d)))
  return out
}

/* ------------------------------------------------------------------ */
/* Step 7: entry and exit stubs                                        */
/* ------------------------------------------------------------------ */

/**
 * Direction a pad is left by: its long axis, else the normal of its pad row. The sign points along
 * the path (u, into the bundle); when the axis is square to the path, it points towards the path end.
 */
export function padExitDirection(pad: Pad, group: Pad[], u: Pt, towards: Pt, b: { label: string }, anyAngle = false): Pt {
  const ambiguous = (why: string) => fail("AMBIGUOUS_PAD_EXIT", b, why, pad.label)
  // A point that states its own exit (a two-row escape via, src/dualrow.ts) leaves that way.
  let e: Pt | undefined = (pad.point as { exitDirection?: Pt }).exitDirection
  const s = pad.shape
  if (!e && s && !s.circle) {
    const long = Math.max(s.width, s.height)
    const short = Math.min(s.width, s.height)
    if (long / Math.max(short, EPS) >= 1.25) {
      const axis = rotate(s.width >= s.height ? { x: 1, y: 0 } : { x: 0, y: 1 }, s.rotation ?? 0)
      let t = dot(axis, u)
      if (Math.abs(t) < 0.1) t = dot(axis, sub(towards, pad.pos))
      if (Math.abs(t) < 1e-6) ambiguous("the pad's long axis runs along the path end, so neither end of the pad faces it")
      e = t > 0 ? axis : mul(axis, -1)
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

/** Corner cuts of the lanes: a cut of c on the centerline is c - 2·tan(θ/4)·d on a lane d inside a turn of θ. */
export const innerCutFactor = (turnDeg: number) =>
  Math.abs(Math.abs(turnDeg) - 90) < 1e-6 ? 2 * TAN_22_5 : 2 * Math.tan((Math.abs(turnDeg) * Math.PI) / 720)

/**
 * Leave the pad along `e`, then one 45° jog onto the lane line through S along u.
 * Returns the stub from the pad centre to the join point J, and J's distance along the lane line.
 */
export function buildStub(Q: Pt, e: Pt, S: Pt, u: Pt, exitLen: number, b: { label: string }, at: string): Stub {
  const n = perpLeft(u)
  const qLat = dot(sub(Q, S), n)
  const c = dot(e, u)
  const toward = -Math.sign(qLat)
  const eLat = Math.sign(Math.round(dot(e, n) * 1e6))
  let pts: Pt[]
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
    pts = Math.abs(qLat) < 1e-4 ? [Q, A] : [Q, A, add(add(A, mul(u, Math.abs(qLat))), mul(n, -qLat))]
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
  return { pts, j: dot(sub(J, S), u) }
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

/** What stage 1 takes of a plan's vias: an explicit (empty) list, and each line's via by name. */
const viaCfg = (v?: Record<string, Pt>) => (v ? { vias: [] as Pt[][], plannedVias: v } : {})

/**
 * The planner a bundle gets: `tree.planner` if given; else the guides planner (the drawn tree is the tree),
 * falling back to the search planner when the guides can't carry every line, or when `vias: "auto"` needs it.
 */
/**
 * Marks the free-pins plan made for lane swaps: the pins aren't free (stage 1 swaps the lanes into their
 * order), so stage 1 can route the plan and the search planner validates it as it does with fixed pins.
 */
const SWAP_PLAN = Symbol("swapPlan")

function planFor(ctx: RouteContext, cfg: BundleConfig, rb: ResolvedBundle, entry: string, index: number): TreePlan {
  try {
    return planForPins(ctx, cfg, rb, entry, index)
  } catch (e) {
    // Pins no tree delivers in order: with lane swaps on, plan the cheapest tree as if the pins were free;
    // stage 1 then swaps the lanes into the pins' order (or says there is no room: SWAP_NO_ROOM).
    const pins = typeof cfg.tree === "object" ? cfg.tree.pins : undefined
    const swappable = cfg.swaps !== "off" && rb.kind === "bus" && !rb.layers && !rb.guards && rb.rules.layerCount >= 2
    if (!(e instanceof GuidedLanesError && e.code === "LANE_ORDER_MISMATCH") || !swappable || pins === "free") throw e
    const free = (checked: boolean) =>
      planForPins(ctx, { ...cfg, tree: { ...(typeof cfg.tree === "object" ? cfg.tree : {}), pins: "free", ...(checked ? { [SWAP_PLAN]: true } : {}) } as TreeOptions }, rb, entry, index)
    try {
      return free(true)
    } catch (e2) {
      // No tree stage 1 accepts: hand it the cheapest one unchecked, so the route fails with stage 1's own
      // reason (SWAP_NO_ROOM, say) rather than TREE_NO_ROUTE.
      if (!(e2 instanceof GuidedLanesError && e2.code === "TREE_NO_ROUTE")) throw e2
      return free(false)
    }
  }
}

function planForPins(ctx: RouteContext, cfg: BundleConfig, rb: ResolvedBundle, entry: string, index: number): TreePlan {
  const explicit = typeof cfg.tree === "object" ? cfg.tree.planner : undefined
  if (cfg.vias === "auto" || (explicit && explicit !== "guides")) return planForWith(ctx, cfg, rb, entry, index, explicit ?? "search")
  const guides = (c: BundleConfig, r: ResolvedBundle): TreePlan => ({ ...planForWith(ctx, c, r, entry, index, "guides"), maxUncoupledUsed: r.maxUncoupled })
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
    return planForWith(ctx, cfg, rb, entry, index, "search")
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

function planForWith(ctx: RouteContext, cfg: BundleConfig, rb: ResolvedBundle, entry: string, index: number, planner: "search" | "guides"): TreePlan {
  const { srj } = ctx
  if (entry !== "taps") fail("UNKNOWN_BUNDLE", rb, 'tree: "auto" needs entry: "taps"')
  if (cfg.approach && (Array.isArray(cfg.approach) ? cfg.approach.length : Object.keys(cfg.approach).length))
    fail("UNKNOWN_BUNDLE", rb, 'tree: "auto" doesn\'t take approach waypoints: the planner chooses where each line leaves its pad (or its via), so drop `approach`')
  if (cfg.vias !== undefined && cfg.vias !== "auto") fail("UNKNOWN_BUNDLE", rb, 'tree: "auto" takes vias: "auto" only; the planner places the vias itself')
  if (cfg.vias === "auto" && typeof cfg.tree === "object" && cfg.tree.planner === "guides") fail("UNKNOWN_BUNDLE", rb, 'vias: "auto" needs the search planner, not planner: "guides"')
  if (!cfg.path) fail("UNKNOWN_BUNDLE", rb, 'tree: "auto" needs a path: its last point is where the bundle ends')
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
        accepted = routeBundle({ ...ctx, srj: withTaps(srj, netPoints()) }, { ...cfg, tree: undefined, path: t.path, branches: t.branches, tapPoints: t.tapPoints, approach: t.approach, ...free } as BundleConfig, index)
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
    let result: TreePlan
    for (;;) {
      try {
        result = guidesPlan(rb, guides, starts, obstacles.map(obstacleShape), { cornerFor, lmin, jog, N, slots, skewLimit: rb.kind === "bus" ? rb.skewLimit : undefined, straightLayers, tapClosed, viaCost: parseLength(opts.viaCost ?? 3, "viaCost") + (ctx.stackup && planLayers ? Math.max(0, ...planLayers.filter((l) => l !== rb.layer).map((l) => viaBarrelLength(ctx.stackup!, rb.layer, l))) : 0) }, validate)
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
    return { ...result, joins: Object.keys(joins).length ? joins : undefined, ...({ netPoints: points } as object) } as TreePlan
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
      validate: opts.pins === "free" && !(opts as { [SWAP_PLAN]?: boolean })[SWAP_PLAN] ? undefined : (t) => {
        try {
          routeBundle(ctx, { ...cfg, tree: undefined, ...viaCfg(t.vias), path: t.path, branches: t.branches, tapPoints: t.tapPoints }, index)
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
    }
    // Which lines go first decides which takes a contested way in. Thorough: build the tree from
    // several starting orders and keep the cheapest; a failure counts only if every one fails.
    let plan: TreePlan | undefined
    let first: unknown
    const thorough = opts.thorough ?? true
    // With fixed pins every seed also has to be fitted to the pins, which costs far more than the plan
    // itself; the shuffles there rarely win, so only free pins (choosing the pins) try them.
    const seeds = !thorough ? (["farthest"] as const) : problem.endOrder ? TREE_SEEDS.filter((x) => typeof x !== "number") : TREE_SEEDS
    for (const seed of seeds) {
      try {
        const p = planTree({ ...problem, seed, thorough })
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
          if (Math.abs(lat) < s.half(e) + band || !clearOf(s, s.pos, F, st)) continue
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
}

/**
 * Stage 1 on a tree a planner found (or a relaxed copy of one): the plan's path, branches, taps, vias and
 * same-net joins become the bundle's, and the bundle is routed as drawn. `tweak` may change the bundle config
 * stage 1 gets (the pipeline's tune step).
 */
export function routePlan(ctx: RouteContext, cfg: BundleConfig, plan: TreePlan, index: number, tweak: (c: BundleConfig) => BundleConfig = (c) => c): RoutedBundle {
  const { srj } = ctx
  const rb = resolveBundle(srj, cfg, index)
  const joins = plan.joins ?? {}
  const joinSegs = Object.entries(joins).flatMap(([name, lines]) => lines.map((l) => ({ name, l })))
  const joinCopper: CopperSeg[] = joinSegs.flatMap(({ name, l }) => l.slice(0, -1).map((a, i) => ({ a, b: l[i + 1]!, width: rb.width, layer: rb.layer, connection: name, bundle: rb.label, role: "extra" as const })))
  const inner = routeBundle({ ...ctx, srj: withTaps(srj, (plan as TreePlan & { netPoints?: Record<string, SrjPoint[]> }).netPoints ?? {}), routed: [...ctx.routed, ...joinCopper] }, tweak({ ...cfg, ...(cfg.maxUncoupled === undefined && plan.maxUncoupledUsed !== undefined && rb.kind === "bus" ? { maxUncoupled: plan.maxUncoupledUsed } : {}), tree: undefined, ...viaCfg(plan.vias), path: plan.path, branches: plan.branches, tapPoints: plan.tapPoints, approach: plan.approach }), index)
  const routed = { ...inner, traces: [...inner.traces, ...joinSegs.map(({ name, l }, k) => toTrace(`${name}_guided_join_${k}`, name, l, rb.width, rb.layer))], copper: [...inner.copper, ...joinCopper] }
  return { ...routed, tree: plan, report: { ...routed.report, tree: { path: plan.path, branches: plan.branches, tapPoints: plan.tapPoints, cost: plan.cost, rounds: plan.rounds, maxUncoupledUsed: plan.maxUncoupledUsed } } }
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

export function routeBundle(ctx: RouteContext, cfg: BundleConfig, index: number): RoutedBundle {
  const { srj } = ctx
  const rb = resolveBundle(srj, cfg, index)
  const entry = cfg.entry ?? "direct"
  if (cfg.tree) return routePlan(ctx, cfg, planFor(ctx, cfg, rb, entry, index), index)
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
  for (const [end, u, towards] of [["start", u0, P0], ["end", uN, Pn]] as const) {
    if (taps && end === "start") continue
    const group = lanes.map((l) => l[end])
    for (const pad of group) exits.set(pad, padExitDirection(pad, group, u, towards, rb, geometry === "any-angle"))
  }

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
  if (cfg.branches?.length && !taps) fail("UNKNOWN_BUNDLE", rb, 'branches need entry: "taps"')
  const branchPaths = (cfg.branches ?? []).map((b) => cleanPath(b, rb, geometry))
  const nodeLines: Pt[][] = [centerline, ...branchPaths]
  const tree = treeParents(nodeLines)
  if ("error" in tree) {
    if (tree.error === "off-tree") fail("TAP_OFF_PATH", rb, `branch ${tree.line - 1} ends at ${fmt(tree.at!)}, which isn't on the trunk or another branch`, `branch ${tree.line - 1}`)
    fail("TAP_OFF_PATH", rb, `branches ${tree.loop!.map((q) => q - 1).join(", ")} end on each other in a loop`, `branch ${tree.line - 1}`)
  }
  const parentOf = (tree as { parents: number[] }).parents

  // Each line's layers: the trunk's from its guide; a branch's from its own vertices (its first names where it
  // starts), else the layer its parent runs on where it merges. A branch must arrive on its parent's layer.
  type LineChange = LayerChange & { s: number }
  const lineLayer: { base: string; ch: LineChange[] }[] = []
  const lineLayerAt = (ni: number, s: number) => lineLayer[ni]!.ch.reduce((l, c) => (s > c.s + 1e-9 ? c.to : l), lineLayer[ni]!.base)
  const buildLineLayer = (ni: number) => {
    if (lineLayer[ni]) return
    if (ni === 0) {
      lineLayer[0] = { base: rb.layer, ch: changes.map((c) => ({ ...c, s: along(centerline, c.at).s })) }
      return
    }
    const par = parentOf[ni]!
    buildLineLayer(par)
    const bp = branchPaths[ni - 1]!
    const raw = cfg.branches![ni - 1]!
    const mergeLayer = lineLayerAt(par, along(nodeLines[par]!, bp[bp.length - 1]!).s)
    const named = raw.some((q) => q.layer !== undefined)
    const base = raw[0]!.layer ?? (named ? rb.layer : mergeLayer)
    const lc = layerChanges(bp, base)
    const endL = lc.layers[lc.layers.length - 1]!
    if (endL !== mergeLayer)
      fail("LAYER_MISMATCH", rb, `branch ${ni - 1} arrives on ${endL}, but its parent runs on ${mergeLayer} where it merges; change layer on the branch before it merges`, `branch ${ni - 1}`)
    lineLayer[ni] = { base, ch: lc.changes.map((c) => ({ ...c, s: along(bp, c.at).s })) }
  }
  nodeLines.forEach((_, ni) => buildLineLayer(ni))

  // Taps: each start pad (or its via) joins the path beside it.
  const tapOf = new Map<string, Tap>()
  if (taps) {
    const viaD = rb.viaDiameter
    const viaHole = rb.viaHoleDiameter
    const viaLayer = cfg.viaLayer ?? (rb.layer === "top" ? "bottom" : "top")
    // Each via (or chain of vias) belongs to the start pad nearest its first via. Runs alternate layers,
    // ending on viaLayer into the last via, which changes onto the bundle layer.
    const viaFor = new Map<string, { vias: Pt[]; runLayers: string[] }>()
    const autoVias = cfg.vias === "auto"
    ;(autoVias ? [] : (cfg.vias as (Pt | Pt[])[] | undefined) ?? []).forEach((entry, vi) => {
      const chain = Array.isArray(entry) ? entry : [entry]
      if (!chain.length) return
      const lane = lanes.reduce((m, l) => (dist(l.start.pos, chain[0]!) < dist(m.start.pos, chain[0]!) ? l : m))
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
    : orderAtEnd(lanes.map((l) => ({ key: l.conn.name, pos: l.start.pos })), P0, u0)
  const endOrder = orderAtEnd(lanes.map((l) => ({ key: l.conn.name, pos: l.end.pos })), Pn, uN).reverse()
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

  // Step 6: segment lengths on the lane cores (stub-adjusted ends are checked below).
  // All of them are collected, as in step 7 below: the first would depend on the lane order.
  const checkCores = (cs: Pt[][]) => {
    const shorts: GuidedLanesError[] = []
    cs.forEach((core, li) => {
      for (let s = 1; s < core.length - 2; s++) {
        const L = dist(core[s]!, core[s + 1]!)
        if (L < lmin - 1e-9 && !arcChord(core[s]!, core[s + 1]!))
          shorts.push(new GuidedLanesError("SEGMENT_TOO_SHORT", rb.label, `segment is ${L.toFixed(3)} mm, under the ${lmin.toFixed(3)} mm minimum`, `lane ${ordered[li]!.conn.name}, segment ${s}`))
      }
    })
    if (shorts.length) throw Object.assign(shorts[0]!, { also: shorts })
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
      // Lengthen the straight exit until the jog clears the other pads at this end (a second row of pins).
      // The lane line is checked too, up to just past the farthest pad at this end.
      const others = group.filter((g) => g !== pad && g.shape)
      const reach = Math.max(0, ...others.map((g) => dot(sub(g.pos, S), u) + Math.max(g.shape!.width, g.shape!.height) / 2 + rb.clearance + w))
      const clear = (st: Stub) => {
        const J = st.pts[st.pts.length - 1]!
        const pts = reach > st.j ? [...st.pts, add(S, mul(u, reach))] : st.pts
        return pts.every((q, k) => k === 0 || (k === pts.length - 1 && q === J) || others.every((g) => segShapeDist(pts[k - 1]!, q, g.shape!) - w / 2 >= rb.clearance - 1e-6))
      }
      const tag = (st: Stub, a: number): Stub => Object.assign(st, { grow: (extra: number) => buildStub(pad.pos, e, S, u, a + extra, rb, at) })
      const first = tag(buildStub(pad.pos, e, S, u, a0, rb, at), a0)
      if (clear(first)) return first
      for (let a = a0 + 0.25; a <= a0 + 8; a += 0.25) {
        const st = buildStub(pad.pos, e, S, u, a, rb, at)
        if (clear(st)) return tag(st, a)
      }
      return first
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
      const jog = Math.max(lmin, p)
      const at = `start tap of ${name} (${lane.start.label})`
      if (qLat * Math.sign(tap.lat) <= 0 || Math.abs(qLat) < half + lmin + jog - 1e-9)
        fail("SEGMENT_TOO_SHORT", rb, `the tap sits ${Math.abs(qLat).toFixed(2)} mm from its lane, too close for a square exit and a 45° jog`, at, { refusal: { kind: "short-tap", pad: lane.start.label } })
      const st = buildStub(tap.T, e, S, u, Math.abs(qLat) - jog, rb, at)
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
    if (room < lmin - 1e-9)
      fail("SEGMENT_TOO_SHORT", rb, `the stubs join the lane ${single ? "with" : "past its first bend, leaving"} ${room.toFixed(3)} mm of straight; move the path ends towards the pads`, `lane ${name}`)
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

  // Via rows: at each layer change of a line (the trunk or a branch), every lane running on that line there
  // drops through its via (src/viarow.ts), spliced into its straight. A lane that joins the line later (a tap
  // past the row) starts on the line's new layer, so it takes no via; it must not join within the row.
  const rows: (ViaRow & LayerChange & { node: number })[] = []
  const rowVias = new Map<string, LayerChange[]>(built.map((x) => [x.name, []]))
  const rowExtra = built.map(() => 0)
  const builtIx = new Map(built.map((x, li) => [x.name, li]))
  const lineRows = taps ? lineLayer.flatMap((L, ni) => L.ch.map((ch) => ({ ni, ch }))) : changes.map((ch) => ({ ni: 0, ch }))
  for (const { ni, ch } of lineRows) {
    const at = ni === 0 ? `via row at ${fmt(ch.at)}` : `via row on branch ${ni - 1} at ${fmt(ch.at)}`
    const V = ni === 0 ? centerline : virtualOf(ni)
    const block = ni === 0 ? startOrder : nodeOrder[ni]!
    const k = V.findIndex((a, i) => i < V.length - 1 && pointSegDist(ch.at, a, V[i + 1]!) < 1e-6)
    if (k < 0) fail("SEGMENT_TOO_SHORT", rb, `the layer change at ${fmt(ch.at)} falls inside a corner cut; move it onto a straight`, at)
    const u = dir(V[k]!, V[k + 1]!)
    const n = perpLeft(u)
    // Lanes on this line at the change: their cores pass the change's cross-section at their offset.
    const here = block
      .map((name, bi) => ({ name, offset: ni === 0 ? offsets[builtIx.get(name)!]! : laneOffset(bi, block.length, p) }))
      .filter((l) => {
        const x = built[builtIx.get(l.name)!]!
        const P = add(ch.at, mul(n, l.offset))
        return x.core.some((a, i) => i < x.core.length - 1 && pointSegDist(P, a, x.core[i + 1]!) < 1e-6 && dist(P, x.core[0]!) > 1e-6)
      })
    if (!here.length) fail("SEGMENT_TOO_SHORT", rb, `no lane runs on the line at the layer change at ${fmt(ch.at)}; move it past the first tap`, at)
    const row = placeViaRow({
      at: ch.at,
      dir: u,
      lanes: here,
      pitch: p,
      via: { pad: rb.viaDiameter, hole: rb.viaHoleDiameter },
      clearance: { viaToVia: rb.rules.viaToVia, holeToHole: rb.rules.viaHoleToViaHole, viaToTrace: rb.rules.viaToTrace },
      from: ch.from,
      to: ch.to,
      width: w,
      traceGap: rb.clearance,
      minSegment: lmin,
    })
    rows.push({ ...row, ...ch, node: ni })
    // A lane that joins this line after the change must join clear of the row.
    for (const name of block) {
      if (here.some((l) => l.name === name)) continue
      const x = built[builtIx.get(name)!]!
      const t = dot(sub(x.core[0]!, ch.at), u)
      if (Math.abs(dot(sub(x.core[0]!, ch.at), n)) < (block.length * p) / 2 + p && t > -row.length / 2 - lmin && t < row.length / 2 + lmin)
        fail("SEGMENT_TOO_SHORT", rb, `lane ${name} joins within the via row (${row.length.toFixed(3)} mm, plus ${lmin.toFixed(3)} mm either side); move its tap or the layer change`, at)
    }
    here.forEach((l, ri) => {
      const li = builtIx.get(l.name)!
      const x = built[li]!
      const rl = row.lanes[ri]!
      const A = rl.pts[0]!
      const B = rl.pts[rl.pts.length - 1]!
      const j = x.core.findIndex((a, i) => i < x.core.length - 1 && pointSegDist(A, a, x.core[i + 1]!) < 1e-6 && pointSegDist(B, a, x.core[i + 1]!) < 1e-6)
      const room = j < 0 ? -1 : Math.min(dist(x.core[j]!, A), dist(B, x.core[j + 1]!))
      if (room < lmin - 1e-9)
        fail(
          "SEGMENT_TOO_SHORT",
          rb,
          `the via row needs ${row.length.toFixed(3)} mm of straight on every lane${row.rows > 1 ? ` (${row.rows} staggered rows)` : ""}, plus ${lmin.toFixed(3)} mm either side; lane ${x.name} ${j < 0 ? "bends, joins or ends within it" : `has ${Math.max(0, room).toFixed(3)} mm to spare`}. Move the layer change along the straight, or lengthen it`,
          at,
        )
      x.core.splice(j + 1, 0, ...rl.pts)
      rowVias.get(x.name)!.push({ ...ch, at: rl.pts[rl.via]! })
      rowExtra[li]! += polylineLength(rl.pts) - row.length
    })
  }
  // Each lane's row vias in order along it (a branch's rows come before the trunk's).
  for (const x of built) {
    const pos = (v: LayerChange) => x.core.findIndex((q) => dist(q, v.at) < 1e-9)
    rowVias.get(x.name)!.sort((a, b) => pos(a) - pos(b))
  }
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

  // Lane swaps (src/swap.ts): the lanes were built in the start's order to virtual ends. Each line of the tree,
  // leaves first, now sorts the lanes it carries into the far end's order with a swap block on its first
  // straight with room after its last joiner; a line without room passes them on and its parent sorts them.
  // A block cuts every lane of its line square across one straight and splices in the block's lanes: the
  // lane arriving in slot i leaves in slot target[i], on the tail of the lane that was built there.
  const swapsReport: SwapReport[] = []
  const trunkMoves: { s: number; occ: Map<string, string> }[] = []
  if (swapEnds && !split) {
    // A pair crosses over nearest its far end unless told otherwise; a bus sorts nearest the leaves.
    const late = swapCfg!.place === "late" || (rb.kind === "pair" && swapCfg!.place === undefined)
    const endIdx = new Map(swapEnds.endOrder.map((k, i) => [k, i]))
    /** Natural lane (whose geometry a slot is) -> the connection now running in it. */
    const occ = new Map(startOrder.map((k) => [k, k]))
    const cur = new Map(built.map((x) => [x.name, x.core.slice()]))
    const swapVias = new Map<string, LayerChange[]>(built.map((x) => [x.name, []]))
    const lineNames = taps ? nodeOrder : [startOrder]
    // Who runs in each trunk slot after each block, by distance along the trunk: for the bend skew report.
    trunkMoves.length = 0
    const depth = (ni: number): number => (ni === 0 ? 0 : 1 + depth(parentOf[ni]!))
    const nodes = lineNames.map((_, ni) => ni).sort((a, b) => depth(b) - depth(a) || a - b)
    const boardLayers = copperLayers(srj.layerCount)
    /** A line's via rows along its (virtual) line: no block inside one, and the layer changes at each. */
    const rowSpansOf = (ni: number, V: Pt[]) =>
      rows
        .filter((r) => r.node === ni)
        .map((r) => {
          const c = along(V, r.at).s
          return { lo: c - r.length / 2 - lmin, hi: c + r.length / 2 + lmin, at: c, to: r.to }
        })
    type Hit = { P: Pt; cuts: { j: number; A: Pt; B: Pt }[]; blk: ReturnType<typeof placeSwapBlock>; order: number[]; target: number[]; under: string }
    /** Sort `names` (lanes of line ni, in its natural order) with one block between lo and hi along the line. */
    const sortLine = (ni: number, names: string[], lo: number, hi: number): "sorted" | "no-room" => {
      const occupants = names.map((k) => occ.get(k)!)
      const rank = [...occupants].sort((a, b) => endIdx.get(a)! - endIdx.get(b)!)
      if (occupants.every((x, i) => rank[i] === x)) return "sorted"
      const rankOf = new Map(rank.map((x, i) => [x, i]))
      // Guard lanes stay where they are, straight on the bundle's layer: each group of signals between two
      // guards sorts on its own, and a signal wired into another group would cross under a guard.
      const groupOf = (i: number) => names.slice(0, i + 1).filter((k) => isGuard(k)).length
      const across = names.flatMap((k, i) => (!isGuard(k) && groupOf(i) !== groupOf(rankOf.get(occupants[i]!)!) ? [occupants[i]!] : []))
      if (across.length)
        fail(
          "SWAP_ACROSS_GUARD",
          rb,
          `the far end is wired in another order than the lanes arrive in, and ${across.join(", ")} would have to cross under a guard lane into another group: a swap keeps each signal between the same two guards`,
        )
      const V = ni === 0 ? centerline : virtualOf(ni)
      const rowSpans = rowSpansOf(ni, V)
      const layerAt = (sx: number) => rowSpans.reduce((l, r) => (sx > r.at ? r.to : l), lineLayer[ni]!.base)
      let found: Hit | undefined
      const segs = V.slice(0, -1).map((a, i) => ({ a, b: V[i + 1]!, s0: polylineLength(V.slice(0, i + 1)) }))
      if (late) segs.reverse()
      const blockCache = new Map<string, ReturnType<typeof placeSwapBlock>>()
      search: for (const sg of segs) {
        const L = dist(sg.a, sg.b)
        const u = dir(sg.a, sg.b)
        const n = perpLeft(u)
        const tries: number[] = []
        for (let t = lmin; t <= L - lmin + 1e-9; t += 0.25) tries.push(t)
        if (late) tries.reverse()
        for (const t of tries) {
          const sx = sg.s0 + t
          if (sx < lo - 1e-9 || sx > hi + 1e-9) continue
          if (rowSpans.some((r) => sx >= r.lo && sx <= r.hi)) continue
          const P = add(sg.a, mul(u, t))
          // Each lane's place across the line here: the block's slots, right to left.
          const first = names.map((k) => cutAcross(cur.get(occ.get(k)!)!, P, u, 0, lmin))
          if (first.some((c) => !c)) continue
          const lat = first.map((c) => dot(sub(c!.A, P), n))
          const order = names.map((_, i) => i).sort((x, y) => lat[x]! - lat[y]!)
          const slots = order.map((i) => lat[i]!)
          // names[i] is the lane at natural index i, and natural index i takes rank i: the block takes slot k
          // (lane names[order[k]]) to the slot of the natural index its occupant ranks at.
          const target = order.map((i) => order.indexOf(rankOf.get(occupants[i]!)!))
          const layer = layerAt(sx)
          const under = swapCfg!.layer ?? (layer === "top" ? boardLayers[boardLayers.length - 1]! : "top")
          if (!boardLayers.includes(under)) fail("UNKNOWN_LAYER", rb, `swaps.layer "${under}" isn't one of the board's layers (${boardLayers.join(", ")})`)
          if (under === layer) fail("UNKNOWN_LAYER", rb, `swaps.layer "${under}" is the layer the lanes already run on there`)
          const key = `${u.x.toFixed(6)},${u.y.toFixed(6)}|${slots.map((v) => v.toFixed(6)).join(",")}|${target.join(",")}|${layer}`
          let blk = blockCache.get(key)
          if (!blk) {
            const sections = rb.guards ? groupSections(target, order.map((i) => isGuard(names[i]!))) : undefined
            blk = (rb.kind === "pair" ? placePairCross : placeSwapBlock)({
              ...(sections ? { sections } : {}),
              at: { x: 0, y: 0 }, dir: u, slots, target, layer, under, width: w, traceGap: rb.clearance,
              via: { pad: rb.viaDiameter, hole: rb.viaHoleDiameter },
              clearance: { viaToVia: rb.rules.viaToVia, holeToHole: rb.rules.viaHoleToViaHole, viaToTrace: rb.rules.viaToTrace },
              minSegment: lmin,
            })
            blockCache.set(key, blk)
          }
          swapNeed = Math.max(swapNeed, blk.length)
          if (sx + blk.length > hi + 1e-9 || rowSpans.some((r) => sx + blk!.length >= r.lo && sx <= r.hi)) continue
          const cuts = names.map((k) => cutAcross(cur.get(occ.get(k)!)!, P, u, blk!.length, lmin))
          if (cuts.some((c) => !c)) continue
          // The block's copper keeps clear of pads, holes and earlier copper.
          const copper: CopperSeg[] = []
          blk.lanes.forEach((bl, bi) => {
            const conn = occupants[order[bi]!]!
            bl.pts.forEach((q, k) => {
              if (k > 0) copper.push({ a: add(P, bl.pts[k - 1]!), b: add(P, q), width: w, layer: bl.layers[k - 1]!, connection: conn, bundle: rb.label, role: "lane" })
              if (bl.vias.includes(k)) for (const ly of boardLayers) copper.push({ a: add(P, q), b: add(P, q), width: rb.viaDiameter, layer: ly, connection: conn, bundle: rb.label, role: "via", viaRow: true })
            })
          })
          if (clearanceViolations(ctx, rb, copper, ordered).length) continue
          found = { P, cuts: cuts as { j: number; A: Pt; B: Pt }[], blk, order, target, under }
          break search
        }
      }
      if (!found) return "no-room"
      const { P, cuts, blk, order, target } = found
      // Splice: heads up to the cut, the block, then the tails of the slots the lanes move to.
      const heads = cuts.map((c, i) => [...cur.get(occupants[i]!)!.slice(0, c.j + 1), c.A])
      const tails = cuts.map((c, i) => [c.B, ...cur.get(occupants[i]!)!.slice(c.j + 1)])
      const moved: string[] = []
      blk.lanes.forEach((bl, bi) => {
        const i = order[bi]!
        const dest = order[target[bi]!]!
        const conn = occupants[i]!
        const pts = bl.pts.map((q) => add(P, q))
        cur.set(conn, [...heads[i]!, ...pts.slice(1, -1), ...tails[dest]!])
        bl.vias.forEach((k) => swapVias.get(conn)!.push({ at: pts[k]!, index: 0, from: bl.layers[k - 1]!, to: bl.layers[k]! }))
        occ.set(names[dest]!, conn)
        if (dest !== i) moved.push(conn)
      })
      if (ni === 0) trunkMoves.push({ s: along(centerline, P).s, occ: new Map(occ) })
      swapsReport.push({ at: P, length: blk.length, line: ni, sections: blk.sections.length, vias: blk.viaCount, under: found.under, lanes: moved })
      return "sorted"
    }
    let swapNeed = 0
    for (const ni of nodes) {
      if (late && ni !== 0) continue
      const names = lineNames[ni]!
      // Joiners in order along the line: its own taps, and the branches that end on it. After each one, the
      // lanes there so far get sorted between it and the next; a join with no room leaves it to a later one.
      const events: { s: number; lanes: string[] }[] = []
      if (taps) {
        for (const k of names) {
          const t = tapOf.get(k)
          if (t && t.node === ni) events.push({ s: t.s, lanes: [k] })
        }
        for (let c = 1; c < nodeLines.length; c++)
          if (parentOf[c] === ni) {
            const bp = nodeLines[c]!
            events.push({ s: along(nodeLines[ni]!, bp[bp.length - 1]!).s, lanes: nodeOrder[c]! })
          }
      }
      if (!events.length) events.push({ s: 0, lanes: names })
      events.sort((a, b) => a.s - b.s)
      const sMax = ni === 0 ? polylineLength(centerline) : (virtualOf(ni), ownLength.get(ni)!)
      const present = new Set<string>()
      let state = "sorted" as "sorted" | "no-room"
      events.forEach((ev, e) => {
        ev.lanes.forEach((k) => present.add(k))
        const lastEv = e === events.length - 1
        if (late && !lastEv) return
        const hi = lastEv ? sMax : events[e + 1]!.s - lmin
        state = sortLine(ni, names.filter((k) => present.has(k)), ev.s, hi)
      })
      if (state === "no-room" && ni === 0)
        fail(
          "SWAP_NO_ROOM",
          rb,
          `the far end is wired in another order than the lanes arrive in (${swapEnds.endOrder.join(", ")} against ${startOrder.join(", ")}), and the trunk has no straight${taps ? " after its last joiner" : ""} with room for the swap block${swapNeed ? ` (${swapNeed.toFixed(2)} mm of straight, plus ${lmin.toFixed(2)} mm either side, clear of pads, other copper and via rows)` : ""}`,
          "trunk",
        )
    }
    // Every slot at the far end now carries the connection wired to it.
    startOrder.forEach((k, li) => {
      if (occ.get(k) !== swapEnds!.endOrder[li]) throw new Error(`guided-lanes: lane swaps left ${occ.get(k)} in ${swapEnds!.endOrder[li]}'s slot`)
    })
    const eStubs = built.map((x) => x.eStub)
    const slotOfConn = new Map([...occ].map(([k, conn]) => [conn, startOrder.indexOf(k)]))
    const allRowVias = [...rowVias.values()].flat()
    built.forEach((x, li) => {
      const core = cur.get(x.name)!
      rowExtra[li]! += polylineLength(core) - polylineLength(x.core)
      x.core = core
      x.eStub = eStubs[slotOfConn.get(x.name)!]!
      Object.assign(x.lane, swapEnds!.real.get(x.name)!)
      // Layer changes in order along the lane: via rows and swap vias. A block before a row hands a lane
      // another slot's tail, and with it that slot's row via, so row vias go by where they now lie.
      const mine = allRowVias.filter((v) => core.some((q) => dist(q, v.at) < 1e-9))
      const all = [...mine, ...swapVias.get(x.name)!]
      const pos = (v: LayerChange) => core.findIndex((q) => dist(q, v.at) < 1e-9)
      rowVias.set(x.name, all.sort((a, b) => pos(a) - pos(b)))
    })
    checkCores(built.map((x) => x.core))
  }

  // Uncoupled lengths.
  const uncoupled = built.map((x) => ({ s: polylineLength(x.sStub.pts), e: polylineLength(x.eStub.pts) }))
  uncoupled.forEach((u, i) => {
    const worst = Math.max(u.s, u.e)
    if (worst > rb.maxUncoupled + 1e-9)
      fail("UNCOUPLED_TOO_LONG", rb, `the ${u.s >= u.e ? "start" : "end"} stub runs ${worst.toFixed(2)} mm outside the bundle, over the ${rb.maxUncoupled} mm limit`, `lane ${built[i]!.name}`)
  })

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
  const assemble = (bs: Built[]) => {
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
          tooShort.push(new GuidedLanesError("SEGMENT_TOO_SHORT", rb.label, `segment is ${L.toFixed(3)} mm, under the ${lmin.toFixed(3)} mm minimum`, `lane ${bs[li]!.name}, near ${fmt(pts[s]!)}`))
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
    checkClearance(ctx, rb, copper, ordered, !!free)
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
  if (cfg.match !== undefined && cfg.match !== "length" && cfg.match !== "delay") fail("UNKNOWN_BUNDLE", rb, `match is "length" or "delay", not ${JSON.stringify(cfg.match)}`)
  const matchDelay = cfg.match === "delay"
  if (cfg.maxDelaySkew !== undefined && !matchDelay) fail("UNKNOWN_BUNDLE", rb, 'maxDelaySkew only applies with match: "delay"')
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
        fail("UNKNOWN_BUNDLE", rb, (e as Error).message.replace(/^guided-lanes: /, ""))
      }
      if (!(delayLimit! >= 0)) fail("UNKNOWN_BUNDLE", rb, `maxDelaySkew must be zero or more, not ${cfg.maxDelaySkew}`)
    } else if (rb.skewLimit !== undefined) delayLimit = rb.skewLimit * dpm(rb.layer)
    else fail("UNKNOWN_BUNDLE", rb, 'match: "delay" needs maxDelaySkew (a time such as "2ps"), or a maxLengthSkew to take it from')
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
  const busData = rb.kind === "bus" && !rb.single ? (srj.buses ?? []).find((x) => x.busId === rb.label || x.name === rb.label) : undefined
  const matchNames = (busData?.lengthMatchToConnectionNames ?? []).filter((n) => !rb.connections.some((c) => c.name === n))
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
        const bs = withStubs(expand(stubs))
        if (!bs) return false
        try {
          assemble(bs)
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
  const skew = spread(lengths)
  const delaySkew = delays ? spread(delays) : undefined
  if (matchDelay && delaySkew! > delayLimit! + 1e-8)
    fail("DELAY_SKEW_EXCEEDED", rb, `the lanes' delays differ by ${delaySkew!.toFixed(3)} ps, over the ${+delayLimit!.toFixed(4)} ps maxDelaySkew${why()}`)
  if (rb.kind === "bus" && rb.skewLimit !== undefined && skew > rb.skewLimit + 1e-8)
    fail("SKEW_EXCEEDED", rb, `bus skew is ${skew.toFixed(3)} mm, over its ${rb.skewLimit} mm maxLengthSkew${viaLead.some((v) => v > 0) ? ` (as tscircuit's DRC measures it: each via counts ${DRC_VIA_LENGTH} mm)` : ""}${why()}`)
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
              ...(matchNames.length ? { lengthMatchTo: matchNames } : {}),
            },
          }
        : {}),
      ...(matchDelay ? { match: "delay" as const, maxDelaySkew: delayLimit! } : {}),
      ...(delaySkew !== undefined ? { delaySkew } : {}),
      ...(bendSkew.length ? { bendSkew } : {}),
      ...(swapsReport.length ? { swaps: swapsReport } : {}),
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


const sameNetOf = netMatcher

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
/** Earlier traces' lengths by connection; with `vias`, each via counts DRC_VIA_LENGTH, as tscircuit's DRC measures. */
function earlierLengths(srj: SimpleRouteJsonInput, vias = false): Map<string, number> {
  const lengths = new Map<string, number>()
  for (const t of srj.traces ?? []) {
    const wires = t.route.filter((r): r is SrjWire => r.route_type === "wire")
    let L = vias ? t.route.filter((r) => r.route_type === "via").length * DRC_VIA_LENGTH : 0
    for (let i = 1; i < wires.length; i++) L += Math.hypot(wires[i]!.x - wires[i - 1]!.x, wires[i]!.y - wires[i - 1]!.y)
    const name = t.connection_name ?? t.pcb_trace_id
    lengths.set(name, (lengths.get(name) ?? 0) + L)
  }
  return lengths
}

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

/** Connections that share a pad are one net: an earlier phase's copper on a lane's own net may touch it. */
export function netMatcher(srj: SimpleRouteJsonInput) {
  const parent = new Map<string, string>()
  const find = (x: string): string => {
    const q = parent.get(x)
    if (q === undefined || q === x) return x
    const r = find(q)
    parent.set(x, r)
    return r
  }
  for (const o of srj.obstacles) for (const n of o.connectedTo.slice(1)) parent.set(find(n), find(o.connectedTo[0]!))
  // A guard lane (src/guard.ts) is its net.
  const memo = new Map<string, string>()
  const net = (x: string) => {
    let r = memo.get(x)
    if (r === undefined) memo.set(x, (r = find(guardNetOf(x) ?? x)))
    return r
  }
  return (x: string, y: string) => x === y || net(x) === net(y)
}

/**
 * Stage 1's clearance check: every violation, in the order an all-pairs walk finds them (board edge; then
 * by obstacle, then by copper segment; earlier copper; then this bundle's segments pairwise). The first is
 * thrown with the rest in `also`, as SEGMENT_TOO_SHORT does. Candidates come from spatial indexes
 * (src/spatial.ts); each is then measured exactly as before.
 */
function checkClearance(ctx: RouteContext, rb: ResolvedBundle, copper: CopperSeg[], lanes: LanePlan[], freeEnds = false) {
  const found = clearanceViolations(ctx, rb, copper, lanes, freeEnds)
  if (found.length) throw Object.assign(found[0]!, { also: found })
}

/** Every clearance violation of a bundle's copper (see checkClearance), first first; empty when it's clear. */
export function clearanceViolations(ctx: RouteContext, rb: ResolvedBundle, copper: CopperSeg[], lanes: LanePlan[], freeEnds = false): GuidedLanesError[] {
  const { srj } = ctx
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
    const d = edgeClearance(c.a, c.b, c.width, outline)
    if (d < boardEdge - 1e-6)
      flag("OBSTACLE_COLLISION", d < 0 ? `copper leaves the board near ${fmt(c.a)}` : `copper comes within ${d.toFixed(3)} mm of the board edge; needs ${boardEdge} mm`, where(c))
  }
  // Pads, holes and other fixed copper on this layer (the index leaves copper pours out: they're filled
  // after routing and keep their own clearance from everything).
  const obstacles = obstacleIndex(srj)
  const needMax = Math.max(holeClear, rb.rules.viaToPad, rb.clearance)
  const padHits: { i: number; k: number; report: () => void }[] = []
  copper.forEach((c, k) => {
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
              port !== undefined && c.role === "lane" ? { refusal: { kind: "near-pad", pad: port, lane: [c.a, c.b] } } : undefined,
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
  // Wide enough for the fold-back test too, which measures from this segment's edge to the other's centre line.
  copper.forEach((c, i) => {
    for (const k of own.querySegment(c.layer, c.a, c.b, ownReach + c.width)) {
      if (k <= i) continue
      const o = copper[k]!
      if (c.layer !== o.layer) continue
      if (c.connection === o.connection) {
        if (c.role === "extra" || o.role === "extra" || c.role === "via" || o.role === "via" || c.s0 === undefined || o.s0 === undefined) continue
        // Only segments far apart along the lane can fold onto each other; near ones are a jog.
        const [first, second] = c.s0 < o.s0 ? [c, o] : [o, c]
        if (second.s0! - (first.s0! + dist(first.a, first.b)) < 4 * (c.width + rb.clearance)) continue
        const gap = segSegDist(c.a, c.b, o.a, o.b) - c.width
        if (gap < rb.clearance - 1e-6)
          ownHits.push({ i, k, report: () => flag("OBSTACLE_COLLISION", `lane ${c.connection} comes within ${Math.max(0, gap).toFixed(3)} mm of itself; the path folds back too tightly`, where(c)) })
        continue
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
  })
  inOrder(ownHits)
  return out
}

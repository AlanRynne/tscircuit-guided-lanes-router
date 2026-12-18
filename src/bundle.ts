/**
 * The bundle as stage 1 and the phase read it: the shared constants, the types every module passes around
 * (Pad, CopperSeg, ResolvedBundle, RoutedBundle), resolveBundle (pads, width, pitch, rules, impedance widths from a
 * BundleConfig and the routing data), and the small helpers other modules used to import from router.ts.
 */
import { DRC_VIA_LENGTH } from "./measure"
import { type Pt, type RectShape, TAN_22_5, pointInShape, rotate } from "./geometry"
import { GuidedLanesError, type GuidedLanesErrorCode } from "./errors"
import { parseLength, parseSpacing } from "./units"
import { obstacleShapeOf } from "./spatial"
import { boardRules, DRC_DEFAULTS, type BoardRules } from "./rules"
import { type TreePlan } from "./tree"
import { type Stackup } from "./stackup"
import { analyzeImpedance, meetsTarget, parseImpedance, solveImpedance, type ImpedanceResult } from "./impedance"
import { guardConnections, guardNetId, guardNetOf, guardOptions, type GuardOptions } from "./guard"
import { copperLayers } from "./viarow"
import type { BundleConfig, BundleInput, Length, BundleReport, SimpleRouteJsonInput, SrjConnection, SrjPoint, SrjTrace, SrjWire } from "./types"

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
export { DRC_VIA_LENGTH }
/** Each bump adds 2h(√2 − 1) ≈ 0.83·h of length. */
export const BUMP_GAIN = 2 * (Math.SQRT2 - 1)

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
  /** The config stage 1 routed this from (after planning, relaxing, snapping, shoving): what `report.guide` is read from. */
  used?: BundleConfig
  /** Design time (PipelineOptions.candidates): other plans that routed, graded, best first (the runners-up). */
  candidates?: { used: BundleConfig; quality: import("./types").BundleQuality }[]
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

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

export const fmt = (p: Pt) => `(${p.x.toFixed(3)}, ${p.y.toFixed(3)})`
export const fail = (code: GuidedLanesErrorCode, b: { label: string }, detail: string, at?: string, extra?: Pick<GuidedLanesError, "refusal" | "stage1" | "guideEdit" | "lengthen" | "roundPad" | "needUncoupled">): never => {
  throw Object.assign(new GuidedLanesError(code, b.label, detail, at), extra)
}

export const obstacleShape = obstacleShapeOf

export const padHalfExtent = (pad: Pad, e: Pt) => {
  if (!pad.shape) return 0
  if (pad.shape.circle) return Math.min(pad.shape.width, pad.shape.height) / 2
  const l = rotate(e, -(pad.shape.rotation ?? 0))
  return (Math.abs(l.x) * pad.shape.width) / 2 + (Math.abs(l.y) * pad.shape.height) / 2
}

/** How far a ray from the pad's centre along unit e runs inside the pad (the support extent overstates it off-axis). */
export const padRayExit = (pad: Pad, e: Pt) => {
  if (!pad.shape) return 0
  if (pad.shape.circle) return Math.min(pad.shape.width, pad.shape.height) / 2
  const l = rotate(e, -(pad.shape.rotation ?? 0))
  const tx = Math.abs(l.x) > 1e-12 ? pad.shape.width / 2 / Math.abs(l.x) : Infinity
  const ty = Math.abs(l.y) > 1e-12 ? pad.shape.height / 2 / Math.abs(l.y) : Infinity
  return Math.min(tx, ty)
}

export const centroid = (pts: Pt[]): Pt => ({
  x: pts.reduce((s, p) => s + p.x, 0) / pts.length,
  y: pts.reduce((s, p) => s + p.y, 0) / pts.length,
})

/* ------------------------------------------------------------------ */
/* Step 1: read the problem                                            */
/* ------------------------------------------------------------------ */

export const bundleLabel = (cfg: BundleConfig, index: number): string => {
  const base = cfg.bus ?? cfg.trace ?? (cfg.pair !== undefined ? `pair ${cfg.pair}` : `bundle ${index}`)
  return cfg.part !== undefined ? `${base}/${cfg.part}` : base
}

/** Reject config that would otherwise surface as a TypeError, a NaN-driven hang or a bare Error. */
function validateConfig(cfg: BundleConfig, b: { label: string }) {
  const bad = (detail: string): never => fail("CONFIG_INVALID", b, detail)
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
  if (cfg.taper !== undefined && cfg.taper !== false && !(Number.isInteger(cfg.taper) && cfg.taper >= 0))
    bad("taper must be false or a whole number of taps per jog (0 or more)")
  if (cfg.around !== undefined && typeof cfg.around !== "boolean" && cfg.around !== "split") bad(`around must be true, false or "split", got ${JSON.stringify(cfg.around)}`)
  if (cfg.tee !== undefined && typeof cfg.tee !== "boolean" && cfg.tee !== "start" && cfg.tee !== "end") bad('tee must be true, false, "start" or "end"')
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
  if (t.comb !== undefined && typeof t.comb !== "boolean") bad(`tree.comb must be true or false, got ${JSON.stringify(t.comb)}`)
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
  if (cfg.bus !== undefined && cfg.pair !== undefined) fail("CONFIG_INVALID", b, "a bundle names both a bus and a pair")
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
    if (cfg.bus !== undefined || cfg.pair !== undefined) fail("CONFIG_INVALID", b, "a bundle names a trace and a bus or pair; a single net is its own bundle")
    if (typeof cfg.trace !== "string" || !cfg.trace) fail("CONFIG_INVALID", b, "trace must be a connection or trace name")
    if (cfg.layers) fail("CONFIG_INVALID", b, "layers (a bundle split across two layers) is for buses; a single net runs on one layer at a time")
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
  if (isPair && cfg.layers) fail("CONFIG_INVALID", b, "layers (a bundle split across two layers) is for buses; a pair runs on one layer")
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
    const members = cfg.lines ?? bus.connectionNames
    const stray = members.find((n) => !bus!.connectionNames.includes(n))
    if (stray !== undefined) fail("UNKNOWN_BUNDLE", b, `connection ${stray} isn't in bus ${bus.busId}`)
    const connections = pickConns(members)
    checkMembers(members, 1)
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
      label: cfg.part !== undefined ? `${cfg.bus ?? bus.busId}/${cfg.part}` : (cfg.bus ?? bus.busId),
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

export function padsOf(srj: SimpleRouteJsonInput, conn: SrjConnection, rb: ResolvedBundle, entry: "direct" | "fanout" | "taps", checkLayer = true): Pad[] {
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
export const isFanoutExit = (pad: Pad) => !pad.point.pcb_port_id

/** A pad as the designer knows it: "J1.pin3" (or "pin3" when the routing data has no part name), else its port id. */
export function pinLabel(srj: SimpleRouteJsonInput, pad: Pad): string {
  const id = pad.point.pcb_port_id ?? pad.point.pointId
  const m = id ? srj.obstacles.find((o) => o.circuitJsonMetadata?.pcb_port_id === id)?.circuitJsonMetadata : undefined
  if (!m?.source_port_name) return pad.label
  return m.source_component_name ? `${m.source_component_name}.${m.source_port_name}` : m.source_port_name
}

/* ------------------------------------------------------------------ */
/* Step 2: clean the path                                              */
/* ------------------------------------------------------------------ */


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

/** A config's bundle as the router takes it: `path: "auto"` becomes `autoPath`. */
export function bundleFromInput(b: BundleInput | BundleConfig): BundleConfig {
  let out = b as BundleInput
  // Vias by connection name (as report.guides gives a planned tree's back): each line's planned via.
  if (out.vias && typeof out.vias === "object" && !Array.isArray(out.vias)) {
    const { vias, ...rest } = out
    out = { ...rest, vias: [], plannedVias: { ...(vias as Record<string, Pt>), ...(rest.plannedVias ?? {}) } }
  }
  if (out.path !== "auto") return out as BundleConfig
  const { path: _auto, ...rest } = out
  return { ...(rest as BundleConfig), autoPath: true }
}

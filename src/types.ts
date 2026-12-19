import type { Pt } from "./geometry"
import type { Stackup, StackupInput } from "./stackup"

/* ---- The subset of tscircuit's SimpleRouteJson this package reads (checked against @tscircuit/core in tests). ---- */

export interface SrjPoint {
  x: number
  y: number
  layer: string
  pointId?: string
  pcb_port_id?: string
  port_selector?: string
}

export interface SrjConnection {
  name: string
  source_trace_id?: string
  nominalTraceWidth?: number
  width?: number
  pointsToConnect: SrjPoint[]
  /** The net the connection belongs to, as obstacles name it in `connectedTo` (tscircuit sets it). */
  netConnectionName?: string
}

export interface SrjObstacle {
  obstacleId?: string
  type: "rect"
  shape?: "circle"
  layers: string[]
  center: Pt
  width: number
  height: number
  ccwRotationDegrees?: number
  connectedTo: string[]
  isCopperPour?: boolean
  isNonPlatedHole?: boolean
  /** The keepout tscircuit puts over a fanout region once it is routed; its exits lie on its edge. */
  isFanoutSourceKeepout?: boolean
  circuitJsonMetadata?: {
    pcb_port_id?: string
    pcb_smtpad_id?: string
    pcb_plated_hole_id?: string
    /** The pad's port name, e.g. "pin3" (tscircuit sets it). */
    source_port_name?: string
    /** The pad's part name, e.g. "J1", when tscircuit sends it. */
    source_component_name?: string
  }
}

export interface SrjBus {
  busId: string
  name?: string
  connectionNames: string[]
  maxLengthSkew?: number
  traceWidth?: number
  allowedLayers?: string[]
  preferredLayer?: string
  preferredLayers?: string[]
  /** Pad-to-pad planar length bounds per member, from minLength/maxLength/targetLength ± lengthTolerance (core resolves them). */
  minLength?: number
  maxLength?: number
  /** Connections outside the bus that its maxLengthSkew also covers (`lengthMatchTo`). */
  lengthMatchToConnectionNames?: string[]
}

export interface SrjDifferentialPair {
  /** [positive, negative] */
  connectionNames: [string, string]
  lengthTolerance: number
  traceGap?: number
  maxUncoupledLength?: number
  name?: string
}

export interface SrjWire {
  route_type: "wire"
  x: number
  y: number
  width: number
  layer: string
}

export interface SrjTrace {
  type: "pcb_trace"
  pcb_trace_id: string
  connection_name?: string
  /** The connection's source trace; core then credits the copper to it rather than to the pads it touches. */
  source_trace_id?: string
  /** Point ids the trace ends on; a fanout trace names its exit (`pcb_breakout_point_*`). */
  connectsTo?: string[]
  /**
   * Fixed copper: tscircuit's default autorouter (core 0.0.2536, Pipeline9) routes round it and never reroutes it.
   * Core sets it on `pcbPath` traces and on bus-lanes/dogbone output; our phase sets it on its own copper (`freeze`).
   */
  isFixed?: boolean
  route: Array<SrjWire | { route_type: string; [k: string]: unknown }>
}

export interface SimpleRouteJsonInput {
  layerCount: number
  minTraceWidth: number
  nominalTraceWidth?: number
  defaultObstacleMargin?: number
  minTraceToPadEdgeClearance?: number
  minTraceToHoleEdgeClearance?: number
  minViaEdgeToPadEdgeClearance?: number
  minViaHoleEdgeToViaHoleEdgeClearance?: number
  minPadEdgeToPadEdgeClearance?: number
  minBoardEdgeClearance?: number
  minViaPadDiameter?: number
  minViaDiameter?: number
  minViaHoleDiameter?: number
  allowViaInPad?: boolean
  /** The board outline; tscircuit omits it when the board is a rectangle equal to `bounds`. */
  outline?: Pt[]
  obstacles: SrjObstacle[]
  connections: SrjConnection[]
  bounds: { minX: number; maxX: number; minY: number; maxY: number }
  traces?: SrjTrace[]
  buses?: SrjBus[]
  differentialPairs?: SrjDifferentialPair[]
}

/* ---- Package config ---- */

/** `farRow` on a bundle: how a two-row part's far row is reached. */
export interface FarRowConfig {
  /**
   * Where a far-row lane comes back up. "inside" (default): between the two rows, entering its pad from the
   * inner end; vias stagger in columns when one column doesn't fit the pitch. "outside": behind the far row,
   * entering its pad from the outer end; works whatever the gap between the rows, but needs board behind it.
   */
  escape?: "inside" | "outside"
  /** The layer the far row's lanes dip to. Default: the board's other outer layer (bottom when the bundle is on top). */
  layer?: string
  /** Via-to-pad gap, edge to edge. Default the board's via-to-pad clearance; raise it for a wider solder-mask dam. */
  viaToPad?: Length
  /** Escape via size. Default the bundle's vias (the board's smallest unless `viaDiameter` asks for larger). */
  viaDiameter?: Length
  viaHoleDiameter?: Length
}

export type Length = number | string

/**
 * A guide vertex. `layer` (Phase 3) changes the bundle's copper layer at this vertex: the layer holds from
 * here until the next vertex that names another, and the bundle's `layer` is its first segment's. Where the
 * layer changes, every lane drops through a via, in a via row centred on the vertex (src/viarow.ts); the
 * vertex must sit on a straight of the path.
 */
export type GuidedPt = Pt & { layer?: string }

/** Lane swaps: where the swap blocks go and which layer lanes cross under on. */
export interface SwapOptions {
  /**
   * "early" (default): every line of the tree sorts its lanes as soon as they have all joined, on its first
   * straight with room, so swaps happen near the leaves where the bundle is narrow, and a joining line only
   * needs one merge section. A line with no room passes its lanes on unsorted and its parent sorts them. On a
   * bus without taps, that is the first straight with room from the start.
   * "late": one block on the trunk, as near the far end as it fits.
   */
  place?: "early" | "late"
  /** The copper layer lanes cross under on. Default: the outer layer the bundle isn't on. */
  layer?: string
}

export interface BundleConfig {
  /**
   * A single guided net (Phase 4 S): one connection, routed as a bundle of one line along the guide with the
   * same rules, planners and relaxing as a bus (a clock, a reset, a power net with `tree.mergeNets`). Matched
   * against the connection's name in the routing data (`source_trace_7`), its trace id, or, with `circuit` in
   * the config, the `<trace name>`. Its width is the trace's own (`<trace thickness>`), else the board's.
   * Not with `bus` or `pair`.
   */
  trace?: string
  /** Internal: the bus's saved routes, replayed because its key matched (see src/saved.ts and `saved` in the config). */
  replay?: import("./saved").SavedBus
  /** Internal: why the bus's saved routes weren't replayed. */
  savedMiss?: import("./saved").SavedMiss
  /** Bus to guide, matched against the bus ID (its JSX `name`). Defaults to the only bus in the phase. */
  bus?: string
  /**
   * Differential pair to guide. The routing data carries no pair names, so a string only matches
   * when tscircuit starts sending one, or when the phase holds a single pair. A number is the
   * pair's index in the phase. Defaults to the only pair in the phase.
   */
  pair?: string | number
  /**
   * Centerline in absolute board mm. Defaults to a straight line between the two pad-group centres. A vertex
   * may carry `layer` to change the bundle's layer there, through a via row (see GuidedPt).
   *
   * In a config (`BundleInput`), `"auto"` plans the guide instead (src/autopath.ts): direct entry at both
   * ends, no tree. The planned guide is in the report (`autoPath`), ready to edit.
   */
  path?: GuidedPt[]
  /** @internal Set for `path: "auto"`: the guide is planned when the bundle is routed. */
  autoPath?: boolean
  /**
   * @internal Set by `path: "auto"` when it also tries leaving a chip's pads inward: pads leave along their long
   * axis towards the path even when that points into their own chip (no outward flip, src/router.ts padCrowd).
   */
  inwardExits?: boolean
  /**
   * Buses with a direct guide: what to do when the bus doesn't fit its guide, or can't be routed. `true`
   * (default): the router tries, cheapest first by planned copper, taking the whole bus round what is in the way
   * (a jog in the guide where the fit check finds room) and forking it round it (the lanes split in order, part
   * on each side, and join again past it; with `path: "auto"`, also when no corridor holds the whole bus but its lanes
   * fit either side of a small island, brief D-042). Either is reported as a warning (`AROUND_DETOUR`, `AROUND_FORK`) whose
   * fix is the guide it was routed on. `"split"`: also, when the bus still can't be routed, split it into 2 and
   * then 3 sub-buses of neighbouring lanes (or, with `path: "auto"`, one per group of pads at its ends): opt-in,
   * since sub-buses are slow and add vias. `false`: refuse as drawn.
   */
  around?: boolean | "split"
  /**
   * Route this bus before these buses (their names) when they are in the same phase: by default the costliest bus
   * routes first and the rest plan round it, which can box in a small bus whose pins sit inside a wide bus's way.
   * The fix loop offers it, with `together`, when another bus's copper is in this bus's way (brief D-031). Saved
   * routes still replay first: they can't move.
   */
  before?: string[]
  /**
   * A bus routed as parts (a fork or split round an obstacle, src/around.ts), as `report.guides` gives it back:
   * each part carries its connections (in lane order) and its own guide, and is routed as its own bundle with no
   * `around` of its own. The bus stays one entry, so it stays one match group. Not with `path: "auto"`, a tree or
   * `layers`; `path` and `layer` on the bus itself are ignored.
   */
  parts?: BundlePart[]
  /** @internal A part of a bus (src/around.ts): only these of the bus's connections. */
  lines?: string[]
  /**
   * @internal A part of a bus (src/solver.ts): its siblings' connections, already routed in this phase, whose
   * lengths this part's length rules count as fixed, so a forked bus is matched as one group.
   */
  matchWith?: string[]
  /** @internal A part's name, after the bus's in its label (`H/1`). */
  part?: string
  layer?: string
  /**
   * Buses only (direct or fanout entry, no tree): route the bus on two layers along the one guide, half of
   * its lanes on each, so it takes half the width (broadside). Both halves keep the bundle's pitch and are
   * centred on the guide. Near each end the lanes run at full width as usual; the half on the far layer
   * changes layer there in a via row, then each half shifts onto the guide with one 45° jog. A lane whose
   * pad is on its own layer (a through-hole pin) needs no via. `layer` (if set) must be `layers[0]`.
   */
  layers?: [string, string]
  /**
   * With `layers`: which lanes run on which layer. "halves" (default, the only one so far): the first half
   * of the lanes in lane order (the larger half, when the count is odd) on `layers[0]`, the rest on
   * `layers[1]`. Each half shifts as a block, so every lane keeps its exact pitch through the shift.
   */
  split?: "halves"
  /**
   * Buses only (direct entry, one guide, no tree): the far end is a part with two rows of pads too tight to
   * pass a trace between (a dual-row connector). The near row's lanes go straight in. The far row's lanes run
   * beside them on the bundle's layer until just before the part, drop to `layer` in a via row, slide under
   * the near row and come back up through a via next to their own pad. See src/dualrow.ts.
   * `true` takes every default.
   */
  farRow?: true | FarRowConfig
  /** Buses only: longest stretch a lane may run outside the bundle at each end. Default 5 mm. Left unset, the guides planner retries wider (14, 20, 30 mm) on TREE_NO_ROUTE before falling back to search; set explicitly, it is never widened. */
  maxUncoupled?: Length
  /** "auto", or the expected lane order as connection names; checked against the pads. */
  order?: "auto" | string[]
  /**
   * Lane swaps (custom pin mappings): when the far end is wired in another order than the lanes arrive in,
   * the lanes swap places on the way, crossing under on another layer in swap blocks (src/swap.ts). On by
   * default (`"auto"`); `"off"` refuses the order with LANE_ORDER_MISMATCH, as before. A pair whose P and N
   * land the other way round crosses over once (two vias, nearest the far end unless `place: "early"`; `"off"`
   * gives PAIR_POLARITY_SWAP). Not for split bundles or guard lanes yet. See SwapOptions.
   */
  swaps?: "auto" | "off" | SwapOptions
  /**
   * Length of the centerline's cut at each corner over 45° (a 90° bend becomes two 45° turns; with
   * `geometry: "any-angle"`, a turn of θ becomes two of θ/2). Default 0.83·d_max + L_min.
   */
  cornerLength?: Length
  /**
   * Directions the path may run in. "45" (default): multiples of 45°. "any-angle": any direction; a
   * turn may still be at most 90°. Lanes are exact offsets either way, so pitch stays exact.
   */
  geometry?: "45" | "any-angle"
  /**
   * How corners are drawn. "chamfer" (default): cut, as `cornerLength` says. "arc": every corner of the
   * path becomes concentric arcs (one per lane), emitted as short straight chords, since Circuit JSON
   * traces have no arcs. Arc chords are exempt from the minimum segment length. Branch corners and the
   * corners where a branch merges stay cut.
   */
  corners?: "chamfer" | "arc"
  /** `corners: "arc"`: the centerline's radius. Default d_max + max(3·width, L_min), so the innermost lane's radius is max(3·width, L_min). */
  cornerRadius?: Length
  /** `corners: "arc"`: the most any lane's chords may stray from its true arc. Default 0.01 mm. */
  maxChordError?: Length
  /**
   * Buses only: guard lanes of a named net (GND) inside the bundle, at its pitch: beside the outermost lanes
   * (`edges`, default on) and/or after every `every` lanes. Each guard is routed as a lane, from a pad of its net
   * at the start to one at the far end (the pad between the lanes either side of its slot, or beyond the
   * outermost); `stitch` adds stitching vias along it. See src/guard.ts.
   */
  guardLanes?: GuardLanesConfig
  /** Set from the circuit when `guardLanes.net` is a net name: its id in the routing data. Not for direct use. */
  guardNetId?: string
  /**
   * "direct": pads are left along their long axis. "fanout": start from the points as given.
   * "taps": the start pads may be spread along the path (a key matrix's columns and rows); each
   * leaves its pad square to the path and joins its lane with one 45° jog, beside the pad.
   */
  entry?: "direct" | "fanout" | "taps"
  /**
   * Taps only: via positions. A start pad with a via runs to it on `viaLayer`, changes layer there,
   * and joins its lane from the via. An entry may be a chain of vias: the runs alternate layers,
   * ending on `viaLayer` into the last via (e.g. an SMD pad on top → via → bottom → via → top).
   * Each via or chain belongs to the start pad nearest its first via.
   * "auto": the router places them. A line gets one via when its pad isn't on the bundle layer, or
   * when all of its net's existing copper runs on the other layer; the via sits on its square exit
   * line just outside the bundle, so auto vias line up along the bundle's edge.
   * "far": every start pad runs square across the bundle on `viaLayer` (over its lanes) to a via just past
   * its far edge, and joins from there. Joining from the far side mirrors the tap order, so a tap row that
   * would otherwise reach the far end reversed (a QFP corner into a connector) needs no lane swaps.
   */
  vias?: (Pt | Pt[])[] | "auto" | "far"
  /**
   * Taps only: waypoints a start pad's lane follows on the bundle layer before it joins, e.g. out of
   * a row and up the side of a keyboard. The last waypoint is where the lane leaves square to the
   * path. 90° corners are cut to 45°. Each list belongs to the start pad nearest its first point;
   * or give them by connection name.
   */
  approach?: Pt[][] | Record<string, Pt[]>
  /**
   * Taps only: tapered taps. Beside a row of taps, lanes run close to the pads instead of keeping their final
   * slot along the whole row: before a group of taps joins, the lanes already running on that side shift out
   * by the group's width with one 45° jog, so the bundle widens as lines join. A number is the group size
   * (taps per jog): 1 jogs before every tap, 3 (the default) before every third. `false` (or 0) keeps every
   * lane in its final slot from its tap on, as before. A jog that doesn't fit (a tap, a bend or a merging
   * branch too near) is left out, so those lanes keep their slots there; if the tapered lanes still fail a
   * check, the bundle is routed untapered. Not with vias, approach waypoints, layer changes, lane swaps,
   * guard lanes or pairs (those bundles route untapered).
   */
  taper?: number | false
  /**
   * T ends. At an end where the lines leave a row of pads square to the path (a header column, a connector)
   * and the row is wider than the bundle, join it like a T instead of a V fan: the pads nearest the path run
   * straight in as the bundle's middle lanes, the others leave their pads, run along the row close to it
   * (tapered: each arm is only as wide as the lanes it carries) and turn into the bundle beside the middle.
   * `true` tries both ends, `"start"` or `"end"` one. The path's end point must sit at least 0.6 mm (two
   * corner cuts) past the pads' copper, with straight room after it for the arms to turn in. An end that
   * can't take a T keeps its usual stubs, and `report.tee` says why; if a T fails a later check, the bundle
   * is routed without it (`report.tee.fallback`). Not at a taps start, nor with pairs, swaps, guard lanes,
   * split bundles, layer changes or fanout exits.
   */
  tee?: boolean | "start" | "end"
  /**
   * Taps only: more paths, making the guide a tree. Each branch ends on the trunk or on another
   * branch (on a straight, at 90° or less); lines tap into whichever straight of the tree is nearest,
   * and a branch's lanes merge into its parent as one group, at exact pitch. A branch point may carry
   * `layer` (as on `path`): the branch's lanes change layer there through a via row. A branch starts on its
   * first point's layer (or, naming none, on its parent's layer at the merge) and must arrive on its parent's
   * layer. Taps join on the layer their line runs on where they join; rows may sit before taps.
   */
  branches?: GuidedPt[][]
  /**
   * Taps only. "auto" (or options): the router finds the tree itself. `path` and `branches` become
   * guides, cheaper to follow but not binding; the bundle still ends at the path's last point, arriving
   * along its last straight (which must be horizontal or vertical).
   */
  tree?: "auto" | TreeOptions
  /**
   * Taps only: where each line taps the path, by connection name. The tap goes on the straight through
   * this point instead of the nearest one. Set by `tree: "auto"`.
   */
  tapPoints?: Record<string, Pt>
  /** Set by `tree: "auto"` with `vias: "auto"`: the via each line starts from, by connection name. Not for direct use. */
  plannedVias?: Record<string, Pt>
  /** Layer of the run into the last via. Default: the other outer layer. */
  viaLayer?: string
  /** Via pad diameter. Default: the board's smallest via pad (`minViaPadDiameter`); a smaller value is refused. */
  viaDiameter?: Length
  /** Via hole diameter. Default: the board's smallest via hole (`minViaHoleDiameter`); a smaller value is refused. */
  viaHoleDiameter?: Length

  /*
   * Stopgaps for routing data that doesn't carry a value. Where tscircuit has one (on the <board>, <bus>,
   * <differentialpair>, <trace>, or a <GuidedBus>/<GuidedPair>), it is used, and a different value here is
   * refused with CONFIG_CONFLICT: the router never drifts from what tscircuit and its DRC use.
   */
  pcbTraceWidth?: Length
  /** Bus centre-to-centre pitch, a length or a width multiple such as "3w". Default "3w". Prefer `<GuidedBus pcbTraceSpacing>`. */
  pcbTraceSpacing?: Length
  /** Edge-to-edge clearance to other nets' copper. tscircuit's is the board's `minTraceToPadEdgeClearance`. */
  clearance?: Length
  pcbTraceGap?: Length
  maxLengthSkew?: Length
  maxUncoupledLength?: Length
  /**
   * Stub tuning (default on): when the lanes as routed break a length rule (maxLengthSkew, lengthMatchTo,
   * min/max/target length), lengthen the short ones with meanders in their stubs, within maxUncoupled.
   * `false` leaves the lanes as routed, so the rule fails as SKEW_EXCEEDED or LENGTH_OUT_OF_BOUNDS.
   *
   * A bus can also have a tuning zone (`{ at }`, see TuneZoneConfig): what the stubs can't absorb, the zone
   * takes: the bus fans out to a wider pitch on one straight, the short lanes meander, and it closes back to
   * its exact pitch. Stub tuning still runs first.
   */
  tune?: boolean | TuneZoneConfig
  /**
   * What the bundle's lanes are matched by (Phase 4 R). `"length"` (default): planar length, as tscircuit's
   * DRC measures it. `"delay"`: propagation delay, each segment's length times its layer's delay per mm
   * (from the stackup's Dk) plus via barrels, so a lane that runs further on a slow inner layer counts as
   * longer. Needs a stackup with Dk. Tuning then aims at `maxDelaySkew`; tscircuit's planar checks
   * (maxLengthSkew, min/max length) still run.
   */
  match?: "length" | "delay"
  /**
   * With `match: "delay"`: the most the lanes' delays may differ, a time ("2ps", "0.002ns"; a bare number is
   * ps). tscircuit has no delay rules, so this is ours. Unset: the bundle's maxLengthSkew at its own layer's
   * delay per mm.
   */
  maxDelaySkew?: number | string

  /**
   * After stage 1 routes the bundle, pull its guide taut and smooth (same side of every obstacle), route
   * again on the relaxed guide, and keep that only if it routes cleanly and its total length and bends
   * don't rise; otherwise back off towards stage 1's route, and in the end keep stage 1's. Overrides the
   * phase's `relax`. Default on (see GuidedLanesConfig.relax); `false` keeps the drawn guide's shape.
   */
  relax?: RelaxConfig
  /**
   * Direct entry on a drawn guide: when the only refusal is a jog under the minimum segment (the guide's end a
   * hair off its pads, or a lane pitch a little off the pad pitch), shift that end's last straight sideways by
   * the jog and route again (a few tries at most). The report's `snapped` says how far each end moved.
   * Default on; `false` refuses instead.
   */
  snap?: boolean
  /**
   * Taps only: when lanes on the trunk are refused beside pads that sit inside the band (keys just off a trunk
   * drawn through their columns), slide the trunk sideways as little as clears them, back onto the drawn line by
   * one 45° jog past the last of them, and route again. The report's `slid` says by how much; the returned guide
   * is the moved one. Default on; `false` refuses instead.
   */
  slide?: boolean
  /** Set from a `<GuidedBus>` or `<GuidedPair>` of the same name. Not for direct use. */
  declared?: DeclaredRules
  /** Set from the circuit when `trace` names a `<trace name>`: the connection it is. Not for direct use. */
  traceConnection?: string
  /** Set from the circuit when a pair is named and the phase holds several: its index. Not for direct use. */
  pairIndex?: number
  /** The phase's stackup (tscircuit's, else the config's), set by the router for impedance targets. Not for direct use. */
  resolvedStackup?: Stackup
}

export interface GuardLanesConfig {
  /** The guard net: its name (needs `circuit` in the config, as the routing data carries only ids) or its id (`source_net_0`). */
  net: string
  /** A guard after every this many lanes, counted in lane order. Default: none inside the bundle. */
  every?: number
  /** Guards beside the outermost lanes. Default true. */
  edges?: boolean
  /** Stitching vias along each guard, aimed this far apart (e.g. "5mm"), sized and spaced by the board's via rules. Default: none. */
  stitch?: Length
}

/** The phase's crosstalk budget between bundles (`maxParallel`). */
export interface CrosstalkConfig {
  /** Longest run two lanes of different bundles may run side by side within `spacing`. */
  length: Length
  /** Edge-to-edge gap at or under which two lanes count as running side by side. */
  spacing: Length
  /** Refuse the route (CROSSTALK_EXCEEDED) instead of warning in the report. Default false. */
  strict?: boolean
}

export interface CrosstalkReport {
  length: number
  spacing: number
  strict: boolean
  pass: boolean
  /** Lane pairs over the budget: their parallel length within `spacing`, closest gap, and a point on the run. */
  over: { a: string; b: string; bundles: [string, string]; length: number; minGap: number; at: Pt }[]
}

export interface GuardReport {
  /** The guard's net (as the routing data names it) and its pads. */
  net: string
  from: string
  to: string
  /** Where it sits in the lane order (index 0 rightmost, as `order`). */
  slot: number
  length: number
  /** Stitching vias placed, and the longest stretch of the guard left without one (mm). */
  vias: Pt[]
  longestGap?: number
}

/** The props a `<GuidedBus>` or `<GuidedPair>` declares that tscircuit doesn't send to a routing phase. */
/**
 * A bus tuning zone (src/meander.ts). Only a broken length rule (maxLengthSkew, lengthMatchTo, min/max/target
 * length) puts one in, after stub tuning; lanes outside it keep their exact pitch.
 */
export interface TuneZoneConfig {
  /** A point on (or near) a straight of the guide, where the zone is centred; or "auto": the longest straight every lane runs along. */
  at: Pt | "auto"
  /** The zone's length along the guide, fan-out and fan-in included. Default: as short as its meanders allow. */
  length?: Length
  /** Highest a meander may rise from its lane. Default 6 × (width + clearance), at most 2 mm; lower heights are tried when they make a shorter or narrower zone. */
  amplitude?: Length
  /** Least centre-to-centre distance between a lane's own loops. Default the larger of width + clearance and the minimum segment. */
  spacing?: Length
}

export interface DeclaredRules {
  kind: "bus" | "pair"
  name: string
  /** Bus lane pitch (centre to centre), a length or a width multiple ("3w"). */
  pcbTraceSpacing?: Length
  /** Least centre-to-centre spacing to traces outside the bundle, a length or a width multiple ("4w", of the wider trace). */
  pcbSpacingToOtherSignals?: Length
  /** Bus single-ended impedance target, as written ("50ohm", "50±5ohm", 50). Width comes from the stackup (see BundleImpedanceReport). */
  targetImpedance?: number | string
  /** Pair differential impedance target, as written. Width and gap come from the stackup (see BundleImpedanceReport). */
  targetDifferentialImpedance?: number | string
  /** Pairs: length bounds as written (tscircuit doesn't send a pair's to the phase). Plain lengths only. */
  minLength?: number | string
  maxLength?: number | string
  targetLength?: number | string
  lengthTolerance?: number | string
  /** Pairs: the trace names (or port selectors) as written on the pair. */
  positiveConnection?: string
  negativeConnection?: string
}

/** `true` relaxes with the defaults; `false` (or unset) leaves stage 1's route as it is. */
export type RelaxConfig = boolean | RelaxOptions

export interface RelaxOptions {
  /** How hard the relaxed guide is pulled back to the drawn one: 0 is free (taut), higher stays nearer. Default 0. */
  guideStiffness?: number
  /** "45" snaps the relaxed guide back to 45° runs; "any-angle" keeps its angles, and the recheck routes it with `geometry: "any-angle"`. Default: the bundle's own `geometry` ("45" unless set). */
  geometry?: "45" | "any-angle"
  /** Iteration cap for the relaxer. Default 200. */
  maxIterations?: number
}

export interface TreeOptions {
  /**
   * Guides planner only: a connection with a `netConnectionName` also takes every other pad of that net
   * on the bundle's layer as one of its own pads, so a net with many pads (GND, power) is one lane that
   * taps at the pad nearest a guide, with the rest joined by short same-net stubs, at the lane's width (the
   * trace's own for a single net, `trace`). Supported since Phase 4 S. With mergeNets the guides planner never
   * falls back to the search planner (which has no joins); `planner: "search"` or `vias: "auto"` is refused.
   * Default false.
   */
  mergeNets?: boolean
  /**
   * 0–1. How much cheaper a shared run is: n lines together cost n^(1 − merge) times one line.
   * 0 is plain shortest paths; 1 is one tree of least total length. Default 0.5.
   */
  merge?: number
  /** Cost of a run along a guide, per mm, relative to anywhere else. Default 0.5. */
  guideWeight?: number
  /**
   * Try harder for short, direct connections: build the tree from several starting orders (farthest
   * lines first, nearest first, nearest a guide first, and, with free pins, two seeded shuffles) and
   * keep the cheapest, and reroute each in the reverse order it was built. The result is still deterministic. Default
   * true; false for the quicker single build (farthest first).
   */
  thorough?: boolean
  /** Cost of a bend, in mm of run. Default 2 mm. */
  bendCost?: Length
  /** vias: "auto": what a line's via costs the planner, in mm of run. Default 3 mm. */
  viaCost?: Length
  /** Planning grid spacing. Pads, guide vertices and the end always sit on grid lines. Default 0.5 mm. */
  gridStep?: Length
  /** Rip-up-and-reroute rounds. Default 4. */
  rounds?: number
  /**
   * "fixed" (default): the end pads' order is the circuit's; the planner only builds trees that
   * deliver the lines in that order. "free": the tree picks the order (`planBundle` reports it), for
   * choosing pins; routing still checks it against the pads.
   */
  pins?: "fixed" | "free"
  /**
   * "search" (default): grow the tree over a grid, guides only make runs along them cheaper.
   * "guides": the path and branches are the tree. Each line taps the nearest straight it can reach
   * square; arms nothing taps are dropped; lanes sort leaves-up (each arm by its taps, a branch
   * joining as one block), and corners are sized by the lanes each part carries. No search.
   */
  planner?: "search" | "guides"
  /**
   * Before searching a grid, try the comb: the drawn path as the trunk and one straight branch per group of
   * pads it can't reach, square to the trunk and beside the group, the way a tree is drawn by hand. The
   * first comb stage 1 accepts is the tree; otherwise the search runs as before. Not with `vias: "auto"`,
   * `layers` or `mergeNets`. Default true; false for the grid search alone.
   */
  comb?: boolean
  /**
   * Search planner: "45" lets runs go diagonally as well as horizontally and vertically (turns of 45°
   * and 90°, merges at 45° or square), which shortens the staircases staggered layouts otherwise get.
   * Pad exits and taps stay square. "square" (default): horizontal and vertical runs only. "45" plans
   * the same trees on square-grid boards (DIRECT, MATRIX) but takes 2–3× as long, so it is opt-in.
   */
  runs?: "square" | "45"
  /**
   * Search planner: branch rip-up rounds. Each takes out every line of one branch (with the branches
   * on it) and reroutes them together, farthest first, and keeps the result only if the tree is
   * cheaper: that moves a shared climb as a whole, which rerouting one line at a time can't. Default 0: it costs about three times the planning time
   * and, on the boards measured so far, the extra starting orders (`thorough`) found trees as cheap.
   */
  branchRounds?: number
  /**
   * Layers the tree may use (Phase 3). Search planner: the grid gets a layer dimension and a run may change
   * layer through a via row (one via per line it carries), costing `viaCost` plus the via barrel's length per
   * line when the stackup is known; rows stay off pads and clear of other nets' copper on every layer. Pads
   * leave on their own layer. The plan's path and branch vertices carry `layer`. Guides planner: a line taps
   * the nearest straight on its pad's layer, else one on another layer through a via (`viaCost` more).
   * "all": every copper layer of the board. Default: the bundle's layer only (single-layer planning, as before).
   */
  layers?: "all" | string[]
}

/** One part of a bus routed in parts (`BundleConfig.parts`). */
export interface BundlePart {
  /** The part's connections, by name, in lane order. */
  lines: string[]
  /** The part's guide. */
  path: GuidedPt[]
  /** The part's layer, when it isn't the bus's. */
  layer?: string
}

/** A bundle as a config gives it: `path` may be `"auto"` (plan the guide, src/autopath.ts). */
export type BundleInput = Omit<BundleConfig, "path" | "autoPath" | "vias"> & {
  path?: GuidedPt[] | "auto"
  /**
   * As BundleConfig.vias, or by connection name: the via each tap line starts from (how `report.guides` gives a
   * planned tree's vias back).
   */
  vias?: BundleConfig["vias"] | Record<string, Pt>
}

/** How guide quality is graded (src/quality.ts, D-021). */
export interface QualityOptions {
  /**
   * Count copper on a chip's pad layer over its own body (beyond 2 mm of the bundle's own pads) against `courtesy`:
   * that is where the chip's other pins need room to escape. Default true. Running under the chip on the other
   * layer is never counted here (`dip` grades it).
   */
  overChip?: boolean
}

export interface GuidedLanesConfig {
  bundles: BundleInput[]
  /** How guide quality is graded (`report.bundles[i].quality`). */
  quality?: QualityOptions
  /**
   * Design time (D-025): for each `path: "auto"` bus, also route up to this many other plans and report those that
   * pass, graded, as `report.bundles[i].candidates` (the lanes file's `candidates`). Costs a route per plan.
   * Default 0; `guided-lanes check` asks for 2.
   */
  candidates?: number
  /**
   * What to do with a connection in the phase that belongs to no bundle (a power net, a reset line).
   * "error" (default): refuse the run with UNGUIDED_CONNECTION. "pass": route the bundles, then hand
   * the rest to tscircuit's default autorouter in the same phase, with the lanes as fixed copper.
   * tscircuit gives a phase's connections to no later phase, so this follow-up runs inside ours, as
   * core runs its default router straight after its own fanout phase.
   */
  unguided?: "error" | "pass"
  /**
   * Later phases keep this phase's copper as routed (default true, D-044). Each trace goes out marked `isFixed`, as
   * core marks `pcbPath` traces and its own bus-lanes output, so a later default-autorouter phase routes round the
   * lanes instead of rerouting them when it routes other connections on their nets. `false` lets it rework them.
   */
  freeze?: boolean
  /**
   * Relax every bundle's guide after stage 1 (see BundleConfig.relax); a bundle's own `relax` wins.
   * Default on (`true`): relaxing never makes a route longer, bendier or invalid. `false` turns it off.
   */
  relax?: RelaxConfig
  /**
   * The relaxer and tuner the relax pipeline runs (src/pipeline.ts). Defaults: the built-in ones. For
   * experiments and tests; the relaxer's interface is `relaxTree`'s.
   */
  pipeline?: import("./pipeline").PipelineOptions
  /**
   * All or nothing: the first bundle that can't be routed fails the whole phase, as before partial results.
   * Default false: a bundle that can't be routed is left out (tscircuit marks its traces missing), the rest of the
   * phase is routed, and every failure is in `report.issues`. The phase fails only when nothing routes.
   */
  strict?: boolean
  /**
   * Saved routes, by bus name: what a report gave as `report.saved` (or a lanes file's `buses`, whose entries
   * carry `key` and `routes`). A bus whose key still matches (its guide, pads and rules: src/saved.ts) is replayed
   * unchanged; one that changed is routed again from its guide, with a note (SAVED_STALE, or SAVED_CLASH when the
   * saved copper no longer fits the board).
   */
  saved?: Record<string, import("./saved").SavedBus>
  /** The phase's name, for the lanes file (`guided-lanes check`): set it when a board has more than one guided phase. */
  name?: string
  /** Called with the measured report after a successful route. */
  onReport?: (report: GuidedLanesReport) => void
  /**
   * Record time per stage and counts of the router's work in `report.timing` (src/perf.ts). Off by default:
   * times differ run to run, and a report should be the same for the same board.
   */
  timing?: boolean
  /**
   * The circuit being rendered (the `RootCircuit`). The routing data only carries trace ids
   * (`source_trace_7`); with the circuit, error messages name the traces as you wrote them (`L_SW4`).
   */
  circuit?: { getCircuitJson(): unknown[] }
  /**
   * Check, before routing anything, that every bundle fits its drawn guide (default true). A bundle that
   * can't fails with BUNDLE_DOES_NOT_FIT, naming the stretch, the room it needs and has, and what would fit.
   */
  checkFit?: boolean
  /**
   * Negotiate between bundles (default true): route them in a fixed order whatever order they're listed in
   * (costliest first), and when one runs into another, shove a guide sideways or rip one up and reroute it
   * (src/negotiate.ts). `false` routes them one at a time in config order, each earlier one a fixed obstacle.
   */
  negotiate?: boolean
  /**
   * The board's stackup, for a board tscircuit has none for. tscircuit writes one (`pcb_stackup`) when the
   * `<board>` has a `fabricatorPreset`; the router reads it through `circuit`, and a different one here is
   * refused with CONFIG_CONFLICT. Same shape as Circuit JSON's `pcb_stackup`: layers top to bottom.
   */
  stackup?: StackupInput
  /**
   * Crosstalk budget between bundles: two lanes of different bundles may run side by side, `spacing` or closer
   * edge to edge, for at most `length` (summed over the route). Over it: a warning in `report.crosstalk`, or with
   * `strict`, CROSSTALK_EXCEEDED.
   */
  maxParallel?: CrosstalkConfig
}

/* ---- Output ---- */

export interface LaneReport {
  connection: string
  /** Pin to pin, planar: a fanout's trace before the lane is in it (`fanoutLength`). tscircuit's DRC adds 1.6 mm (DRC_VIA_LENGTH) per via in `vias` on top; length rules count that too. */
  length: number
  /** The fanout trace from the pin to the exit this lane starts (or ends) at, mm; included in `length`. */
  fanoutLength?: number
  uncoupledStart: number
  uncoupledEnd: number
  /** Routed length / shortest obstacle-free path length, first point to last (see src/metrics.ts). 1 is a straight run. */
  detour: number
  /** Share (0..1) of this line's length run within 1.5 pitch of another line of the bundle. */
  grouped: number
  /** The vias on this line, in order from its start pad (tap vias and via rows), with the layers each joins. */
  vias?: { at: Pt; from: string; to: string }[]
  /** With a stackup: the vias' barrel length summed (mm), from the stackup (src/stackup.ts). Not in `length`, which is planar as tscircuit's DRC measures it. */
  viaLength?: number
  /** Split bundles (`layers`): the layer the lane runs on along the guide. */
  layer?: string
  /** With a stackup that gives Dk: the lane's propagation delay pad to pad (ps), segments by layer plus via barrels (src/delay.ts). */
  delay?: number
  /** With an impedance target: the lane's geometry on each layer it runs on, in order of first use, and what the formula gives there. */
  impedance?: LaneImpedance[]
}

/** A lane's geometry on one layer and its impedance there (src/impedance.ts). */
export interface LaneImpedance {
  layer: string
  width: number
  /** Pairs: edge-to-edge gap. */
  gap?: number
  /** Single-ended Z0 (Ω). */
  z0: number
  /** Pairs: differential impedance (Ω). */
  zdiff?: number
  model: "microstrip" | "stripline" | "embedded-microstrip"
}

/** A bundle's impedance target and the geometry the stackup gave for it. */
export interface BundleImpedanceReport {
  /** Ω: single-ended for a bus, differential for a pair. */
  target: number
  /** Ω either side. */
  tolerance: number
  kind: "single" | "differential"
  /** "solved": from the stackup; "tscircuit": the width tscircuit sets met the target, so it was kept. */
  source: "solved" | "tscircuit"
  /** Per planned layer: width, gap, z0/zdiff, εeff, model and the formula's stated accuracy. */
  layers: import("./impedance").ImpedanceResult[]
}

/** One via row (src/viarow.ts): where the bundle changed layer, and what the row took. */
export interface ViaRowReport {
  /** The layer-change vertex the row is centred on. */
  at: Pt
  from: string
  to: string
  /** 1, or 2–3 staggered rows. */
  rows: 1 | 2 | 3
  /** Path length the row takes (fan-out, rows, fan-in), mm. */
  length: number
  /** The bundle's half width across the row (copper edge from the centreline), mm. */
  halfWidth: number
  /** Lane pitch inside the row: wider than the bundle's when the row fans out. */
  rowPitch: number
}

/**
 * Guide quality (brief D-021), measured on the routed bundle; see src/quality.ts for each term's bounds. Grade A: every
 * term good. C: a term past its gate (listed in `flags`). B: the rest. `score` 0..100 ranks within a grade.
 */
export interface BundleQuality {
  grade: "A" | "B" | "C"
  score: number
  /** Guide length / the straight 45° distance between its ends. A tree: each line's copper / the 45° distance between its pads, the median line's. */
  detour: number
  /** A tree: the worst line's detour. */
  detourWorst?: number
  /** Copper / the sum of each line's straight pad-to-pad distance. */
  copper: number
  /** Guide turning in 45° steps per 100 mm (a guide under 100 mm counts as 100 mm). */
  bends: number
  /** Shortest guide straight between two corners (mm). */
  shortStraight?: number
  /** Degrees the guide swings round an end's own part before leaving it, worst end. */
  escape: number
  /** Copper (mm of line) in other pads' escape zones or over a part's body (own chip: beyond 2 mm of its own pads), on their layer. */
  courtesy: number
  /** Via rows: the most vias on any one line. */
  vias: number
  /** Vias over all lines. */
  viaCount: number
  /** Longest stretch a line runs on another layer before returning (mm). */
  dip: number
  /** Copper (D-037): the most layer changes on one line within any 15 mm of its copper. */
  hops: number
  /** Copper (D-037): lines whose copper turns back on itself (180° one way within 10 mm). */
  hairpins: number
  /** Copper (D-037): vias over all lines / lines. */
  viasPerLine: number
  /** Copper (D-037): lines with more than 2 vias, more than 2 hops in 15 mm, or a hairpin, worst first (at most 5), named by pin; `at` is its first hairpin, else where its layer changes bunch. */
  lines?: { line: string; vias: number; hops: number; hairpins: number; at?: { x: number; y: number } }[]
  /** The fit check's least spare room on the guide's straights (mm), when it ran. */
  margin?: number
  /** Terms past their gate. */
  flags?: string[]
}

export interface BundleReport {
  bundle: string
  /**
   * The guide this bundle was actually routed on, as a config entry: pass it back in `bundles` (with `relax:
   * false`) and the same copper comes out. It is the entry as written, with everything the router decided about
   * the geometry put in: the relaxed, snapped or shoved path, the planned tree (`path`, `branches`, `tapPoints`,
   * `approach`, `vias` by connection, no `tree`), a planned `path: "auto"`, and a bus routed in parts (`parts`).
   * It never holds rules read from the board (widths, pitch, clearances). A bus routed in parts gives the whole
   * bus's guide on each of its parts. See src/guide.ts.
   */
  guide?: BundleInput
  /**
   * Set when the bus was routed differently from its guide because it didn't fit or route as drawn (`around`):
   * "detour" (the whole bus jogs round), "fork" (part of the lanes each side, joining again), "split" (sub-buses).
   * `part` is this bundle's number of `parts`, `of` the bus, `lines` the connections it carries, `path` the guide it
   * was routed on (absent for a part planned with `path: "auto"`, whose guide is in `autoPath`).
   */
  around?: {
    kind: "detour" | "fork" | "split"
    of: string
    part: number
    parts: number
    lines: string[]
    path?: GuidedPt[]
    why: string
    /** A split: the share of the bus's lines that stay in a sub-bus of 2 or more (0-1); the rest each run alone (D-030). */
    together?: number
  }
  /**
   * `path: "auto"`: the guide the planner drew and the layer it starts on (pass both back as `path` and `layer` to
   * edit it), the lattice step (mm),
   * how far each end starts in front of its pads (mm), and the search states expanded. `tries`: plans that were
   * refused before this one (other exits, larger stand-offs), each with its refusal's code.
   */
  autoPath?: { path: GuidedPt[]; branches?: GuidedPt[][]; layer: string; step: number; standoff: [number, number]; expanded: number; tries?: string[]; inward?: boolean }
  /** Set when the guide's ends were snapped onto the pads (`snap`): sideways shift of each end, mm, + to the path's left. */
  snapped?: { start: number; end: number }
  /**
   * Set when the bundle routed only with short jogs off 45° (D-040): stubs a little off their lane (a bus at
   * another pitch than its pads) join it at a shallower angle, the minimum segment long. Each as `line (pad)`.
   */
  shallowJogs?: string[]
  /**
   * Set when a tap tree's trunk was slid off its drawn line because pads beside it sat inside the band: the
   * sideways shift (mm, + to the path's left), the refusal that asked for it, and the trunk and branches routed on.
   */
  slid?: { by: number; why: string; path: GuidedPt[]; branches?: GuidedPt[][] }
  /** "trace": a single guided net (`trace`). */
  kind: "bus" | "pair" | "trace"
  layer: string
  width: number
  pitch: number
  cornerLength: number
  /** With `corners: "arc"`: the centerline radius used at every corner (mm). */
  cornerRadius?: number
  lanes: LaneReport[]
  /** Longest minus shortest lane, pad to pad (stubs included), as tscircuit's DRC measures it: planar length plus 1.6 mm (DRC_VIA_LENGTH) per via. */
  skew: number
  /** Longest minus shortest lane along the guide path alone, from bends; stubs excluded. */
  pathSkew: number
  /** Worst length difference between lanes at any vertex of the guide path (stubs excluded). */
  localSkew: number
  bumps: number
  /**
   * Stub tuning, when the lanes as routed broke a length rule (maxLengthSkew, lengthMatchTo, min/max/target
   * length): `window` is the length range [lo, hi] in mm every lane had to land in, `lanes` the length each
   * tuned lane gained in meanders on its stubs, and `shortfall` the lanes tuning couldn't bring into it, and why.
   */
  /**
   * The skew each vertex of the guide path adds (mm), measured on the lanes, and the running total from the
   * path start: a left turn makes the left lanes shorter, a right turn the right ones, so opposite bends cancel.
   * Absent for trees and straight paths.
   */
  bendSkew?: { at: Pt; turn: number; skew: number; cumulative: number }[]
  tuning?: {
    /** "ps" when the bundle matches by delay (`window` and `need` are then times); else "mm". */
    unit?: "mm" | "ps"
    window?: [number, number]
    /** `added` is planar length (mm) in either unit; `delayAdded` the delay it adds (ps), when matching by delay. */
    lanes: { connection: string; added: number; delayAdded?: number }[]
    shortfall?: { connection: string; need: number; reason: string }[]
    /** The tuning zone, when one went in: where it runs along the guide, how wide its lanes spread (centre to centre, crests included), and what each lane gained there. */
    zone?: {
      from: Pt
      to: Pt
      length: number
      width: number
      /** The planar length window (mm) the zone tuned into: always mm, whatever `unit` says of `window` above. */
      window?: [number, number]
      lanes: { connection: string; added: number; meanders: number; amplitude: number }[]
    }
  }
  /** The length rules the bundle was routed to (mm), as tscircuit's DRC checks them. Absent when it has none. */
  lengthRules?: { maxLengthSkew?: number; minLength?: number; maxLength?: number; lengthMatchTo?: string[] }
  /** `"delay"` when the bundle matches by delay (`match: "delay"`); absent for length. */
  match?: "delay"
  /** With lane delays: longest minus shortest (ps). */
  delaySkew?: number
  /** With `match: "delay"`: the delay skew limit the bundle was tuned to (ps). */
  maxDelaySkew?: number
  /** Total copper of all lines (pad to pad, extra-pad links excluded). */
  totalLength: number
  /** Corners (turns over 1°) summed over all lines; an arc corner counts once. */
  bends: number
  /** Length of the longest single line. */
  longestLine: number
  /** The rules the bundle was routed by, after reading tscircuit (mm). */
  rules: BundleRules
  warnings: string[]
  /** With `tree: "auto"`: the trunk and branches found, where each line taps them (by connection), the tree's cost and the rip-up rounds run. `maxUncoupledUsed` (guides planner only) is the `maxUncoupled` in mm the plan was made with: wider than the default 5 mm when a bus that left `maxUncoupled` unset needed the planner's retry ladder (14, 20, 30 mm). Absent for the search planner. */
  tree?: { path: Pt[]; branches: Pt[][]; tapPoints: Record<string, Pt>; cost: number; rounds: number; maxUncoupledUsed?: number; attempts?: PlanAttempt[] }
  /**
   * The pre-route fit check: `slack` is the least room to spare on any straight of the drawn guide (mm, how far
   * the nearest lane keeps from breaking a clearance) and `at` where; `skipped` says why a bundle wasn't checked.
   */
  fit?: { slack?: number; at?: string; skipped?: string }
  /** Guide quality (src/quality.ts, brief D-021): how a designer would grade the guide this bundle was routed on. */
  quality?: BundleQuality
  /**
   * Design time (D-025, `candidates` on the phase, or `guided-lanes check`): with `path: "auto"`, other guides the
   * planner found that also route, each a whole guide for the bus with its grade, best first. The router's pick is
   * `guide`; swap in a candidate's to route on it instead.
   */
  candidates?: { guide: BundleInput; quality: BundleQuality }[]
  /** With `relax` on: what relaxing did (see RelaxReport). */
  relax?: RelaxReport
  /**
   * Bundle-to-bundle negotiation (src/negotiate.ts): how often this bundle's guide was shoved sideways off
   * another bundle, ripped up and rerouted around one, or had a tap line moved to another straight.
   */
  negotiation?: NegotiationReport
  /** Where the bundle changes layer: one via row per change, in order along the path. */
  viaRows?: ViaRowReport[]
  /**
   * Taps with `taper`: the group size, each jog made (the line of the group it made room for, how many lines
   * that group brought and how many lanes moved out), the jogs left out and why, and `untapered` when the
   * tapered lanes failed a check and the bundle was routed with every lane in its final slot instead. `off`
   * says why a bundle wasn't tapered at all (a pair, swaps, vias, ...).
   */
  taper?: { group: number; jogs: { before: string; width: number; moved: number }[]; skipped?: { before: string; reason: string }[]; untapered?: string; off?: string }
  /**
   * With `tee`: for each end asked for, the lines that run straight in (the T's middle) when it got a T, or
   * why it didn't. `fallback` is the check a T failed, when the bundle was then routed without one.
   */
  tee?: { start?: { straight: string[] } | string; end?: { straight: string[] } | string; fallback?: string }
  /** Lane swaps (custom pin mappings): one entry per swap block, in the order they were placed (leaves first). */
  swaps?: SwapReport[]
  /** With a stackup and vias: longest minus shortest lane with each lane's via barrels added (`length + viaLength`). `skew` counts each via as the DRC does (a fixed 1.6 mm). */
  skewWithVias?: number
  /** Split bundles (`layers`): the two layers and the lanes on each (the via rows are in `viaRows`). */
  split?: { layers: [string, string]; lanes: Record<string, string[]> }
  /** Guard lanes (`guardLanes`), in lane order. They aren't in `lanes`, `skew` or the length totals. */
  guards?: GuardReport[]
  /**
   * Reference planes: where a lane runs over no pour on the copper layers next to its own. Only
   * `<copperpour unbroken>` pours reach a routing phase; with none on a neighbouring layer, `checked` is false.
   */
  referencePlane?: { checked: boolean; reason?: string; planes?: string[]; gaps: { connection: string; from: Pt; to: Pt; length: number; plane: string }[] }
  /** With an impedance target: the target and the width (and a pair's gap) on each layer. `width` is the widest. */
  impedance?: BundleImpedanceReport
  /** True when this route is the bus's saved routes, replayed (no planning, relaxing or tuning ran): the report is measured from them. */
  replayed?: boolean
  /** Why the bus's saved routes weren't replayed (it was routed again from its guide). */
  savedMiss?: import("./saved").SavedMiss
}

/** One swap block: where it starts, which line of the tree it sorts, and what it costs. */
/**
 * One planner run behind a `tree: "auto"` plan (`report.tree.attempts`, in the order they ran). The guides
 * planner goes first; a miss retries it with wider `maxUncoupled` (a bus that left it unset), then falls back to
 * the search planner. With lane swaps, pins no tree delivers in order are planned again as free pins (`swaps`).
 */
export interface PlanAttempt {
  /** "comb": the guides planner on the drawn guides plus a branch per pad group (src/comb.ts). */
  planner: "search" | "guides" | "comb"
  /** "free": planned without holding the lines to the end pads' order. */
  pins?: "free"
  /** A free-pins plan made for lane swaps: "checked" through stage 1, or "unchecked" (the last resort). */
  swaps?: "checked" | "unchecked"
  /** Guides planner: the `maxUncoupled` (mm) tried. */
  maxUncoupled?: number
  /** "ok", or the error code the run ended with. */
  result: "ok" | string
}

/** Other ways to route a refused bus (D-035): see GuidedLanesReport.options. */
export interface BusOptions {
  candidates: { what: string; guide: BundleInput; quality: BundleQuality }[]
  tried: { what: string; guide: BundleInput; refused: string }[]
}

export interface SwapReport {
  /** Where the block starts on its line's guide, and its length along it. */
  at: Pt
  length: number
  /** 0 = the trunk, i + 1 = branch i. */
  line: number
  /** Sections (each lets one set of lanes cross under another) and vias. */
  sections: number
  vias: number
  /** The layer the lanes cross under on. */
  under: string
  /** The lanes that change place, by connection name. */
  lanes: string[]
}


export interface NegotiationReport {
  shoves: number
  ripUps: number
  /** Local shoves: a tap line that ran into a pad moved to another straight of the guide. */
  tapShoves: number
  /** What each shove or rip-up did, in order. */
  notes: string[]
  /** Set when negotiation couldn't route every bundle and the phase was routed in config order instead. */
  fallback?: string
}

export interface RelaxReport {
  /** Total copper of all lines (as `totalLength`) from stage 1, and as kept. */
  lengthBefore: number
  lengthAfter: number
  bendsBefore: number
  bendsAfter: number
  /** Relaxer iterations, summed over every attempt. */
  iterations: number
  /** Rechecks run on a relaxed guide (stage 1 again). */
  rechecks: number
  /** True when the first relaxed guide failed its recheck (or came out longer) and the pipeline backed off. */
  backedOff: boolean
  /** Tap bundles: how many tap points were held in place on the guide that was kept (0: relaxed without them). */
  tapsHeld?: number
  /** "relaxed": a relaxed guide routed and was kept; "stage1": stage 1's route was kept. */
  kept: "relaxed" | "stage1"
  /** Why stage 1's route was kept: nothing to relax, or why the last recheck failed. */
  reason?: string
}

export interface BundleRules {
  /** Edge-to-edge clearance to other nets' traces and pads. */
  clearance: number
  /** Least centre-to-centre spacing to traces outside the bundle, from `pcbSpacingToOtherSignals`, for a trace of the bundle's width. */
  spacingToOtherSignals?: number
  /** Clearance from copper to the board edge. */
  boardEdge: number
  viaDiameter: number
  viaHoleDiameter: number
  /** Impedance target as declared (bus single-ended, pair differential). */
  targetImpedance?: number | string
}

export interface GuidedLanesReport {
  bundles: BundleReport[]
  /**
   * Every configured bundle's guide (see BundleReport.guide), in config order: pass the list back as `bundles`
   * (with `relax: false`) to route the same copper without planning or relaxing again.
   */
  guides?: BundleInput[]
  /**
   * Everything the phase has to say, one shape for all (src/issues.ts): an error for each bundle that wasn't routed,
   * a warning or note for routed ones (a fork it wasn't asked for, an end snapped), each with its fixes.
   */
  issues?: import("./issues").LaneIssue[]
  /** Bundles that couldn't be routed (the rest of the phase was; see `strict`). Their errors are in `issues`. */
  failed?: string[]
  /**
   * Design time (D-035, `candidates` on the phase, or `guided-lanes check`): for each refused bus, by name, the other
   * ways to route it the router tried against the copper the phase kept (two layers, sub-buses, another layer, a
   * planned guide for a drawn one). `candidates` routed, each a whole guide with its grade, best first: put one in
   * the bus's entry to route on it. `tried` didn't, each with the refusal it got.
   */
  options?: Record<string, BusOptions>
  /**
   * Each routed bus's routes, in tscircuit's saved-path shape (`{ connection: port selector, route }`), and the
   * key they replay under: pass this back as the config's `saved` (src/saved.ts). By bus name.
   */
  saved?: Record<string, import("./saved").SavedBus>
  /** The stackup the phase was routed with: tscircuit's, else the config's. Absent when neither has one. */
  stackup?: Stackup
  /** With `unguided: "pass"`: the connections that belonged to no bundle, and how tscircuit's default autorouter did with them. */
  unguided?: UnguidedReport
  /** With `timing: true`: time per stage and work counts (src/perf.ts). */
  timing?: import("./perf").TimingReport
  /** With `maxParallel`: the crosstalk budget's result. */
  crosstalk?: CrosstalkReport
  /**
   * Every match group in the phase and whether it meets its rule: a bus or pair with a length rule, its
   * lanes plus the connections its lengthMatchTo names (measured as tscircuit's DRC does, pad to pad, planar).
   */
  matchGroups?: MatchGroupReport[]
}

export interface MatchGroupReport {
  /** The bundle the group belongs to: for a bus routed in parts, the whole bus. */
  bundle: string
  kind: BundleReport["kind"]
  /** A bus routed in parts (around's fork or split, or `parts`): its parts' bundles (`H/1`, `H/2`), one group. */
  parts?: string[]
  /** Every connection in the group, with its length as tscircuit's DRC measures it (mm, each via counting DRC_VIA_LENGTH); lengthMatchTo connections not routed yet are in `unmeasured`. */
  members: { connection: string; length: number }[]
  unmeasured?: string[]
  /** Length bounds each member must meet (min/max length, or targetLength ± lengthTolerance). */
  target?: { min?: number; max?: number }
  /** maxLengthSkew (a pair's lengthTolerance): the most the members' lengths may spread. */
  tolerance?: number
  /** Longest member less the shortest. */
  spread: number
  pass: boolean
}

export interface UnguidedReport {
  /** Connections handed on, by name. */
  connections: string[]
  /** Those the default autorouter routed. */
  routed: string[]
  /** Its error, when it failed; the bundles' lanes are kept, and tscircuit flags each unrouted trace as missing. */
  error?: string
}

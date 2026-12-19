export const ERROR_CODES = {
  UNKNOWN_BUNDLE: "Assign its members to the phase, or fix the name",
  CONFIG_INVALID: "Fix the option as the message says (see the README for each option's values)",
  UNGUIDED_CONNECTION: 'Give the connection a bundle, set unguided: "pass" to hand it to the default autorouter, or move it out of this phase',
  UNSUPPORTED_ANGLE: "Adjust the path points",
  LANE_ORDER_MISMATCH: "Reorder pins or rotate a part",
  SWAP_NO_ROOM: "Give the line a longer straight after its last tap (or the trunk one before its end), wire the far end in the order the router suggests (suggestPinOrder), or move the swaps with swaps.place",
  SWAP_ACROSS_GUARD: "Wire the far end so each signal stays between the same two guard lanes, move the guard pins, or drop the guards between the lanes that trade places",
  MULTI_DROP_NET: "Declare the lane's link as its own trace; leave the rest of the net to the autorouter",
  SEGMENT_TOO_SHORT: "Raise cornerLength (cornerRadius with arc corners) or space the path points",
  AMBIGUOUS_PAD_EXIT: 'Use entry: "fanout"',
  ENTRY_PITCH_TOO_SMALL: 'Use entry: "fanout", or narrow the pitch',
  ROWS_TOO_CLOSE: 'Use farRow: { escape: "outside" } (vias behind the far row), smaller escape vias, or a smaller farRow.viaToPad',
  PITCH_TOO_SMALL: "Raise the pitch or narrow the traces so neighbouring lanes keep clearance",
  LAYER_MISMATCH: "Set the bundle's layer to one its pads are on",
  UNKNOWN_LAYER: "Name a copper layer the board has (top, inner1, …, bottom); a one-layer board can't change layer",
  MISSING_PAIR_GAP: "Set pcbTraceGap on the <differentialpair>, or in the bundle config",
  UNCOUPLED_TOO_LONG: "Move the path end closer to the pads",
  OBSTACLE_COLLISION: "Move the centerline",
  SKEW_EXCEEDED: "Balance the bends (a left turn and a right one cancel), give the short lanes' stubs room or a larger maxUncoupled, or relax the limit",
  SKEW_UNCORRECTABLE: "Lengthen the straight after the bend",
  PAIR_POLARITY_SWAP: "Swap pins",
  TREE_NO_ROUTE: "Draw a guide nearer the pad, give the bundle more room, or raise maxUncoupled",
  TAP_OFF_PATH: "Run the path alongside the pad (or via), on the side its lane is on",
  LENGTH_OUT_OF_BOUNDS: "Shorten the path (tuning only adds length), give the short lanes' stubs room or a larger maxUncoupled, or relax the bound",
  BUNDLE_DOES_NOT_FIT: "Draw the guide where there is room, move it by the shift given, narrow the pitch or the lane count, or split the bundle across two layers",
  INVALID_STACKUP: "Fix the stackup: copper top, inner1, …, bottom from top to bottom, a dielectric between each two, every thickness above zero",
  FANOUT_EXITS_CROSS: "Start the bundle in front of the fanout edge its exits are on, or set the <fanout>'s busFanoutDirections so the exits face the bundle",
  GUARD_NOT_CONNECTED: "Give the guard net a pad beside the bus at both ends (where the guard's slot is), name the net as the routing data does, or pass the circuit in the config",
  CROSSTALK_EXCEEDED: "Space the bundles further apart, add guard lanes between them, or raise maxParallel (or drop strict)",
  TUNE_ZONE_UNSUPPORTED: "Tuning zones run on buses on one layer at a time (not split buses or pairs); drop tune.at, or tune a pair with its skew bumps",
  NO_STACKUP_FOR_DELAY: 'Give the board a stackup with each dielectric\'s Dk (<board fabricatorPreset>, or the config\'s stackup), or match by length (match: "length")',
  DELAY_SKEW_EXCEEDED: "Give the fast lanes' stubs room or a larger maxUncoupled, keep the lanes on one layer through the bends, or relax maxDelaySkew",
  NO_STACKUP_FOR_IMPEDANCE: 'Give the board a stackup: <board fabricatorPreset="jlcpcb_standard"> with circuit in the config, or the config\'s stackup, with a Dk on every dielectric',
  IMPEDANCE_UNREACHABLE: "Move the bundle to a layer whose dielectric height suits the target, change the target, or change the pair's gap",
  AUTO_NO_ROW: 'Draw the trunk (a path ending on the row) and branches, or give the bus a row of pads on one part where every line ends',
  CONFIG_CONFLICT: "Remove the value from the guidedLanes() config, or change it where tscircuit reads it (the <board>, <bus>, <differentialpair>, <trace> or <GuidedBus>/<GuidedPair>)",
} as const

export type GuidedLanesErrorCode = keyof typeof ERROR_CODES

/** A stage-1 refusal that names a pad (`pad` is its pcb_port_id). */
export type Refusal =
  | { kind: "near-pad"; pad: string; lane: [{ x: number; y: number }, { x: number; y: number }]; padAt?: { x: number; y: number }; short?: number }
  | {
      /**
       * A stub that can't get past another row of pads in front of its own (a two-row part's far row): the pad in
       * the way, the lane's own pad behind it, and whether the pad in the way is on every copper layer (a
       * through-hole pin: no layer passes under it).
       */
      kind: "pad-row"
      pad: string
      behind: string
      through: boolean
    }
  | {
      kind: "short-tap"
      pad: string
      /**
       * A trunk tap on the wrong side of its own lane (its pad inside the band): where the pad is, and how far its
       * lane would have to move sideways (+ left of the trunk) to run through the pad's centre.
       */
      inside?: { at: { x: number; y: number }; by: number }
    }

/** Every failure names the bundle and where it happened. The router never returns a partial route. */
/**
 * How a bus's lanes leave one end against the order they must reach the other, on its best pair of exits (brief
 * D-033): `crossings` of the `pairs` of lanes cross (all of them: one end is wired as the mirror image of the other).
 */
export interface LaneOrder {
  crossings: number
  pairs: number
  /** The part at each end, where all its pads are one part's. */
  parts: [string | undefined, string | undefined]
  /** The start's pins left to right, looking the way the lanes leave. */
  start: string[]
  /** The far end's pins left to right, looking the way the lanes arrive. */
  end: string[]
  /** For each of `end`'s pins, the start pin it would take for no lane to cross. */
  wireEnd: string[]
}

/** A lane order in words: how many pairs cross, and each end's pins as the lanes meet them (D-033). */
export function orderWords(o: LaneOrder): string {
  const ends = (pins: string[]) => (pins.length > 8 ? `${pins.slice(0, 4).join(", ")}, … ${pins.slice(-2).join(", ")}` : pins.join(", "))
  const how = o.crossings === o.pairs ? `every one of the ${o.pairs} pairs of lanes crosses (one end is the mirror image of the other)` : `${o.crossings} of ${o.pairs} pairs of lanes cross`
  return `${how}; the lanes leave ${o.parts[0] ? "" : "the start's "}${ends(o.start)} and reach ${o.parts[1] ? "" : "the far end's "}${ends(o.end)}`
}

export class GuidedLanesError extends Error {
  readonly code: GuidedLanesErrorCode
  readonly bundle: string
  readonly at?: string
  readonly fix: string
  /** Stage 1 only: every lane's refusal on one pass (this error is the first), so a planner can blame without regard to lane order. */
  also?: GuidedLanesError[]
  /** SEGMENT_TOO_SHORT from the final check: the short segment's first point and its exact length (for `snap`). */
  segment?: { at: { x: number; y: number }; length: number }
  /** `planner: "guides"` TREE_NO_ROUTE: what to do about the pad (also summed up at the end of `message`). */
  hint?: { pad: string; nearestGuide?: { at: { x: number; y: number }; distance: number }; suggestMaxUncoupled?: string; exit?: { x: number; y: number } }
  /**
   * Stage 1, when a refusal is a pad's: which pad, and for a lane passing too close, the lane segment.
   * For code that reacts to refusals (suggestGuides) without reading the message.
   */
  refusal?: Refusal
  /** The guides planner's TREE_NO_ROUTE: stage 1's last refusal of the line it gave up on, if any. */
  stage1?: GuidedLanesError
  /** BUNDLE_DOES_NOT_FIT: the stretch of guide, the room the lanes need and have, and what would fit (see `checkFit`). */
  fit?: import("./fit").FitSpot
  /** A local fix the router worked out: moves of the drawn guide's points (src/local-fix.ts, brief D-019). */
  guideEdit?: import("./local-fix").GuideEdit
  /** UNCOUPLED_TOO_LONG: the longest stub's length (mm), the maxUncoupled that would allow every lane's. */
  needUncoupled?: number
  /**
   * The other buses whose copper, routed earlier in the phase or replayed from saved routes, is in this bus's way:
   * without it, the planner finds room (path: "auto"), or stage 1 named it (src/pipeline.ts blockersOf, brief D-031).
   */
  blockedBy?: string[]
  /**
   * path: "auto"'s BUNDLE_DOES_NOT_FIT with no corridor for the whole bus: a guide through the small islands in its
   * way, which the lanes could fork round (src/autopath.ts AutoPathOptions.fork), for src/around.ts to try (D-042).
   */
  spine?: { path: import("./types").GuidedPt[]; layer: string; inward: boolean; forks: import("./autopath").ForkIsland[] }
  /** SEGMENT_TOO_SHORT where the stubs join past the path's first bend: which end, and how much longer its straight must be. */
  lengthen?: { end: 0 | 1; by: number }
  /** SEGMENT_TOO_SHORT that snap couldn't route: the shift that cleared the short jog, though the guide then failed on something else. */
  snapTried?: import("./local-fix").GuideEdit
  /** AMBIGUOUS_PAD_EXIT at a round pad with no stated exit (a BGA ball, say): no grouping of the pads gives it a way out. */
  roundPad?: boolean
  /** path: "auto" on a tap tree: the tree it guessed last (trunk and branches), to start a drawn guide from. */
  guess?: { path: import("./types").GuidedPt[]; branches: import("./types").GuidedPt[][] }
  /** path: "auto" on a tap tree: the guess plans with the row's pins free, so rewiring the row is a fix. */
  guessRewire?: boolean
  /** path: "auto": the two ends are wired in different orders, so some lanes must cross (brief D-033). */
  laneOrder?: LaneOrder
  constructor(code: GuidedLanesErrorCode, bundle: string, detail: string, at?: string) {
    const fix = ERROR_CODES[code]
    super(`${code} in bundle "${bundle}"${at ? ` at ${at}` : ""}: ${detail}. Fix: ${fix}`)
    this.name = "GuidedLanesError"
    this.code = code
    this.bundle = bundle
    this.at = at
    this.fix = fix
  }
}

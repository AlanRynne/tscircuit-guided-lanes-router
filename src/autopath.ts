import { type Pt, type RectShape, EPS, add, cross, dist, dot, mul, norm, perpLeft, pointInShape, pointSegDist, segSegDist, segShapeDist, sub } from "./geometry"
import { type Pad, type ResolvedBundle, centroid, defaultCornerLength, fail, minSegmentLength, netMatcher, obstacleShape, padsOf, pinLabel } from "./bundle"
import { type Crowd, padCrowd, padExitDirection } from "./router"
import { cornerLeads, leadEnd } from "./corner"
import { GuidedLanesError, type LaneOrder } from "./errors"
import { pointInPolygon } from "./rules"
import { traceIndex } from "./spatial"
import { copperLayers, placeViaRow } from "./viarow"
import { courtesyAreas, inArea } from "./quality"
import type { GuidedPt, QualityOptions, SimpleRouteJsonInput } from "./types"

/**
 * `path: "auto"` on a direct-entry bundle: plan the guide instead of drawing a straight line between the
 * two pad groups.
 *
 * - Each end starts in front of its pad group, heading straight out of the pads (the way stage 1's stubs
 *   leave them), far enough out for the stubs to reach their lanes. Each end offers every way it can be left
 *   (endVariants: each direction its pads face, outward and, where a chip's pins were turned outward, inward, at
 *   a few stand-offs), and one search picks the cheapest guide over all of them.
 * - Between the ends, an A* search on a square lattice anchored at the start finds the cheapest octilinear
 *   corridor whose every point keeps the bundle's half width plus clearance from other nets' pads, holes and
 *   copper and from the board edge. Turns are 45° only (a right angle is two of them with a straight between,
 *   so no corner is ever cut), and a straight between two turns is at least the bundle's corner length, the
 *   room the outermost lane needs to turn without a short segment. Points near an obstacle cost a little
 *   more, so the corridor keeps to the middle of a gap. The cost follows guide quality (D-021): turns cost
 *   extra, and so does running through other pads' escape zones or over a chip's body on its pads' layer.
 * - The cell path becomes a polyline: one vertex per turn, the last straight moved sideways onto the end pad
 *   group's centre line (the turn before it slides to absorb the offset).
 *
 * - Layers: each has its own field (top-only parts don't block the bottom). A layer change is a via row (placeViaRow's
 *   geometry) on a straight, clear on both layers at the row's width, costing `viaCost` per lane plus 2 mm.
 *
 * The result is an ordinary guide: stage 1 routes it and checks everything.
 */

export interface AutoPathResult {
  path: GuidedPt[]
  /** The layer the guide starts on (its first straight's). */
  layer: string
  /** Lattice spacing (mm) and states expanded, for the report. */
  step: number
  expanded: number
  /** How far each end starts in front of its pads (mm). */
  standoff: [number, number]
  /** The direction each end was left in (octilinear unit vectors), start then end. */
  exits: [Pt, Pt]
  /** The variant chosen at each end (EndVariant.id), start then end. */
  variants: [string, string]
  /** Whether the chosen ends leave a chip's pins inward (stage 1 then routes with `inwardExits`). */
  inward: boolean
  /** The search's cost of the guide (mm of guide with turns, vias, courtesy and the variants' costs). */
  cost: number
  /** With `fork`: the islands the guide runs through, for the lanes to fork round (none when a corridor held the bus). */
  forks?: ForkIsland[]
}

/** An island a planned guide runs through (AutoPathOptions.fork): its centre, size across, and what it is. */
export interface ForkIsland {
  at: Pt
  size: number
  what: string
}

export interface AutoPathOptions {
  /** Extra distance (mm) added to each end's stand-off, start then end. */
  extraStandoff?: [number, number]
  /** Leave an end in this direction (octilinear) instead of the one its pads face on average, start then end. */
  exits?: [Pt | undefined, Pt | undefined]
  /** Start each end offset so pads facing sideways or diagonally can reach their lanes (EndGroup.offsets). */
  fitStubs?: boolean
  /** Let pads leave into their own chip (no outward flip): the planner's other choice when the far end lies across the chip. */
  inward?: boolean
  /** Lattice step (mm). Default a third of the corner length, within 0.2–0.5 mm, then half that if nothing fits. */
  step?: number
  /**
   * Most states one search may expand (default unbounded). The half-step retry is bounded: a search that finds
   * nothing expands every state it can reach, which on a fine lattice over a whole board takes most of a minute.
   */
  maxExpand?: number
  /** Extra stand-off (mm) at both ends. */
  standoff?: number
  /** Layers the guide may run on. Default every copper layer (one, the bundle's, with `vias: false`). */
  layers?: string[]
  /** false: stay on the bundle's layer, no via rows. */
  vias?: boolean
  /** What one via costs, in mm of guide (default 0.5); a row also costs 2 mm. */
  viaCost?: number
  /** Copper routed earlier in the phase (other bundles), kept clear of like earlier phases' traces. */
  copper?: { a: Pt; b: Pt; width: number; layer: string; connection: string; role?: string }[]
  /** The ways to leave each end the search chooses among (endVariants); without them, one per end from the options above. */
  variants?: [EndVariant[], EndVariant[]]
  /** Variants not to use (ones stage 1 refused), as `end:id` (end 0 the start, 1 the far end). */
  banned?: Set<string>
  /** The board field, kept between plans over the same variants. */
  cache?: PlanCache
  /** Search only variants that leave a chip's pins this way (true: inward); both when unset. */
  mode?: boolean
  /** Extra cost per mm on a layer neither end's pads are on (default 0.15). */
  dipCost?: number
  /** How guide quality is graded: the search avoids what `courtesy` counts. */
  quality?: QualityOptions
  /**
   * Guides already found (design time, D-025): copper within the bundle's width of one costs `AVOID_COST` per mm
   * extra (on any layer), so the search finds a guide that goes another way when one exists.
   */
  avoid?: GuidedPt[][]
  /**
   * Plan a spine for a fork (brief D-041): where no corridor holds the whole bus, the guide may run straight through
   * a small island (a hole, a via, a small part's pads: obstacles no lane fits between, together no wider than the
   * bus), provided the lanes have room to split round it, part on each side, and join again past it. Such
   * stretches cost extra and take no turns or via rows. src/around.ts then forks the lanes round the islands.
   */
  fork?: boolean
}

/** Extra cost per mm near a guide in AutoPathOptions.avoid: a runner-up must differ enough to be worth showing. */
const AVOID_COST = 2

/** What a 45° turn costs beyond its length (mm), on top of half a lattice step: bends are a quality term (D-021). */
const TURN_COST = 0.6
/** Extra cost per mm of guide in another pad's escape zone, and over a chip's body on its pads' layer (D-021 courtesy). */
const COURTESY_ZONE = 1
const COURTESY_BODY = 2
/** Extra cost (mm) of a start whose lanes sit a sliver to the side of their pads (badJog in planOnce). */
const JOG_COST = 5
/** Extra cost per mm of guide on a layer neither end's pads are on, by default (AutoPathOptions.dipCost). */
const DIP_COST = 0.15
/** Extra cost per mm of a spine (AutoPathOptions.fork) where the whole bus doesn't fit and its lanes fork round an island. */
const FORK_COST = 2

/** The two pad groups of a direct-entry bundle and the way each is left. */
export interface EndGroup {
  pads: Pad[]
  /** Centre of the pads. */
  c: Pt
  /** Unit direction the lanes leave the pads in (octilinear). */
  n: Pt
  /** Distance from c along n to the front of the pads. */
  front: number
  /** Half the group's spread across n. */
  halfSpan: number
  /**
   * Lateral offsets (mm along perpLeft(n), from c) the guide may start at so every pad that faces sideways or
   * diagonally can reach its lane: its lane must lie on the side the pad faces (past the pad, when sideways).
   * Only with `fitStubs` (a retry): plans are left free first, as the lane order it assumes isn't always the
   * router's.
   */
  offsets: [number, number]
}

const DIRS: Pt[] = [
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
  { x: -1, y: 1 },
  { x: -1, y: 0 },
  { x: -1, y: -1 },
  { x: 0, y: -1 },
  { x: 1, y: -1 },
]

/** Snap a direction to the nearest of the eight octilinear ones; returns its index. */
const octant = (d: Pt) => (((Math.round(Math.atan2(d.y, d.x) / (Math.PI / 4)) % 8) + 8) % 8)

/**
 * The half-step retry's search bound, in states expanded (about 1 s per million). Fine searches that found a guide
 * on the designer benchmark's bus-by-bus runs expanded at most 8M states; ones that found nothing, up to 45M (~50 s).
 */
const FINE_MAX_EXPAND = 12_000_000

/** Lattice step for a bundle whose corners take `c0` of straight: a third of it, within 0.2–0.5 mm. */
const defaultStep = (c0: number) => Math.min(0.5, Math.max(0.2, c0 / 3))

/**
 * Plan the guide (see the file comment). The search runs at the default lattice step, and once more at half
 * of it when nothing fits: a finer lattice threads gaps a coarse one rounds shut.
 */
export function planDirectPath(srj: SimpleRouteJsonInput, rb: ResolvedBundle, opts: AutoPathOptions = {}): AutoPathResult {
  if (opts.step !== undefined) return planOnce(srj, rb, opts)
  try {
    return planOnce(srj, rb, opts)
  } catch (e) {
    if (!(e instanceof GuidedLanesError) || e.code !== "BUNDLE_DOES_NOT_FIT") throw e
    const N = rb.connections.length
    const c0 = defaultCornerLength(((N - 1) * rb.pitch) / 2, rb.width)
    const fine = defaultStep(c0) / 2
    if (fine < 0.1) throw e
    return planOnce(srj, rb, { ...opts, step: fine, maxExpand: opts.maxExpand ?? FINE_MAX_EXPAND })
  }
}

/**
 * One way to leave an end, a candidate for the search: the end's pads as left in one direction (`group`), how far
 * in front of them the guide starts, and what choosing it costs (mm of guide). The planner offers every way the
 * pads can leave (each direction some of them face, outward and, where a chip's pins were turned outward,
 * inward), at a few stand-offs, and the search picks the cheapest whole guide over all of them.
 */
export interface EndVariant {
  id: string
  /**
   * Shortest first straight (mm) from this end before the guide may turn: stage 1's stubs join the lane this far
   * out (learnt from its SEGMENT_TOO_SHORT refusal, which says how much longer the straight must be).
   */
  minLead?: number
  group: EndGroup
  /** Leaves a chip's pins inward (no outward flip): stage 1 routes it with `inwardExits`, so both ends must agree. */
  inward: boolean
  /** Extra stand-off (mm). */
  extra: number
  penalty: number
}

const DIR_NAMES = ["→", "↗", "↑", "↖", "←", "↙", "↓", "↘"]

/**
 * Every way to leave each end (see EndVariant), start then end. Pads that can't be left one way (AMBIGUOUS_PAD_EXIT)
 * just drop that variant; when none is left at an end, its first refusal is thrown.
 */
export function endVariants(srj: SimpleRouteJsonInput, rb: ResolvedBundle, extras: number[] = [0, 1, 2]): [EndVariant[], EndVariant[]] {
  const pads = rb.connections.map((conn) => padsOf(srj, conn, rb, "direct", false))
  for (const [k, ps] of pads.entries())
    if (ps.length !== 2) fail("MULTI_DROP_NET", rb, `connection ${rb.connections[k]!.name} has ${ps.length} pad(s); path: "auto" needs one at each end`, rb.connections[k]!.name)
  const [PA, PB] = splitEnds(pads)
  const cA = centroid(PA.map((q) => q.pos))
  const cB = centroid(PB.map((q) => q.pos))
  const modes = hasInwardChoice(srj, rb) ? [false, true] : [false]
  const out: [EndVariant[], EndVariant[]] = [[], []]
  const firstErr: [unknown, unknown] = [undefined, undefined]
  for (const inward of modes) {
    const crowd = inward ? undefined : padCrowd(srj)
    for (const [k, ps, c, other] of [
      [0, PA, cA, cB],
      [1, PB, cB, cA],
    ] as const) {
      const towards = norm(sub(other, c))
      // The directions: the pads' average first, then each way some pads face, most pads first.
      const count = new Map<number, number>()
      for (const pad of ps)
        try {
          const o = octant(padExitDirection(pad, ps, towards, other, rb, false, crowd))
          count.set(o, (count.get(o) ?? 0) + 1)
        } catch {
          // a pad with no clear exit counts for no direction
        }
      const rest = [...count.entries()].sort((a, b) => b[1] - a[1] || dot(norm(DIRS[b[0]]!), towards) - dot(norm(DIRS[a[0]]!), towards)).map(([o]) => norm(DIRS[o]!))
      const seen = new Set<string>()
      for (const [r, exit] of [undefined, ...rest].entries())
        for (const fitStubs of [false, true])
          for (const extra of extras) {
            let g: EndGroup
            try {
              g = group(ps, c, other, rb, crowd, exit, fitStubs)
            } catch (e) {
              firstErr[k] ??= e
              continue
            }
            const key = `${inward}|${octant(g.n)}|${g.front.toFixed(3)}|${g.halfSpan.toFixed(3)}|${g.offsets.join(",")}|${extra}`
            if (seen.has(key)) continue
            seen.add(key)
            const id = `${inward ? "inward " : ""}${DIR_NAMES[octant(g.n)]}${g.offsets[0] > -Infinity || g.offsets[1] < Infinity ? " offset" : ""} +${extra}`
            out[k].push({ id, group: g, inward, extra, penalty: extra + (fitStubs ? 0.1 : 0) + r * 0.05 })
          }
    }
  }
  for (const k of [0, 1] as const) if (!out[k].length) throw firstErr[k] ?? fail("AMBIGUOUS_PAD_EXIT", rb, `path: "auto": no way to leave the ${k ? "far" : "start"} end's pads`)
  return out
}

/** An end's key in the search's start and goal maps: cell, heading, exit mode. */
const endKey = (cell: number, d: number, inward: boolean) => (cell * 8 + d) * 2 + (inward ? 1 : 0)

/** A board field built once per bundle and reused by every search over the same variants (src/pipeline.ts). */
export type PlanCache = Map<string, Float32Array[][]>

function planOnce(srj: SimpleRouteJsonInput, rb: ResolvedBundle, opts: AutoPathOptions): AutoPathResult {
  const N = rb.connections.length
  const w = rb.width
  const p = rb.pitch
  const lmin = minSegmentLength(w)
  const dMax = ((N - 1) * p) / 2
  const halfBundle = dMax + w / 2
  const c0 = defaultCornerLength(dMax, w)

  // The ways to leave each end: the given variants, or one per end from the options (exits, stand-offs, inward).
  const variants: [EndVariant[], EndVariant[]] =
    opts.variants ??
    (() => {
      const [A, B] = endGroups(srj, rb, opts.exits, opts.fitStubs, opts.inward)
      const extra = opts.extraStandoff ?? [0, 0]
      return [[{ id: "start", group: A, inward: !!opts.inward, extra: extra[0], penalty: 0 }], [{ id: "end", group: B, inward: !!opts.inward, extra: extra[1], penalty: 0 }]]
    })()
  const banned = opts.banned ?? new Set<string>()
  // Each end: the guide starts `standoff` in front of the pads and runs straight out for a lead, the length the
  // outermost stub needs to reach its lane at 45° (pads wider than the bundle), before it may turn or change
  // layer. It may start off the pads' centre line by up to `maxOffset`, which costs `offsetCost` per mm and
  // lengthens the lead by as much.
  const standoff = (v: EndVariant) => Math.max(0.5, 2 * lmin) + (opts.standoff ?? 0) + v.extra
  const lead = (g: EndGroup) => Math.max(0, g.halfSpan - dMax) + lmin
  const maxOffset = (g: EndGroup) => Math.max(2, g.halfSpan)
  const offsetCost = 1
  // A lane a sliver to the side of its pad needs a 45° jog shorter than stage 1's shortest segment (SEGMENT_TOO_SHORT).
  // Lanes take the pads' order across the end (a row facing along n can't cross itself), so with the guide `off`
  // to the side of the pads' centre, lane i sits off − dMax + i·p across from the i-th pad. Such a start costs more.
  const badJog = (g: EndGroup, off: number) => {
    if (g.pads.length !== rb.connections.length) return false
    const lat = perpLeft(g.n)
    const across = g.pads.map((q) => dot(sub(q.pos, g.c), lat)).sort((a, b) => a - b)
    return across.some((a, i) => {
      const d = Math.abs(off - dMax + i * p - a)
      return d > 1e-3 && d * Math.SQRT2 < lmin - 1e-6
    })
  }
  const P0 = (v: EndVariant) => add(v.group.c, mul(v.group.n, v.group.front + standoff(v)))
  // The lattice is anchored at the first start still allowed, so that start's lead lands on it exactly (a lead
  // snapped sideways by part of a step leaves a jog too short for stage 1); each anchor has its own field.
  const firstLive = (k: 0 | 1) => variants[k].find((v) => !opts.banned?.has(`${k}:${v.id}`) && (opts.mode === undefined || v.inward === opts.mode)) ?? variants[k][0]!
  // Slid along the start's own direction (which keeps its lead on the lattice), the anchor also puts the far
  // end's lead on a lattice line when the two ends aren't parallel: otherwise its lanes start a fraction of a step
  // off their pads and every stub needs a jog too short to route.
  let S0 = P0(firstLive(0))
  const E0 = P0(firstLive(1))
  // Lattice: fine enough to thread gaps, coarse enough that a corner length is a few steps.
  const h = opts.step ?? defaultStep(c0)
  {
    const nA = firstLive(0).group.n
    const latB = perpLeft(firstLive(1).group.n)
    const hB = Math.abs(latB.x) > 1e-6 && Math.abs(latB.y) > 1e-6 ? h / Math.SQRT2 : h
    const proj = dot(sub(E0, S0), latB)
    const r = proj - Math.round(proj / hB) * hB
    const denom = dot(nA, latB)
    if (Math.abs(denom) > 0.3) S0 = add(S0, mul(nA, r / denom))
  }
  const K = Math.max(1, Math.ceil(c0 / h - 1e-9))
  const halfK = Math.ceil(K / 2)

  // The window and the lattice's origin are fixed per bundle (from its first variants), so plans whose anchors differ
  // by whole steps share one field in the cache (a stand-off change keeps both ends' sideways position).
  const ref = P0(variants[0][0]!)
  const box = searchBox(rb, ref, P0(variants[1][0]!), halfBundle)
  const O = { x: S0.x - h * Math.round((S0.x - ref.x) / h), y: S0.y - h * Math.round((S0.y - ref.y) / h) }
  const ix0 = Math.floor((box.minX - O.x) / h)
  const iy0 = Math.floor((box.minY - O.y) / h)
  const nx = Math.ceil((box.maxX - O.x) / h) - ix0 + 1
  const ny = Math.ceil((box.maxY - O.y) / h) - iy0 + 1
  if (nx < 2 || ny < 2) fail("CONFIG_INVALID", rb, `path: "auto" can't lay a search grid over the board (${nx}×${ny} cells)`)
  const at = (i: number, j: number): Pt => ({ x: O.x + (i + ix0) * h, y: O.y + (j + iy0) * h })
  const cellOf = (q: Pt) => {
    const i = Math.round((q.x - O.x) / h) - ix0
    const j = Math.round((q.y - O.y) / h) - iy0
    return i < 0 || j < 0 || i >= nx || j >= ny ? -1 : j * nx + i
  }

  // Layers the search may use, and the via row a layer change takes (placeViaRow: the same geometry stage 1 lays).
  const names = copperLayers(rb.rules.layerCount)
  // Default: the outer layers (inner ones are often planes, and reaching them takes two rows from surface pads).
  // A bus split across two layers (`layers`, D-034) runs half its lanes on each along the whole guide: one search on
  // the pads' layer, through points clear for half the bundle on both layers (stage 1 lays the via row at the ends).
  const split = rb.layers
  const layers = split ? [rb.layer] : (opts.layers ?? (opts.vias === false ? [rb.layer] : names.filter((l) => l === "top" || l === "bottom")))
  const L = layers.length
  const padOn = (pad: Pad, l: string) => pad.layers.includes(l) || pad.point.layer === l
  const startPads = variants[0][0]!.group.pads
  const endPads = variants[1][0]!.group.pads
  const startLayers = layers.map((l, i) => (startPads.every((q) => padOn(q, l)) ? i : -1)).filter((i) => i >= 0)
  const endLayers = new Set(layers.map((l, i) => (endPads.every((q) => padOn(q, l)) ? i : -1)).filter((i) => i >= 0))
  if (!startLayers.length || !endLayers.size)
    fail("LAYER_MISMATCH", rb, `path: "auto": the ${startLayers.length ? "far" : "start"} end's pads share no layer the planner may use (${layers.join(", ")})`)
  const row =
    L > 1
      ? placeViaRow({
          at: { x: 0, y: 0 },
          dir: { x: 1, y: 0 },
          lanes: rb.connections.map((c, i) => ({ name: c.name, offset: -dMax + i * p })),
          pitch: p,
          via: { pad: rb.viaDiameter, hole: rb.viaHoleDiameter },
          clearance: { viaToVia: rb.rules.viaToVia, holeToHole: rb.rules.viaHoleToViaHole, viaToTrace: rb.rules.viaToTrace },
          from: layers[0]!,
          to: layers[1]!,
          width: w,
          minSegment: lmin,
        })
      : undefined
  // The row's straight in lattice steps (with a minimum segment either side), and the extra width it needs.
  const rowSteps = row ? Math.max(2, Math.ceil((row.length + 2 * lmin) / h)) : 0
  const rowExtra = row ? Math.max(0, row.halfWidth - halfBundle) + Math.max(0, rb.rules.viaToTrace - rb.clearance) : 0
  const viaCost = opts.viaCost ?? 0.5
  const rowCost = N * viaCost + 2

  // Clearance field per layer: the room each lattice point has (mm beyond what the bundle needs). Every variant's
  // stub fan in front of its pads is left open. The ends are checked first on a field over just the cells their
  // leads cross: a bundle with no room to leave its pads is refused before the whole board's field is built (the
  // same values: a point's room doesn't depend on the window). The whole field is kept in `cache` for the next plan.
  const margin = 1
  const all = [...variants[0], ...variants[1]]
  const dSplit = split ? ((Math.ceil(N / 2) - 1) * p) / 2 : dMax
  const fieldOver = (i0: number, j0: number, wx: number, wy: number): Float32Array[][] => {
    const one = (l: string) => clearanceField(srj, rb, l, { nx: wx, ny: wy, at: (i, j) => at(i + i0, j + j0), h }, dSplit, margin, all.map((v) => v.group), all.map(P0), opts.copper ?? [])
    if (!split) return layers.map(one)
    // Both halves along the same guide: a point's room is the smaller of the two layers'.
    const [a, b] = [one(split[0]), one(split[1])]
    return [a.map((f, dc) => f.map((v, c) => Math.min(v, b[dc]![c]!)))]
  }

  // The ends: per variant and lateral offset, the guide's end point, its lead's far point (a lattice cell), and the cost.
  interface End {
    v: EndVariant
    pt: Pt
    cell: number
    cost: number
    lead: number
  }
  const endsOf = (v: EndVariant, okLayers: number[], room: (l: number, dc: number, cell: number) => number, into: Map<number, End>[]) => {
    const g = v.group
    const Pv = P0(v)
    const lat = perpLeft(g.n)
    const [lo, hi] = g.offsets
    const M = Math.ceil(Math.max(maxOffset(g), Number.isFinite(lo) ? Math.abs(lo) : 0, Number.isFinite(hi) ? Math.abs(hi) : 0) / h)
    for (let o = -M; o <= M; o++) {
      const off = o * h
      if (off < lo - 1e-9 || off > hi + 1e-9) continue
      const len = Math.max(lead(g) + Math.abs(off), v.minLead ?? 0)
      const far = add(add(Pv, mul(lat, off)), mul(g.n, len))
      const cell = cellOf(far)
      if (cell < 0) continue
      const q = at(cell % nx, Math.floor(cell / nx))
      // The end point: back from the lattice cell along the pads' direction, by the lead.
      const along = dot(sub(q, add(Pv, mul(lat, off))), g.n)
      const pt = sub(q, mul(g.n, along))
      const jog = badJog(g, dot(sub(pt, g.c), lat)) ? JOG_COST : 0
      // The lead must be clear on its layer, all the way from the end point to the cell.
      const steps = Math.ceil(along / (h / 2))
      for (const l of okLayers) {
        let clear = along > 0
        for (let t = 0; t <= steps && clear; t++) {
          const c2 = cellOf(add(pt, mul(g.n, (along * t) / steps)))
          clear = c2 >= 0 && room(l, octant(g.n) % 4, c2) >= 0
        }
        if (!clear) continue
        // Keyed by cell, the heading the guide runs in there (out of the start, into the far end) and the exit mode.
        const key = endKey(cell, into === goalsRef ? (octant(g.n) + 4) % 8 : octant(g.n), v.inward)
        const e = { v, pt, cell, cost: along + Math.abs(off) * offsetCost + v.penalty + jog, lead: along }
        const was = into[l]!.get(key)
        if (!was || was.cost > e.cost) into[l]!.set(key, e)
      }
    }
  }
  const live = (k: 0 | 1) => variants[k].filter((v) => !banned.has(`${k}:${v.id}`))
  let starts: Map<number, End>[] = layers.map(() => new Map())
  let goals: Map<number, End>[] = layers.map(() => new Map())
  let goalsRef = goals
  const fillEnds = (room: (l: number, dc: number, cell: number) => number) => {
    starts = layers.map(() => new Map())
    goals = layers.map(() => new Map())
    goalsRef = goals
    for (const v of live(0)) endsOf(v, startLayers, room, starts)
    for (const v of live(1)) endsOf(v, [...endLayers], room, goals)
  }
  const key = `${h}|${O.x.toFixed(4)},${O.y.toFixed(4)}`
  let rooms = opts.cache?.get(key)
  if (!rooms) {
    // The cells the ends' leads cross (every lead clear, so none is skipped), then their window's field.
    let wi0 = nx, wj0 = ny, wi1 = -1, wj1 = -1
    fillEnds((_l, _dc, c) => {
      const i = c % nx
      const j = Math.floor(c / nx)
      wi0 = Math.min(wi0, i)
      wi1 = Math.max(wi1, i)
      wj0 = Math.min(wj0, j)
      wj1 = Math.max(wj1, j)
      return 0
    })
    if (wi1 >= 0) {
      const wx = wi1 - wi0 + 1
      const window = fieldOver(wi0, wj0, wx, wj1 - wj0 + 1)
      fillEnds((l, dc, c) => window[l]![dc]![(Math.floor(c / nx) - wj0) * wx + (c % nx) - wi0]!)
    } else fillEnds(() => -1)
  } else fillEnds((l, dc, c) => rooms![l]![dc]![c]!)
  if (!starts.some((m) => m.size) || !goals.some((m) => m.size))
    fail("BUNDLE_DOES_NOT_FIT", rb, `path: "auto": no room for the bundle to leave the ${starts.some((m) => m.size) ? "far" : "start"} end's pads straight on any layer they are on`, "path")
  if (!rooms) {
    rooms = fieldOver(0, 0, nx, ny)
    opts.cache?.set(key, rooms)
  }
  // A fork's spine (opts.fork): where the bus doesn't fit, a point may still take the guide if the bus, widened by
  // the biggest island's room, fits with the islands left out: its lanes then split round them, in order.
  let R = rooms
  let pierced: Uint8Array[][] | undefined
  let islands: Island[] = []
  if (opts.fork && !split) {
    islands = forkIslands(srj, rb, layers, box, 2 * halfBundle)
    if (islands.length) {
      const skip = new Set(islands.flatMap((x) => x.members))
      const F = Math.max(...islands.map((x) => x.size)) / 2 + w / 2 + Math.max(rb.clearance, rb.rules.traceToHole)
      const wide = layers.map((l) => clearanceField(srj, rb, l, { nx, ny, at, h }, dMax + F, margin, all.map((v) => v.group), all.map(P0), opts.copper ?? [], skip))
      pierced = layers.map(() => ACROSS.map(() => new Uint8Array(nx * ny)))
      R = rooms.map((f, l) =>
        f.map((v, dc) => {
          const out = new Float32Array(v)
          for (let c = 0; c < out.length; c++)
            if (out[c]! < 0 && wide[l]![dc]![c]! >= 0) {
              out[c] = 0
              pierced![l]![dc]![c] = 1
            }
          return out
        }),
      )
    }
  }
  const full = rooms

  // Courtesy (src/quality.ts): copper in other pads' escape zones and over a chip's body on its pads' layer costs
  // extra per mm, so the guide neither hugs a chip's pins nor crosses it on top. Under it, on the other layer, is free.
  const nets = new Set(rb.connections.map((c) => c.name))
  const ownPad = (o: SimpleRouteJsonInput["obstacles"][number]) => o.connectedTo.some((c) => nets.has(c)) || [...startPads, ...endPads].some((q) => pointInShape(q.pos, obstacleShape(o), 1e-6))
  const { zones, bodies } = courtesyAreas(srj, ownPad, opts.quality)
  const courtesy = layers.map(() => new Float32Array(nx * ny))
  for (const [areas, cost] of [
    [zones, COURTESY_ZONE],
    [bodies, COURTESY_BODY],
  ] as const)
    for (const a of areas) {
      const r = Math.hypot(a.shape.width, a.shape.height) / 2
      const i0 = Math.max(0, Math.floor((a.shape.center.x - r - O.x) / h) - ix0)
      const i1 = Math.min(nx - 1, Math.ceil((a.shape.center.x + r - O.x) / h) - ix0)
      const j0 = Math.max(0, Math.floor((a.shape.center.y - r - O.y) / h) - iy0)
      const j1 = Math.min(ny - 1, Math.ceil((a.shape.center.y + r - O.y) / h) - iy0)
      for (const [l, name] of layers.entries()) {
        if (!a.layers.includes(name)) continue
        for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (inArea(at(i, j), a)) courtesy[l]![j * nx + i] = Math.max(courtesy[l]![j * nx + i]!, cost)
      }
    }

  // Runners-up (opts.avoid): the cells near a guide already found cost extra, on every layer. Not its first and last
  // straights, nor near its ends: every guide leaves the pads there, and a lead pushed sideways only makes long stubs.
  if (opts.avoid?.length) {
    const near = halfBundle + 1
    const free = 2 * halfBundle + 3
    for (const P of opts.avoid)
      for (let q = 1; q + 2 < P.length; q++) {
        const a = P[q]!
        const b = P[q + 1]!
        const i0 = Math.max(0, Math.floor((Math.min(a.x, b.x) - near - O.x) / h) - ix0)
        const i1 = Math.min(nx - 1, Math.ceil((Math.max(a.x, b.x) + near - O.x) / h) - ix0)
        const j0 = Math.max(0, Math.floor((Math.min(a.y, b.y) - near - O.y) / h) - iy0)
        const j1 = Math.min(ny - 1, Math.ceil((Math.max(a.y, b.y) + near - O.y) / h) - iy0)
        for (let j = j0; j <= j1; j++)
          for (let i = i0; i <= i1; i++)
            if (pointSegDist(at(i, j), a, b) <= near && dist(at(i, j), P[0]!) > free && dist(at(i, j), P[P.length - 1]!) > free) for (const c of courtesy) c[j * nx + i] = Math.max(c[j * nx + i]!, AVOID_COST)
      }
  }

  // A* over (layer, cell, heading, steps since the last turn), once per exit mode (outward, inward): a variant's
  // start and goal must leave the pads by the same rule, as stage 1 routes the whole bundle by one.
  const cells = nx * ny
  const KS = K + 1
  const nState = L * cells * 8 * KS
  if (nState > 8e7) fail("CONFIG_INVALID", rb, `path: "auto" can't search this board at a ${h} mm step (${nx}×${ny} cells on ${L} layers)`)
  const g = new Float32Array(nState)
  const from = new Int32Array(nState)
  const closed = new Uint8Array(nState)
  const sid = (l: number, c: number, d: number, k: number) => ((l * cells + c) * 8 + d) * KS + k
  const unpack = (s: number) => {
    const k = s % KS
    const d = Math.floor(s / KS) % 8
    const lc = Math.floor(s / KS / 8)
    return { k, d, c: lc % cells, l: Math.floor(lc / cells) }
  }
  const turnCost = 0.5 * h + TURN_COST
  const nearCost = 0.6
  // A layer neither end's pads are on costs a little more per mm, so the guide comes back once it is past what
  // it went under.
  // A layer neither end's pads are on costs a little more per mm, so the bus comes back once it's past what it
  // dived under. planAndRoute plans again at a higher cost when the route dips far, and keeps the better grade.
  const layerCost = layers.map((_, l) => (startLayers.includes(l) || endLayers.has(l) ? 0 : (opts.dipCost ?? DIP_COST)))
  const k0 = Math.max(0, K - halfK)
  let expanded = 0
  /** A search stopped at its bound (maxExpand) before it found a guide or ran out of states. */
  let stopped = false

  const search = (inward: boolean) => {
    const sm = starts.map((m) => new Map([...m].filter(([, e]) => e.v.inward === inward)))
    const gm = goals.map((m) => new Map([...m].filter(([, e]) => e.v.inward === inward)))
    if (!sm.some((m) => m.size) || !gm.some((m) => m.size)) return undefined
    g.fill(Infinity)
    from.fill(-1)
    closed.fill(0)
    // Heuristic: octile distance to the box around every goal cell.
    let gx0 = Infinity, gx1 = -Infinity, gy0 = Infinity, gy1 = -Infinity
    for (const m of gm)
      for (const kk of m.keys()) {
        const c = Math.floor(kk / 16)
        gx0 = Math.min(gx0, c % nx)
        gx1 = Math.max(gx1, c % nx)
        gy0 = Math.min(gy0, Math.floor(c / nx))
        gy1 = Math.max(gy1, Math.floor(c / nx))
      }
    const H = (c: number) => {
      const i = c % nx
      const j = Math.floor(c / nx)
      const dx = Math.max(0, gx0 - i, i - gx1)
      const dy = Math.max(0, gy0 - j, j - gy1)
      return h * (Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy))
    }
    const heap = new MinHeap()
    const startOf = new Map<number, End>()
    sm.forEach((m, l) => {
      for (const [kk, e] of m) {
        // The lead is straight already: it counts towards the straight a first turn or via row needs.
        const s0 = sid(l, Math.floor(kk / 16), Math.floor(kk / 2) % 8, k0)
        if (e.cost < g[s0]!) {
          g[s0] = e.cost
          startOf.set(s0, e)
          heap.push(s0, e.cost + H(Math.floor(kk / 16)))
        }
      }
    })
    const relax = (s: number, ns: number, cost: number, nc: number) => {
      const ng = g[s]! + cost
      if (ng < g[ns]! - 1e-6) {
        g[ns] = ng
        from[ns] = s
        heap.push(ns, ng + H(nc))
      }
    }
    // A goal reached is pushed once more as a terminal (id -1 - s) with its end's cost added; the first terminal popped wins.
    const budget = opts.maxExpand ?? Infinity
    const e0 = expanded
    while (heap.size) {
      if (expanded - e0 >= budget) {
        stopped = true
        return undefined
      }
      const top = heap.peekPriority()
      const s = heap.pop()
      if (s < 0) {
        const f = -1 - s
        const { c, d, l } = unpack(f)
        return { found: f, cost: top, start: (() => {
          let t = f
          while (from[t]! >= 0) t = from[t]!
          return startOf.get(t)!
        })(), goal: gm[l]!.get(endKey(c, d, inward))! }
      }
      if (closed[s]) continue
      closed[s] = 1
      expanded++
      const { k, d, c, l } = unpack(s)
      const e = gm[l]!.get(endKey(c, d, inward))
      if (e && k >= halfK) heap.push(-1 - s, g[s]! + e.cost)
      const ci = c % nx
      const cj = Math.floor(c / nx)
      for (const turn of [0, -1, 1]) {
        if (turn && k < K) continue
        const nd = (d + turn + 8) % 8
        const room = R[l]![nd % 4]!
        // A turn: the cross-section at the corner, in the new heading, must be clear too. A fork's spine turns
        // nowhere near its island: its parts jog out and back on one straight.
        if (turn && (room[c]! < 0 || (pierced && (pierced[l]![nd % 4]![c] || pierced[l]![d % 4]![c])))) continue
        const v = DIRS[nd]!
        const ni = ci + v.x
        const nj = cj + v.y
        if (ni < 0 || nj < 0 || ni >= nx || nj >= ny) continue
        const nc = nj * nx + ni
        const r = room[nc]!
        if (r < 0) continue
        const step = nd % 2 ? h * Math.SQRT2 : h
        const forked = pierced?.[l]![nd % 4]![nc] ? FORK_COST : 0
        relax(s, sid(l, nc, nd, turn ? 1 : Math.min(K, k + 1)), step * (1 + layerCost[l]! + courtesy[l]![nc]! + forked + nearCost * Math.max(0, 1 - r / margin)) + (turn ? turnCost : 0), nc)
      }
      // A layer change: a via row on a straight ahead. Its first half runs on this layer, its second on the new one,
      // both at the row's width.
      if (row && k >= halfK) {
        const v = DIRS[d]!
        const ei = ci + v.x * rowSteps
        const ej = cj + v.y * rowSteps
        if (ei < 0 || ej < 0 || ei >= nx || ej >= ny) continue
        for (let l2 = 0; l2 < L; l2++) {
          if (l2 === l) continue
          let ok = true
          for (let t = 1; t <= rowSteps && ok; t++) {
            const q = (cj + v.y * t) * nx + ci + v.x * t
            if (2 * t <= rowSteps + 1) ok = full[l]![d % 4]![q]! >= rowExtra
            if (ok && 2 * t >= rowSteps - 1) ok = full[l2]![d % 4]![q]! >= rowExtra
          }
          if (!ok) continue
          const nc = ej * nx + ei
          const step = (d % 2 ? h * Math.SQRT2 : h) * rowSteps
          relax(s, sid(l2, nc, d, k0), step + rowCost, nc)
        }
      }
    }
    return undefined
  }

  // The cheaper of the two modes; each search's trail is read back before the next one overwrites the arrays.
  let best: { cost: number; trail: { c: number; d: number; l: number }[]; start: End; goal: End } | undefined
  for (const inward of opts.mode === undefined ? [false, true] : [opts.mode]) {
    const res = search(inward)
    if (!res || (best && best.cost <= res.cost)) continue
    const trail: { c: number; d: number; l: number }[] = []
    for (let s = res.found; s >= 0; s = from[s]!) trail.push(unpack(s))
    trail.reverse()
    best = { cost: res.cost, trail, start: res.start, goal: res.goal }
  }
  if (!best)
    fail(
      "BUNDLE_DOES_NOT_FIT",
      rb,
      `path: "auto" found no corridor ${(2 * (dSplit + w / 2)).toFixed(2)} mm wide (plus ${rb.clearance} mm clearance each side) from ${fmt(S0)} to ${fmt(E0)} on ${split ? `${split.join(" and ")} at once (half the lanes on each)` : layers.join(" or ")}${L > 1 ? ", with or without a via row" : ""}${stopped ? ` (the ${+h.toFixed(3)} mm search stopped after ${opts.maxExpand} states)` : ""}; draw a path`,
      "path",
    )

  // States back to a polyline: the start's end point, one vertex per heading change, one in the middle of each
  // via row naming its new layer, and the far end's end point.
  const chosen = best!
  const { trail, start: startEnd, goal: goalEnd } = chosen
  const first = trail[0]!
  const pts: GuidedPt[] = [startEnd.pt]
  if (startEnd.lead > 1e-9) pts.push(at(first.c % nx, Math.floor(first.c / nx)))
  for (let i = 1; i < trail.length; i++) {
    const { c, d, l } = trail[i]!
    const prev = trail[i - 1]!
    if (l !== prev.l) {
      const a = at(prev.c % nx, Math.floor(prev.c / nx))
      const b = at(c % nx, Math.floor(c / nx))
      pts.push({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, layer: layers[l]! })
    }
    const next = trail[i + 1]
    if (next && next.d !== d) pts.push(at(c % nx, Math.floor(c / nx)))
  }
  pts.push(goalEnd.pt)
  // The islands the spine runs through: those its cross-section met where the whole bus didn't fit.
  let forks: ForkIsland[] | undefined
  if (pierced) {
    const hit = new Set<Island>()
    for (const { c, d, l } of trail) {
      if (!pierced[l]![d % 4]![c]) continue
      const q = at(c % nx, Math.floor(c / nx))
      const u = ACROSS[d % 4]!
      const a = add(q, mul(u, -dMax))
      const b = add(q, mul(u, dMax))
      for (const x of islands) if (x.layers.includes(layers[l]!) && pointSegDist(x.at, a, b) <= x.size / 2 + halfBundle) hit.add(x)
    }
    forks = [...hit].map((x) => ({ at: x.at, size: x.size, what: x.what }))
  }
  return {
    ...(forks ? { forks } : {}),
    path: tidy(pts),
    layer: layers[first.l]!,
    step: h,
    expanded,
    standoff: [standoff(startEnd.v), standoff(goalEnd.v)],
    exits: [startEnd.v.group.n, goalEnd.v.group.n],
    variants: [startEnd.v.id, goalEnd.v.id],
    inward: startEnd.v.inward,
    cost: chosen.cost,
  }
}

/** Drop repeated and collinear points (a layer-change vertex stays), so each vertex is a turn or a layer change. */
function tidy(pts: GuidedPt[]): GuidedPt[] {
  const out: GuidedPt[] = []
  for (const q of pts) {
    const last = out[out.length - 1]
    if (last && dist(last, q) < 1e-6) {
      if (q.layer) out[out.length - 1] = { ...last, layer: q.layer }
      continue
    }
    out.push(q)
  }
  for (let i = out.length - 2; i >= 1; i--) {
    const a = out[i - 1]!
    const b = out[i]!
    const c = out[i + 1]!
    if (!b.layer && Math.abs(cross(norm(sub(b, a)), norm(sub(c, b)))) < 1e-9 && dot(sub(b, a), sub(c, b)) > 0) out.splice(i, 1)
  }
  return out
}

/**
 * Split the lanes' pad pairs into the bundle's two ends: one pad of each pair at each end. First by
 * single-linkage (two chains of pads with a gap between them), else by a constrained 2-means. The first lane's
 * first pad is always at the start. Nearest-to-the-first-lane's-pads put pads of a long row at the wrong end
 * when the two ends are close or side by side.
 */
export function splitEnds(pads: Pad[][]): [Pad[], Pad[]] {
  const flip = linkageSplit(pads) ?? meansSplit(pads)
  return [pads.map((ps, k) => ps[flip[k] ? 1 : 0]!), pads.map((ps, k) => ps[flip[k] ? 0 : 1]!)]
}

/**
 * Single-linkage clustering of all the pads into two clusters (join the closest pads until two clusters are
 * left). Two ends that sit side by side (a chip's pin column next to a header column) are two tight chains with
 * a gap between them, which this finds where a 2-means split cuts across both. Undefined when some lane has
 * both pads in one cluster (an end that is itself spread wider than the gap between the ends).
 */
function linkageSplit(pads: Pad[][]): boolean[] | undefined {
  const pts = pads.flatMap(([a, b]) => [a!.pos, b!.pos])
  const n = pts.length
  const parent = pts.map((_, i) => i)
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)))
  const edges: [number, number, number][] = []
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) edges.push([dist(pts[i]!, pts[j]!), i, j])
  edges.sort((a, b) => a[0] - b[0])
  let clusters = n
  for (const [, i, j] of edges) {
    if (clusters <= 2) break
    const a = find(i)
    const b = find(j)
    if (a !== b) {
      parent[a] = b
      clusters--
    }
  }
  if (pads.some((_, k) => find(2 * k) === find(2 * k + 1))) return undefined
  // The first lane's first pad names the start.
  const start = find(0)
  return pads.map((_, k) => find(2 * k) !== start)
}

/** Constrained 2-means: each lane's pad pair goes to the nearer pair of centroids. */
function meansSplit(pads: Pad[][]): boolean[] {
  const all = pads.flat()
  let P = all[0]!.pos
  let Q = all[1]!.pos
  for (const x of all) for (const y of all) if (dist(x.pos, y.pos) > dist(P, Q)) [P, Q] = [x.pos, y.pos]
  const axis = sub(Q, P)
  let flip = pads.map(([a, b]) => dot(sub(a!.pos, P), axis) > dot(sub(b!.pos, P), axis))
  for (let it = 0; it < 50; it++) {
    const cA = centroid(pads.map((ps, k) => ps[flip[k] ? 1 : 0]!.pos))
    const cB = centroid(pads.map((ps, k) => ps[flip[k] ? 0 : 1]!.pos))
    const next = pads.map(([a, b]) => dist(b!.pos, cA) + dist(a!.pos, cB) < dist(a!.pos, cA) + dist(b!.pos, cB) - EPS)
    if (next.every((f, k) => f === flip[k])) break
    flip = next
  }
  // The first lane's first pad names the start, as before.
  if (flip[0]) flip = flip.map((f) => !f)
  return flip
}

/** Split the bundle's pads into its two ends and find how each is left. */
function endGroups(srj: SimpleRouteJsonInput, rb: ResolvedBundle, exits?: [Pt | undefined, Pt | undefined], fitStubs = false, inward = false): [EndGroup, EndGroup] {
  const pads = rb.connections.map((conn) => padsOf(srj, conn, rb, "direct", false))
  for (const [k, ps] of pads.entries())
    if (ps.length !== 2) fail("MULTI_DROP_NET", rb, `connection ${rb.connections[k]!.name} has ${ps.length} pad(s); path: "auto" needs one at each end`, rb.connections[k]!.name)
  const [A, B] = splitEnds(pads)
  const cA = centroid(A.map((q) => q.pos))
  const cB = centroid(B.map((q) => q.pos))
  const crowd: Crowd | undefined = inward ? undefined : padCrowd(srj)
  return [group(A, cA, cB, rb, crowd, exits?.[0], fitStubs), group(B, cB, cA, rb, crowd, exits?.[1], fitStubs)]
}

/**
 * Whether some pad of the bundle would leave into its own chip but is turned outward (padCrowd): a pin on the
 * side of a QFP that faces away from the far end. Then leaving inward, under the chip, is the other plan.
 */
export function hasInwardChoice(srj: SimpleRouteJsonInput, rb: ResolvedBundle): boolean {
  let groups: [EndGroup, EndGroup]
  try {
    groups = endGroups(srj, rb)
  } catch {
    return false
  }
  const crowd = padCrowd(srj)
  for (const [g, o] of [[groups[0], groups[1]], [groups[1], groups[0]]] as const) {
    const towards = norm(sub(o.c, g.c))
    for (const pad of g.pads) {
      try {
        const a = padExitDirection(pad, g.pads, towards, o.c, rb, false, crowd)
        const b = padExitDirection(pad, g.pads, towards, o.c, rb, false)
        if (dot(a, b) < 0) return true
      } catch {
        // an ambiguous pad decides nothing here
      }
    }
  }
  return false
}

function group(pads: Pad[], c: Pt, other: Pt, rb: ResolvedBundle, crowd: Crowd | undefined, exit?: Pt, fitStubs = false): EndGroup {
  const towards = norm(sub(other, c))
  const exitsOf = pads.map((pad) => padExitDirection(pad, pads, towards, other, rb, false, crowd))
  // Pads facing other ways than n (a corner) take their own leads first (src/corner.ts): the end is where those end.
  const leadsFor = (nu: Pt) =>
    cornerLeads(
      pads.map((pad, i) => ({ key: i, pos: pad.pos, e: exitsOf[i]!, half: pad.shape ? reachAlong(pad.shape, exitsOf[i]!) : 0, reach: (d: Pt) => (pad.shape ? reachAlong(pad.shape, d) : 0) })),
      nu,
      rb.pitch,
      minSegmentLength(rb.width),
    )
  const sum = exit ?? exitsOf.reduce((s, e) => add(s, e), { x: 0, y: 0 })
  let nu = norm(DIRS[octant(sum.x * sum.x + sum.y * sum.y > EPS ? sum : towards)]!)
  let leads = leadsFor(nu)
  // Pads on three sides: the average can face 135° off some of them; leave along the side that faces the other end
  // most and still lets every pad take a lead (the middle side: the other two become side pads).
  const classes = [...new Set(exitsOf.map((e) => octant(e)))]
  if (!exit && !leads && classes.length > 1) {
    const best = classes.map((k) => norm(DIRS[k]!)).sort((a, b) => dot(b, towards) - dot(a, towards)).find((d) => leadsFor(d))
    if (best) {
      nu = best
      leads = leadsFor(best)
    }
  }
  const lat = perpLeft(nu)
  let front = -Infinity
  let halfSpan = 0
  for (const [i, pad] of pads.entries()) {
    const lead = leads?.get(i)
    const q = lead ? leadEnd(lead) : pad.pos
    const r = lead ? 0 : pad.shape ? reachAlong(pad.shape, nu) : 0
    front = Math.max(front, dot(sub(q, c), nu) + r)
    halfSpan = Math.max(halfSpan, Math.abs(dot(sub(q, c), lat)))
  }
  return { pads, c, n: nu, front, halfSpan, offsets: fitStubs && !leads ? stubOffsets(pads, c, nu, towards, other, rb, crowd) : [-Infinity, Infinity] }
}

/**
 * The offsets an end's guide may start at (see EndGroup.offsets), assuming lanes take the pads' order across
 * the guide (as they do unless the far end swaps them). Unbounded when no pad faces off the guide, or when the
 * constraints conflict (the router then says which stub can't be built).
 */
function stubOffsets(pads: Pad[], c: Pt, n: Pt, towards: Pt, other: Pt, rb: ResolvedBundle, crowd: Crowd | undefined): [number, number] {
  const lat = perpLeft(n)
  const N = pads.length
  const dMax = ((N - 1) * rb.pitch) / 2
  const sorted = pads.map((pad) => ({ pad, l: dot(sub(pad.pos, c), lat) })).sort((a, b) => a.l - b.l)
  let lo = -Infinity
  let hi = Infinity
  for (const [i, { pad, l }] of sorted.entries()) {
    const e = padExitDirection(pad, pads, towards, other, rb, false, crowd)
    const along = dot(e, n)
    const side = dot(e, lat)
    if (along > 0.99 || along < -0.01 || Math.abs(side) < 0.1) continue
    // Sideways: the lane runs past the pad's edge (plus half a lane); diagonally: just on the pad's side.
    const need = along < 0.5 ? (pad.shape ? reachAlong(pad.shape, lat) : 0) + rb.width / 2 + 0.05 : 0.05
    const base = l + dMax - i * rb.pitch
    if (side > 0) lo = Math.max(lo, base + need)
    else hi = Math.min(hi, base - need)
  }
  return lo <= hi ? [lo, hi] : [-Infinity, Infinity]
}

/** Half a shape's extent along a unit direction. */
function reachAlong(s: RectShape, u: Pt): number {
  if (s.circle) return Math.min(s.width, s.height) / 2
  const r = ((s.rotation ?? 0) * Math.PI) / 180
  const ax = { x: Math.cos(r), y: Math.sin(r) }
  const ay = { x: -Math.sin(r), y: Math.cos(r) }
  return (Math.abs(dot(u, ax)) * s.width) / 2 + (Math.abs(dot(u, ay)) * s.height) / 2
}

function searchBox(rb: ResolvedBundle, S: Pt, E: Pt, halfBundle: number) {
  const o = rb.rules.outline
  const inset = halfBundle + rb.rules.boardEdge
  // The board, cut down to a window around the two ends: a detour wider than this isn't worth a guide.
  const reach = Math.max(10, 0.6 * dist(S, E))
  return {
    minX: Math.max(Math.min(...o.map((q) => q.x)) + inset, Math.min(S.x, E.x) - reach),
    maxX: Math.min(Math.max(...o.map((q) => q.x)) - inset, Math.max(S.x, E.x) + reach),
    minY: Math.max(Math.min(...o.map((q) => q.y)) + inset, Math.min(S.y, E.y) - reach),
    maxY: Math.min(Math.max(...o.map((q) => q.y)) - inset, Math.max(S.y, E.y) + reach),
  }
}

interface Island {
  /** srj.obstacles indices. */
  members: number[]
  at: Pt
  /** Its longest side (mm). */
  size: number
  layers: string[]
  what: string
}

/**
 * The islands a fork's spine may run through (AutoPathOptions.fork): obstacles in the search window chained where
 * no lane fits between them (gap under a lane's width plus clearance both sides), each chain no bigger than
 * `maxSize` across (the bus's width), on the layers the planner uses. Another net's pads, holes and vias; never the
 * bundle's own pads, pours or anything touching the window's edge (a wall, not an island).
 */
function forkIslands(srj: SimpleRouteJsonInput, rb: ResolvedBundle, layers: string[], box: { minX: number; maxX: number; minY: number; maxY: number }, maxSize: number): Island[] {
  const names = rb.connections.map((c) => c.name)
  const sameNet = netMatcher(srj)
  const gap = rb.width + 2 * Math.max(rb.clearance, rb.rules.traceToHole)
  const items: { i: number; x0: number; x1: number; y0: number; y1: number; layers: string[] }[] = []
  for (const [i, o] of srj.obstacles.entries()) {
    if (o.isCopperPour || o.connectedTo.some((n) => names.some((m) => sameNet(n, m)))) continue
    const ls = o.isNonPlatedHole ? layers : o.layers.filter((l) => layers.includes(l))
    if (!ls.length) continue
    const sh = obstacleShape(o)
    const t = ((sh.rotation ?? 0) * Math.PI) / 180
    const hx = (Math.abs(Math.cos(t)) * sh.width + Math.abs(Math.sin(t)) * sh.height) / 2
    const hy = (Math.abs(Math.sin(t)) * sh.width + Math.abs(Math.cos(t)) * sh.height) / 2
    const it = { i, x0: sh.center.x - hx, x1: sh.center.x + hx, y0: sh.center.y - hy, y1: sh.center.y + hy, layers: ls }
    if (it.x1 < box.minX - gap || it.x0 > box.maxX + gap || it.y1 < box.minY - gap || it.y0 > box.maxY + gap) continue
    items.push(it)
  }
  const parent = items.map((_, k) => k)
  const find = (k: number): number => (parent[k] === k ? k : (parent[k] = find(parent[k]!)))
  // Sorted by left edge, so each item meets only those that start before it ends (plus the gap).
  const order = items.map((_, k) => k).sort((a, b) => items[a]!.x0 - items[b]!.x0)
  for (let a = 0; a < order.length; a++) {
    const p = items[order[a]!]!
    for (let b = a + 1; b < order.length; b++) {
      const q = items[order[b]!]!
      if (q.x0 > p.x1 + gap) break
      if (q.y0 > p.y1 + gap || p.y0 > q.y1 + gap || !p.layers.some((l) => q.layers.includes(l))) continue
      parent[find(order[a]!)] = find(order[b]!)
    }
  }
  const groups = new Map<number, number[]>()
  items.forEach((_, k) => groups.set(find(k), [...(groups.get(find(k)) ?? []), k]))
  const out: Island[] = []
  for (const ks of groups.values()) {
    const g = ks.map((k) => items[k]!)
    const x0 = Math.min(...g.map((q) => q.x0))
    const x1 = Math.max(...g.map((q) => q.x1))
    const y0 = Math.min(...g.map((q) => q.y0))
    const y1 = Math.max(...g.map((q) => q.y1))
    const size = Math.max(x1 - x0, y1 - y0)
    if (size > maxSize || x0 < box.minX || x1 > box.maxX || y0 < box.minY || y1 > box.maxY) continue
    const holes = g.filter((q) => srj.obstacles[q.i]!.isNonPlatedHole).length
    const kind = holes === g.length ? "hole" : holes ? "obstacle" : "pad"
    const what = `${g.length > 1 ? `${g.length} ${kind}s` : `a ${kind}`} ${size.toFixed(1)} mm across, at ${fmt({ x: (x0 + x1) / 2, y: (y0 + y1) / 2 })}`
    out.push({ members: g.map((q) => q.i), at: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 }, size, layers: [...new Set(g.flatMap((q) => q.layers))], what })
  }
  return out
}

/** Unit vectors across the bundle for each heading class (heading index mod 4: →, ↗, ↑, ↖). */
const ACROSS: Pt[] = [
  { x: 0, y: 1 },
  { x: -Math.SQRT1_2, y: Math.SQRT1_2 },
  { x: 1, y: 0 },
  { x: Math.SQRT1_2, y: Math.SQRT1_2 },
]

/**
 * Per heading class and lattice point, how much room the bundle's cross-section there has (mm beyond what it
 * needs): the segment through the point, square to the heading, that the lane centres span, must keep half a
 * lane width plus clearance (and half a lattice step, for what lies between two points) from other nets' pads,
 * holes and copper and from the board edge. Negative where it would break a clearance. The bundle's own pads
 * count too, except in front of each end, where its stubs fan in.
 */
function clearanceField(
  srj: SimpleRouteJsonInput,
  rb: ResolvedBundle,
  layer: string,
  grid: { nx: number; ny: number; at: (i: number, j: number) => Pt; h: number },
  dMax: number,
  margin: number,
  ends: EndGroup[],
  points: Pt[],
  copper: NonNullable<AutoPathOptions["copper"]>,
  /** Obstacles (srj.obstacles indices) left out: the islands a spine may fork round. */
  skip?: Set<number>,
): Float32Array[] {
  const { nx, ny, at, h } = grid
  const w = rb.width
  const halfBundle = dMax + w / 2
  const rooms = ACROSS.map(() => new Float32Array(nx * ny).fill(margin))
  const halfStep = ACROSS.map((_, dc) => (dc % 2 ? (h * Math.SQRT2) / 2 : h / 2))
  const p0 = at(0, 0)
  const names = rb.connections.map((c) => c.name)
  const sameNet = netMatcher(srj)
  const own = (net: string) => names.some((n) => sameNet(net, n))
  // The bundle's own pads (their obstacles may not name the lanes' connections).
  const ownPads = ends.flatMap((g) => g.pads.map((q) => q.pos))
  // In front of an end, between its pads and where the guide starts: the stubs' fan, not the trunk's way.
  const fan = (q: Pt) =>
    ends.some((g, k) => {
      const d = sub(q, g.c)
      const along = dot(d, g.n)
      const across = Math.abs(dot(d, perpLeft(g.n)))
      return along > g.front - 1e-6 - halfBundle && along <= dot(sub(points[k]!, g.c), g.n) + halfBundle + h && across <= Math.max(g.halfSpan, halfBundle) + h
    })
  const mark = (minX: number, maxX: number, minY: number, maxY: number, need: number, d: (a: Pt, b: Pt) => number, skipFan: boolean) => {
    // A cross-section can come no closer than the point's own distance less dMax: far points are skipped.
    const far = dMax + need + margin + h
    const reach = need + halfBundle + margin + h
    const i0 = Math.max(0, Math.floor((minX - reach - p0.x) / h))
    const i1 = Math.min(nx - 1, Math.ceil((maxX + reach - p0.x) / h))
    const j0 = Math.max(0, Math.floor((minY - reach - p0.y) / h))
    const j1 = Math.min(ny - 1, Math.ceil((maxY + reach - p0.y) / h))
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const k = j * nx + i
        const q = at(i, j)
        if (d(q, q) >= far) continue
        if (skipFan && fan(q)) continue
        for (let dc = 0; dc < 4; dc++) {
          const u = ACROSS[dc]!
          const r = d(add(q, mul(u, -dMax)), add(q, mul(u, dMax))) - need - halfStep[dc]!
          if (r < rooms[dc]![k]!) rooms[dc]![k] = r
        }
      }
  }
  for (const [oi, o] of srj.obstacles.entries()) {
    if (o.isCopperPour || skip?.has(oi)) continue
    if (!o.isNonPlatedHole && !o.layers.includes(layer)) continue
    const s = obstacleShape(o)
    const need = w / 2 + (o.isNonPlatedHole ? rb.rules.traceToHole : rb.clearance)
    const ext = Math.hypot(s.width, s.height) / 2
    mark(s.center.x - ext, s.center.x + ext, s.center.y - ext, s.center.y + ext, need, (a, b) => segShapeDist(a, b, s), o.connectedTo.some(own) || ownPads.some((q) => pointInShape(q, s, 1e-6)))
  }
  for (const t of traceIndex(srj, rb.rules.existingViaDiameter).items) {
    if (t.layer !== layer) continue
    const need = w / 2 + rb.clearance + t.width / 2
    mark(Math.min(t.a.x, t.b.x), Math.max(t.a.x, t.b.x), Math.min(t.a.y, t.b.y), Math.max(t.a.y, t.b.y), need, (a, b) => segSegDist(a, b, t.a, t.b), own(t.connection))
  }
  for (const t of copper) {
    if (t.layer !== layer) continue
    const need = w / 2 + rb.clearance + t.width / 2
    mark(Math.min(t.a.x, t.b.x), Math.max(t.a.x, t.b.x), Math.min(t.a.y, t.b.y), Math.max(t.a.y, t.b.y), need, (a, b) => segSegDist(a, b, t.a, t.b), own(t.connection))
  }
  // The board edge: both ends of the cross-section inside, and the edge kept clear of it.
  const outline = rb.rules.outline
  const edge = w / 2 + rb.rules.boardEdge
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const q = at(i, j)
      const k = j * nx + i
      let d0 = Infinity
      for (let e = 0; e < outline.length; e++) d0 = Math.min(d0, segDist(q, outline[e]!, outline[(e + 1) % outline.length]!))
      if (d0 >= dMax + edge + margin + h && pointInPolygon(q, outline)) continue
      for (let dc = 0; dc < 4; dc++) {
        const u = ACROSS[dc]!
        const a = add(q, mul(u, -dMax))
        const b = add(q, mul(u, dMax))
        if (!pointInPolygon(a, outline) || !pointInPolygon(b, outline)) {
          rooms[dc]![k] = -1
          continue
        }
        let d = Infinity
        for (let e = 0; e < outline.length; e++) d = Math.min(d, segSegDist(a, b, outline[e]!, outline[(e + 1) % outline.length]!))
        const r = d - edge - halfStep[dc]!
        if (r < rooms[dc]![k]!) rooms[dc]![k] = r
      }
    }
  return rooms
}

function segDist(q: Pt, a: Pt, b: Pt) {
  const ab = sub(b, a)
  const L2 = dot(ab, ab)
  const t = L2 < 1e-12 ? 0 : Math.max(0, Math.min(1, dot(sub(q, a), ab) / L2))
  return dist(q, add(a, mul(ab, t)))
}

const fmt = (q: Pt) => `(${q.x.toFixed(2)}, ${q.y.toFixed(2)})`

/** Binary min-heap of state ids by priority. */
class MinHeap {
  private ids: number[] = []
  private pri: number[] = []
  get size() {
    return this.ids.length
  }
  /** The priority of the next id `pop` returns. */
  peekPriority(): number {
    return this.pri[0]!
  }
  push(id: number, p: number) {
    const ids = this.ids
    const pri = this.pri
    let i = ids.length
    ids.push(id)
    pri.push(p)
    while (i > 0) {
      const up = (i - 1) >> 1
      if (pri[up]! <= p) break
      ids[i] = ids[up]!
      pri[i] = pri[up]!
      i = up
    }
    ids[i] = id
    pri[i] = p
  }
  pop(): number {
    const ids = this.ids
    const pri = this.pri
    const top = ids[0]!
    const lastId = ids.pop()!
    const lastP = pri.pop()!
    const n = ids.length
    if (n) {
      let i = 0
      for (;;) {
        let c = 2 * i + 1
        if (c >= n) break
        if (c + 1 < n && pri[c + 1]! < pri[c]!) c++
        if (pri[c]! >= lastP) break
        ids[i] = ids[c]!
        pri[i] = pri[c]!
        i = c
      }
      ids[i] = lastId
      pri[i] = lastP
    }
    return top
  }
}

/**
 * How far a bus's lane order is from routable without crossings (brief D-033), over every pair of ways to leave its
 * ends. Along any strip of lanes (bends, dives and via rows included) the lane on the left of the way they travel
 * stays on the left, so the lanes must leave one end left to right (looking along its exit) in the order they reach
 * the other (looking along the way they arrive): every pair the other way round must cross. Undefined when the ends
 * have no exit pair to compare.
 */
export function laneOrderCrossings(srj: SimpleRouteJsonInput, rb: ResolvedBundle, variants: [EndVariant[], EndVariant[]]): LaneOrder | undefined {
  const N = rb.connections.length
  const orderOf = (g: EndGroup, dirAlong: Pt) => {
    const left = perpLeft(dirAlong)
    return rb.connections.map((_, k) => k).sort((i, j) => dot(sub(g.pads[j]!.pos, g.c), left) - dot(sub(g.pads[i]!.pos, g.c), left))
  }
  let best: { inv: number; a: EndGroup; b: EndGroup; oa: number[]; ob: number[] } | undefined
  const seen = new Set<string>()
  for (const a of variants[0])
    for (const b of variants[1]) {
      if (a.inward !== b.inward || a.group.pads.length !== N || b.group.pads.length !== N) continue
      const key = `${octant(a.group.n)}|${octant(b.group.n)}|${a.inward}`
      if (seen.has(key)) continue
      seen.add(key)
      const oa = orderOf(a.group, a.group.n)
      const ob = orderOf(b.group, mul(b.group.n, -1))
      const inv = inversions(oa, ob)
      if (!best || inv < best.inv) best = { inv, a: a.group, b: b.group, oa, ob }
    }
  if (!best) return undefined
  const { a, b, oa, ob } = best
  const partOf = (g: EndGroup) => {
    const names = new Set(g.pads.map((p) => pinLabel(srj, p).split(".")[0]!))
    return names.size === 1 ? [...names][0]! : undefined
  }
  return {
    crossings: best.inv,
    pairs: (N * (N - 1)) / 2,
    parts: [partOf(a), partOf(b)],
    start: oa.map((k) => pinLabel(srj, a.pads[k]!)),
    end: ob.map((k) => pinLabel(srj, b.pads[k]!)),
    wireEnd: ob.map((_, i) => pinLabel(srj, a.pads[oa[i]!]!)),
  }
}

/** Pairs of items in `a` that `b` holds the other way round. */
function inversions(a: number[], b: number[]): number {
  const rank = new Map(b.map((k, i) => [k, i]))
  let n = 0
  for (let i = 0; i < a.length; i++) for (let j = i + 1; j < a.length; j++) if (rank.get(a[i]!)! > rank.get(a[j]!)!) n++
  return n
}

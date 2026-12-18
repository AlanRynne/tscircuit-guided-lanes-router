import { count, seedTimed, stage, timing } from "./perf"
import { type Pt, type RectShape, dist, pointSegDist, removeCollinear, segSegDist, segShapeDist } from "./geometry"
import { locateTap, nodeOrders, treeParents } from "./order"
import type { GuidedPt, PlanAttempt } from "./types"

/**
 * Stage 2: find the tree of paths a tap bundle follows.
 *
 * The drawn path and branches are only guides. The planner lays a grid of horizontal and vertical
 * lines over the board (through every pad, every guide vertex and the bundle's end) and grows a tree
 * from the end, one line at a time:
 *
 * - A line leaves its pad square (its tap) and either lands on the tree there or starts a new run
 *   that ends on the tree. Once on the tree it follows it to the end.
 * - A run carrying n lines costs length × n^(1 − merge) per mm: sharing is cheaper than running
 *   apart, so lines merge early and stay grouped (merge = 0 is plain shortest paths). Runs along a
 *   guide cost `guideWeight` times as much; every bend costs `bendCost`.
 * - The run's width grows with the lines it carries and must clear every obstacle; a new run may
 *   not cross or crowd the tree, only meet it square, away from its bends.
 *
 * Lines are routed farthest first, then ripped up and rerouted until nothing changes. The result is
 * a trunk and branches in the shape `routeBundle` takes, plus where each line taps the tree.
 */

export interface TreeStart {
  key: string
  pos: Pt
  /** Half the pad's extent along a unit direction. */
  half: (e: Pt) => number
  /** Obstacles on the line's own net, ignored while clearing its exit. */
  own: Set<number>
  /**
   * The line's net runs on the other layer: instead of leaving the pad it starts from a via on that
   * copper. The via may sit on any grid node of `segs` that the line can reach straight from its pad
   * along the same copper, at least `minDist` from the pad, and where `ok` says the via fits.
   */
  via?: { d: number; cost: number; segs: { a: Pt; b: Pt }[]; minDist: number; ok: (p: Pt) => boolean }
  /** With layers: the layers (indices into `TreeLayers.names`) the pad is on; its line leaves it on one of them. Default: the base layer. */
  layers?: number[]
  /** The pad's layers by name (the guides planner: a line taps a straight on one of them, else through a via). */
  layerNames?: string[]
}

/**
 * The search planner's layer dimension. Without it the grid is one layer (the bundle's) and nothing
 * here changes. With it, every grid node exists once per layer; a run may change layer through a via
 * row (each of its lines gets a via), which the planner sizes with `row` and charges `viaCost` per line.
 */
export interface TreeLayers {
  /** Layer names, e.g. ["top", "bottom"]. */
  names: string[]
  /** The layer the bundle ends on (its end pads' layer): the tail and the end are on it. */
  base: number
  /** Per obstacle (aligned with `TreeProblem.obstacles`): a bit per layer it is on (bit l for layer l). */
  obstacleMask: number[]
  /** Per copper segment (aligned with `TreeProblem.copper`): its layer. */
  copperLayer: number[]
  /** Per guide (aligned with `TreeProblem.guides`), per segment: its layer. A guide only makes runs cheaper on its own layer. */
  guideLayers: number[][]
  /** What one line's via costs, in mm of run: `viaCost` plus the via barrel's length when the stackup is known. */
  viaCost: number
  /**
   * The via row a block of `lanes` lanes takes where it changes layer: the path length it takes (widening,
   * rows, rejoin) and the bundle's half width across it. From `placeViaRow` (src/viarow.ts) once wired.
   */
  row: (lanes: number) => { length: number; halfWidth: number }
  /** Extra check at a via row's centre, e.g. clear of pads and other nets' vias on every layer. */
  ok?: (at: Pt, lanes: number) => boolean
  /** The layer lines leave their pads on, when a start says none (and vias sites' layer). Default `base`. */
  start?: number
  /**
   * Layer changes only on the trunk past every tap and merge (what stage 1 routed before layer changes in
   * tap trees): only the first line placed (it makes the trunk) may change layer, and nothing joins or taps
   * downstream of a via row or within half a row before it. The router no longer sets it.
   */
  trunkOnly?: boolean
}

export interface TreeProblem {
  starts: TreeStart[]
  /** Where the bundle ends (the guide path's last point) and the unit direction it arrives in. */
  end: Pt
  endDir: Pt
  /** Length of the fixed straight run into the end. */
  tail: number
  obstacles: RectShape[]
  /** Copper already on the layer: segments with half their width. */
  copper: { a: Pt; b: Pt; half: number }[]
  guides: Pt[][]
  width: number
  pitch: number
  clearance: number
  /** Longest square exit from a pad (its uncoupled stub). */
  maxLeg: number
  /**
   * Shortest straight between bends, and between a bend and a merge, on a run whose block carries n
   * lanes. Stage 1 cuts every corner of a branch for its whole block (the trunk for all lanes), so a
   * branch of a few lines turns in far less room than the trunk.
   */
  minRun: (n: number) => number
  /** Shortest straight ahead of a tap (the jog onto the lane and a minimum segment), for n lanes. */
  tapRun: (n: number) => number
  /** Shortest straight behind a tap, back to a bend (half a corner cut), for n lanes. */
  tapBack: (n: number) => number
  /** Shortest exit beyond the pad edge, to the lane: a minimum segment and the 45° jog. */
  exitBase: number
  /** The 45° jog onto the lane, and the longest a stub may run outside the bundle. */
  jog: number
  maxUncoupled: number
  /**
   * Fixed pins: the order the lanes must have at the end (as stage 1 lists it, index 0 rightmost looking
   * along the trunk). The planner only builds trees that deliver it. Omit to let the tree choose.
   */
  endOrder?: string[]
  bounds: { minX: number; maxX: number; minY: number; maxY: number }
  /** Where the lanes fan out from the end to their pads: no run may pass through it. */
  endZone?: { minX: number; maxX: number; minY: number; maxY: number }
  /**
   * Stage 1 on a finished tree: the key of a line it can't route, if any. The planner moves that line
   * off its join and tries again, so a plan is only returned once stage 1 accepts it.
   */
  validate?: (plan: { path: Pt[]; branches: Pt[][]; tapPoints: Record<string, Pt>; vias: Record<string, Pt> }) => string | undefined
  merge: number
  guideWeight: number
  /**
   * Courtesy areas (src/quality.ts `courtesyAreas`): a run through one pays `cost` more per mm of run, on the
   * layers in `layers` (a bit per layer index; one-layer grids are index 0). Other parts' pad zones and bodies.
   */
  courtesy?: { box: { minX: number; maxX: number; minY: number; maxY: number }; layers: number; cost: number; inside: (q: Pt) => boolean }[]
  /** Place lines nearest the end first instead of farthest first (the same as `seed: "nearest"`). */
  nearestFirst?: boolean
  /**
   * The order lines are first placed in: farthest from the end first (default), nearest first, nearest
   * a guide first, or a shuffle from a numeric seed (deterministic). See `seedOrder`.
   */
  seed?: TreeSeed
  /**
   * 45° runs: besides horizontal and vertical, runs may go diagonally where the grid allows an exact 45°
   * step, turning by 45° or 90°, and merge into a run at 45° as well as square. Pad exits and taps stay square.
   */
  diagonal?: boolean
  /**
   * Branch rip-up rounds: take out every line of a branch (and the branches on it) and reroute them
   * together, farthest first; keep the result if the tree got cheaper. Default 0.
   */
  branchRounds?: number
  /** Reroute in the reverse order of placement (see `TreeOptions.thorough`). */
  thorough?: boolean
  bendCost: number
  step: number
  rounds: number
  /** Plan on several layers (see TreeLayers). Omit for the bundle's layer alone. */
  layers?: TreeLayers
  /**
   * The cost of the best plan another seed already found. A build whose tree costs more than
   * BOUND_SLACK times this, as its lines go in or once it is built, gives up (PlanBounded): fitting it to
   * the pins only adds cost, and the cheapest plan wins anyway.
   */
  bound?: number
}

export interface TreePlan {
  /** The order the tree delivers the lanes in at the end (index 0 rightmost, looking along the trunk). */
  order: string[]
  /** With layers, every vertex carries the layer of the segment it starts (`GuidedPt`); a layer change is a vertex. */
  path: GuidedPt[]
  branches: GuidedPt[][]
  /** Where each line taps the tree, by connection name. */
  tapPoints: Record<string, Pt>
  /** Bends on the way to a tap, by connection name (the guides planner's L-shaped joins). */
  approach?: Record<string, Pt[]>
  /** The via each line starts from, by connection name (only lines that start from a via). */
  vias?: Record<string, Pt>
  /**
   * Same-net stubs (the guides planner), by connection name: a net with several pads away from the
   * bundle's end taps the tree at one of them, and each other pad is joined to the nearest joined pad
   * by a polyline from that pad to the new one. Stage 1 sees the lane without those pads.
   */
  joins?: Record<string, Pt[][]>
  /** Total cost of the tree, in mm-equivalents. */
  cost: number
  /** Rip-up rounds run. */
  rounds: number
  /** Guides planner only: the `maxUncoupled` (mm) the plan was made with. Wider than the bus's if the default failed and the planner retried wider. */
  maxUncoupledUsed?: number
  /**
   * The connections in the order of their end pads (set by planBundle). With fixed pins it equals
   * `order`; with free pins, wiring `order[i]` to the pad `slots[i]` is wired to gives this tree.
   */
  slots?: string[]
  /** Each planner run, in order, that led to this plan (the report's `tree.attempts`). */
  attempts?: PlanAttempt[]
}

export type TreeSeed = "farthest" | "nearest" | "guide" | number

/** Fixed pins: the seeds tried, in order. The guide seed most often wins, so it goes first and sets the bound. */
export const TREE_SEEDS_FIXED: TreeSeed[] = ["guide", "farthest", "nearest"]
/**
 * How far a seed's tree may cost more than the best plan before its build gives up. Pin fitting only adds
 * cost, but rip-up rounds can take back more than a tenth (tests/planner-bound.test.ts: 70 → 60), so this
 * may keep a dearer plan than a full run would; on the 111 fixtures every plan stays the same. 1.25 kept
 * STAGGER-AUTO's losing seeds running (13 s instead of 8).
 */
export const BOUND_SLACK = 1.1
/** Reroutes stage 1 may ask for before a tree counts as unfit, per line. 3 gave the same plans on every fixture; losing seeds spent seconds on the last third. */
const VALIDATE_TRIES = 2

/** The seeds a thorough plan tries, cheapest kept: farthest first, nearest first, nearest a guide first, two shuffles. */
export const TREE_SEEDS: TreeSeed[] = ["farthest", "nearest", "guide", 1, 2]

/**
 * The order to place lines in, for a seed. Ties go by position, not by index, so the plan doesn't
 * depend on how the pins happen to be wired; a shuffle starts from that order too.
 */
export function seedOrder(P: Pick<TreeProblem, "starts" | "end" | "guides" | "nearestFirst" | "seed">): number[] {
  const seed = P.seed ?? (P.nearestFirst ? "nearest" : "farthest")
  const m = (i: number) => Math.abs(P.starts[i]!.pos.x - P.end.x) + Math.abs(P.starts[i]!.pos.y - P.end.y)
  const g = (i: number) => Math.min(Infinity, ...P.guides.flatMap((line) => line.slice(0, -1).map((a, k) => pointSegDist(P.starts[i]!.pos, a, line[k + 1]!))))
  const key = seed === "nearest" ? (i: number) => m(i) : seed === "guide" ? (i: number) => g(i) * 1e3 - m(i) : (i: number) => -m(i)
  const out = P.starts.map((_, i) => i).sort((a, b) => key(a) - key(b) || P.starts[a]!.pos.x - P.starts[b]!.pos.x || P.starts[a]!.pos.y - P.starts[b]!.pos.y)
  if (typeof seed === "number") {
    // mulberry32: small, fast and the same everywhere.
    let s = (seed * 0x9e3779b9) >>> 0
    const rnd = () => {
      s = (s + 0x6d2b79f5) >>> 0
      let t = s
      t = Math.imul(t ^ (t >>> 15), t | 1)
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1))
      ;[out[i], out[j]] = [out[j]!, out[i]!]
    }
  }
  return out
}

export class TreePlanError extends Error {
  constructor(
    readonly key: string,
    message: string,
    /** "order": no tree delivers the fixed pin order. */
    readonly kind: "route" | "order" = "route",
  ) {
    super(message)
  }
}

/** A seed's build cost more than `TreeProblem.bound`: another seed already has the cheaper plan. */
export class PlanBounded extends TreePlanError {}

/**
 * Headings: 0–3 run along the grid (east, north, west, south), 4–7 diagonally (NE, NW, SW, SE), only
 * with 45° runs. OCT is each heading's angle in eighths of a turn, so turns compare across both kinds.
 */
const DX = [1, 0, -1, 0, 1, -1, -1, 1]
const DY = [0, 1, 0, -1, 1, 1, -1, -1]
const OCT = [0, 2, 4, 6, 1, 3, 5, 7]
const FROM_OCT = [0, 4, 1, 5, 2, 6, 3, 7]
/** The turn between two headings, in eighths of a turn (0–4). */
const turnOf = (a: number, b: number) => {
  const t = Math.abs(OCT[a]! - OCT[b]!)
  return t > 4 ? 8 - t : t
}
const rotate = (d: number, eighths: number) => FROM_OCT[(OCT[d]! + eighths + 8) % 8]!
const opposite = (d: number) => rotate(d, 4)
const perpendicular = (a: number, b: number) => turnOf(a, b) === 2
const bit = (d: number) => 1 << d
/** A node no band covers: every heading may cross it. */
const OPEN = 255
/** Whether a and b cross at a point inside both (they never overlap: grid edges meet only at nodes). */
const crosses = (a: Pt, b: Pt, c: Pt, d: Pt) => {
  const o = (p: Pt, q: Pt, r: Pt) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x)
  const d1 = o(c, d, a)
  const d2 = o(c, d, b)
  const d3 = o(a, b, c)
  const d4 = o(a, b, d)
  const e = 1e-9
  return ((d1 > e && d2 < -e) || (d1 < -e && d2 > e)) && ((d3 > e && d4 < -e) || (d3 < -e && d4 > e))
}
const dirIndex = (v: Pt) => (Math.abs(v.x) > Math.abs(v.y) ? (v.x > 0 ? 0 : 2) : v.y > 0 ? 1 : 3)

function axisCoords(must: number[], lo: number, hi: number, anchor: number, h: number) {
  const m = [...new Set(must.filter((v) => v >= lo - 1e-9 && v <= hi + 1e-9).map((v) => Math.round(v * 1e6) / 1e6))].sort((a, b) => a - b)
  const out = [...m]
  for (let v = anchor + Math.ceil((lo - anchor) / h - 1e-9) * h; v <= hi + 1e-9; v += h) {
    const r = Math.round(v * 1e6) / 1e6
    if (!m.some((q) => Math.abs(q - r) < 0.4 * h)) out.push(r)
  }
  return [...new Set(out)].sort((a, b) => a - b)
}

const lowerBound = (a: number[], v: number) => {
  let lo = 0
  let hi = a.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (a[mid]! < v) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** A binary min-heap of (cost, id). */
class Heap {
  private c: number[] = []
  private i: number[] = []
  get size() {
    return this.c.length
  }
  push(cost: number, id: number) {
    const c = this.c
    const ids = this.i
    let k = c.length
    c.push(cost)
    ids.push(id)
    while (k > 0) {
      const p = (k - 1) >> 1
      if (c[p]! <= cost) break
      c[k] = c[p]!
      ids[k] = ids[p]!
      k = p
    }
    c[k] = cost
    ids[k] = id
  }
  peek() {
    return this.c[0]!
  }
  /** The cost of the entry `pop` last took. */
  popped = 0
  /** Take the cheapest entry: returns its id, its cost is `popped` (no tuple per pop: this is the search's hot path). */
  pop(): number {
    const c = this.c
    const ids = this.i
    this.popped = c[0]!
    const top = ids[0]!
    const lc = c.pop()!
    const li = ids.pop()!
    const n = c.length
    if (n) {
      let k = 0
      for (;;) {
        let m = 2 * k + 1
        if (m >= n) break
        if (m + 1 < n && c[m + 1]! < c[m]!) m++
        if (c[m]! >= lc) break
        c[k] = c[m]!
        ids[k] = ids[m]!
        k = m
      }
      c[k] = lc
      ids[k] = li
    }
    return top
  }
}

interface Line {
  start: number
  /** Exit direction from the pad, its length, and the grid nodes from the pad to the tap node. */
  e: number
  legLen: number
  leg: number[]
  /** Which of the start's sites it leaves from (0 is the pad, unless the start leaves from vias). */
  site: number
  /** Tap node first, then every node to the end. */
  nodes: number[]
  /** How it meets the tree (see `candidate`). */
  join?: string
}


/**
 * A corner needs room for the lanes it will carry. Sized for every lane (the trunk's corners are cut for
 * all of them, and the outer lane swings out at a cut) the tree is safe for stage 1 but can be much dearer
 * where a branch has to dogleg through narrow gaps: its corners carry only the lines that join it, at
 * most the lines not yet in the tree. Plan both ways; the per-run sizing is taken only when it saves
 * enough to be worth the risk (a branch's corner that later becomes part of the trunk), and when it
 * finds no tree, or one stage 1 refuses, the all-lanes tree stands.
 */
export function planTree(P: TreeProblem): TreePlan {
  if (!timing()) return planTreeTimed(P)
  const t0 = performance.now()
  let ok = false
  try {
    const plan = stage("plan", () => planTreeTimed(P))
    ok = true
    return plan
  } finally {
    seedTimed(String(P.seed ?? "farthest"), performance.now() - t0, ok)
  }
}

function planTreeTimed(P: TreeProblem): TreePlan {
  if (!P.diagonal) return planTreeOnce(P)
  // 45° runs share more and turn less, but a long diagonal can leave a later line no tap that works;
  // that seed then plans square.
  try {
    return planTreeOnce(P)
  } catch (err) {
    if (!(err instanceof TreePlanError) || err.kind !== "route" || err instanceof PlanBounded) throw err
    return planTreeOnce({ ...P, diagonal: false })
  }
}

function planTreeOnce(P: TreeProblem): TreePlan {
  const strict = planTreeWith(P, false)
  // Planning twice doubles the time, so only a free plan (a fixed-pin plan is judged by stage 1) looks for the lean tree.
  if (P.starts.length < 3 || P.endOrder) return strict
  try {
    const lean = planTreeWith(P, true)
    if (lean.cost < strict.cost * 0.85) return lean
  } catch (err) {
    if (!(err instanceof TreePlanError)) throw err
  }
  return strict
}

/**
 * Everything about the board a plan needs that doesn't depend on the order lines are placed in: the
 * grid, its clearance field and guide discounts, and the pads' sites. Planning from several seeds
 * reuses it (keyed by the problem's starts and checked against the rest).
 */
const gridCache = new WeakMap<TreeStart[], { P: TreeProblem; grid: ReturnType<typeof buildGrid> }[]>()
const sameBoard = (a: TreeProblem, b: TreeProblem) =>
  (["starts", "end", "endDir", "tail", "obstacles", "copper", "guides", "width", "pitch", "clearance", "maxLeg", "exitBase", "bounds", "endZone", "step", "diagonal", "guideWeight", "layers", "courtesy"] as const).every((k) => a[k] === b[k])
function gridFor(P: TreeProblem) {
  // Kept per variant: a seed that falls back to square runs mustn't evict the 45° grid (and with it the
  // searches remembered on it) the next seed starts with.
  let list = gridCache.get(P.starts)
  if (!list) gridCache.set(P.starts, (list = []))
  const hit = list.find((e) => sameBoard(e.P, P))
  if (hit) return hit.grid
  const grid = buildGrid(P)
  list.push({ P, grid })
  return grid
}

/**
 * One line's search (routeSized) depends only on the problem, the tree as it stands (the lines placed),
 * the line, the corner and run sizing, whether the order is enforced and the joins stage 1 refused for
 * that line. Builds from different seeds, and the rounds that reroute an unchanged tree, repeat many of
 * the same searches: each is remembered per grid, per problem (bar the fields only the build order and
 * the final check read) and per corner sizing mode, and replayed, result and rejection counts alike.
 */
interface SearchResult {
  line?: Line
  rejected: { order: number; tap: number; tree: number }
}
/** TreeProblem fields a single search never reads: problems that differ only in these share searches. */
const BUILD_ONLY = new Set<string>(["bound", "seed", "nearestFirst", "thorough", "rounds", "branchRounds", "validate"])
const searchMemos = new WeakMap<object, { P: TreeProblem; perChain: boolean; memo: Map<string, SearchResult> }[]>()
function searchMemo(grid: object, P: TreeProblem, perChain: boolean) {
  let list = searchMemos.get(grid)
  if (!list) searchMemos.set(grid, (list = []))
  const same = (a: TreeProblem, b: TreeProblem) =>
    [...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) => BUILD_ONLY.has(k) || (a as any)[k] === (b as any)[k])
  let hit = list.find((e) => e.perChain === perChain && same(e.P, P))
  if (!hit) list.push((hit = { P, perChain, memo: new Map() }))
  return hit.memo
}
const copyLine = (L: Line): Line => ({ ...L, leg: [...L.leg], nodes: [...L.nodes] })

/** TreeProblem fields only the free build's order reads: the attempts in pin order don't. */
const SEED_ONLY = new Set<string>(["bound", "seed", "nearestFirst"])
const pinOrderFailures = new WeakMap<object, { P: TreeProblem; perChain: boolean; failed: Map<number, TreePlanError> }[]>()
/**
 * The attempts that place lines in pin order (and its reverse) never read the seed: every seed repeats
 * them exactly (reset clears what an earlier attempt left; searches replay from the memo). One that
 * failed fails again, with the same error, so later seeds rethrow it instead of running it again.
 */
function pinOrderMemo(grid: object, P: TreeProblem, perChain: boolean) {
  let list = pinOrderFailures.get(grid)
  if (!list) pinOrderFailures.set(grid, (list = []))
  const same = (a: TreeProblem, b: TreeProblem) =>
    [...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) => SEED_ONLY.has(k) || (a as any)[k] === (b as any)[k])
  let hit = list.find((e) => e.perChain === perChain && same(e.P, P))
  if (!hit) list.push((hit = { P, perChain, failed: new Map() }))
  return hit.failed
}

/**
 * A TreeLayers' via rows and row-site checks, remembered across every plan made with it (each seed and attempt
 * asks the same questions; LA3 asked them 735,000 times). Both are pure in their arguments.
 */
const layerMemos = new WeakMap<TreeLayers, { rows: Map<number, { length: number; halfWidth: number }>; ok: Map<number, Map<number, Map<number, boolean>>> }>()
function memoOf(LY: TreeLayers) {
  let m = layerMemos.get(LY)
  if (!m) layerMemos.set(LY, (m = { rows: new Map(), ok: new Map() }))
  return m
}

interface Site {
  pos: Pt
  half: (e: Pt) => number
  node: number
  legFree: number[]
  /** Extra cost of starting here (a via). */
  extra: number
  via: boolean
}

function buildGrid(P: TreeProblem) {
  const { width: w, pitch: p, clearance: clr, step: h } = P
  const N = P.starts.length
  const hw = (n: number) => (Math.max(1, n) - 1) * p / 2 + w / 2
  // The grid.
  const endD = dirIndex(P.endDir)
  const tailStart = { x: P.end.x - DX[endD]! * P.tail, y: P.end.y - DY[endD]! * P.tail }
  const allPts = [...P.starts.map((s) => s.pos), ...P.guides.flat(), P.end, tailStart]
  const margin = 8
  const lo = { x: Math.max(P.bounds.minX, Math.min(...allPts.map((q) => q.x)) - margin), y: Math.max(P.bounds.minY, Math.min(...allPts.map((q) => q.y)) - margin) }
  const hi = { x: Math.min(P.bounds.maxX, Math.max(...allPts.map((q) => q.x)) + margin), y: Math.min(P.bounds.maxY, Math.max(...allPts.map((q) => q.y)) + margin) }
  const xs = axisCoords(allPts.map((q) => q.x), lo.x, hi.x, P.end.x, h)
  const ys = axisCoords(allPts.map((q) => q.y), lo.y, hi.y, P.end.y, h)
  const nx = xs.length
  const ny = ys.length
  // With layers the grid is stacked: node id = layer · cells + cell, so one layer alone is the plain grid.
  const LY = P.layers
  const NL = LY ? LY.names.length : 1
  const base = LY ? LY.base : 0
  const cells = nx * ny
  const n = cells * NL
  const at = (ix: number, iy: number, l = base) => l * cells + iy * nx + ix
  const layerOf = NL === 1 ? (_id: number) => 0 : (id: number) => (id / cells) | 0
  const cellOf = NL === 1 ? (id: number) => id : (id: number) => id % cells
  /** The same cell on layer l. */
  const twin = (id: number, l: number) => l * cells + (id % cells)
  // One layer (the usual case) keeps the plain grid's arithmetic: these are the planner's hot paths.
  const pos = NL === 1 ? (id: number): Pt => ({ x: xs[id % nx]!, y: ys[(id / nx) | 0]! }) : (id: number): Pt => ({ x: xs[id % nx]!, y: ys[((id % cells) / nx) | 0]! })
  const nodeAt = (q: Pt, l = base) => {
    const ix = lowerBound(xs, q.x - 1e-6)
    const iy = lowerBound(ys, q.y - 1e-6)
    if (ix >= nx || iy >= ny || Math.abs(xs[ix]! - q.x) > 1e-6 || Math.abs(ys[iy]! - q.y) > 1e-6) return -1
    return at(ix, iy, l)
  }
  const diag = !!P.diagonal
  /**
   * 45° runs: the next node along each diagonal, the first grid node exactly on the 45° ray (the grid's
   * regular part steps one cell; near pads and guides, where extra lines sit, a step may skip a few).
   * None further than `maxSkip`: a longer step would hide too much between its nodes.
   */
  const maxSkip = 2.5 * h
  const diagNb = diag ? new Int32Array(cells * 4).fill(-1) : undefined
  if (diagNb)
    for (let iy = 0; iy < ny; iy++)
      for (let ix = 0; ix < nx; ix++)
        for (let k = 0; k < 4; k++) {
          const sx = DX[4 + k]!
          const sy = DY[4 + k]!
          for (let i = ix + sx; i >= 0 && i < nx; i += sx) {
            const t = Math.abs(xs[i]! - xs[ix]!)
            if (t > maxSkip + 1e-9) break
            const yv = ys[iy]! + sy * t
            const j = lowerBound(ys, yv - 1e-6)
            if (j < ny && Math.abs(ys[j]! - yv) <= 1e-6) {
              diagNb[(iy * nx + ix) * 4 + k] = j * nx + i
              break
            }
          }
        }
  const nb1 = (id: number, d: number) => {
    if (d >= 4) return diagNb ? diagNb[id * 4 + d - 4]! : -1
    const ix = (id % nx) + DX[d]!
    const iy = ((id / nx) | 0) + DY[d]!
    return ix < 0 || iy < 0 || ix >= nx || iy >= ny ? -1 : iy * nx + ix
  }
  const nbL = (id: number, d: number) => {
    const c = id % cells
    if (d >= 4) {
      const z = diagNb ? diagNb[c * 4 + d - 4]! : -1
      return z < 0 ? -1 : id - c + z
    }
    const ix = (c % nx) + DX[d]!
    const iy = ((c / nx) | 0) + DY[d]!
    return ix < 0 || iy < 0 || ix >= nx || iy >= ny ? -1 : id - c + iy * nx + ix
  }
  const nb = NL === 1 ? nb1 : nbL
  /** Distance between two nodes on one heading (no objects: this is the hot path). */
  const edgeLen1 = (a: number, b: number) => {
    const dx = Math.abs(xs[a % nx]! - xs[b % nx]!)
    const dy = Math.abs(ys[(a / nx) | 0]! - ys[(b / nx) | 0]!)
    return dx === 0 || dy === 0 ? dx + dy : dx * Math.SQRT2
  }
  const edgeLen = NL === 1 ? edgeLen1 : (a: number, b: number) => {
    const dx = Math.abs(xs[a % nx]! - xs[b % nx]!)
    const dy = Math.abs(ys[((a % cells) / nx) | 0]! - ys[((b % cells) / nx) | 0]!)
    // Along the grid one of them is 0; on a diagonal they're equal.
    return dx === 0 || dy === 0 ? dx + dy : dx * Math.SQRT2
  }
  /** The heading from node a to node b (on one heading). */
  const headingOf = (a: number, b: number) => {
    const sx = Math.sign(xs[b % nx]! - xs[a % nx]!)
    const sy = Math.sign(ys[((b % cells) / nx) | 0]! - ys[((a % cells) / nx) | 0]!)
    return sy === 0 ? (sx > 0 ? 0 : 2) : sx === 0 ? (sy > 0 ? 1 : 3) : sx > 0 ? (sy > 0 ? 4 : 7) : sy > 0 ? 5 : 6
  }

  // Clearance field: distance from each node to the nearest obstacle or copper, capped.
  const CAP = hw(N) + clr + 1
  const room = new Float64Array(n).fill(CAP)
  /** Which layers (a bit each) an obstacle or a copper segment is on. */
  const obMask = (i: number) => (LY ? LY.obstacleMask[i]! : 1)
  const cuMask = (i: number) => (LY ? 1 << LY.copperLayer[i]! : 1)
  const stamp = (x0: number, x1: number, y0: number, y1: number, mask: number, f: (q: Pt) => number) => {
    for (let iy = lowerBound(ys, y0); iy < ny && ys[iy]! <= y1; iy++)
      for (let ix = lowerBound(xs, x0); ix < nx && xs[ix]! <= x1; ix++) {
        const d = f({ x: xs[ix]!, y: ys[iy]! })
        for (let l = 0; l < NL; l++) {
          if (!(mask & (1 << l))) continue
          const id = at(ix, iy, l)
          if (d < room[id]!) room[id] = d
        }
      }
  }
  P.obstacles.forEach((s, i) => {
    const r = Math.hypot(s.width, s.height) / 2 + CAP
    stamp(s.center.x - r, s.center.x + r, s.center.y - r, s.center.y + r, obMask(i), (q) => segShapeDist(q, q, s))
  })
  P.copper.forEach((c, i) => {
    const x0 = Math.min(c.a.x, c.b.x) - CAP - c.half
    const x1 = Math.max(c.a.x, c.b.x) + CAP + c.half
    const y0 = Math.min(c.a.y, c.b.y) - CAP - c.half
    const y1 = Math.max(c.a.y, c.b.y) + CAP + c.half
    stamp(x0, x1, y0, y1, cuMask(i), (q) => Math.max(0, pointSegDist(q, c.a, c.b) - c.half))
  })
  // The fan into the end is kept clear on every layer (its vias, if any, are stage 1's).
  const inEndZone = new Uint8Array(n)
  if (P.endZone) {
    const Z = P.endZone
    for (let iy = lowerBound(ys, Z.minY); iy < ny && ys[iy]! <= Z.maxY; iy++)
      for (let ix = lowerBound(xs, Z.minX); ix < nx && xs[ix]! <= Z.maxX; ix++) for (let l = 0; l < NL; l++) inEndZone[at(ix, iy, l)] = 1
  }

  // Guide discount, per node and direction (both ways along an edge).
  const guideFac = new Float32Array(n * 8).fill(1)
  /** The highest courtesy cost already added to an edge (areas overlap: the dearest counts, once). */
  const courtesyPaid: Record<number, number> = {}
  // A guide segment discounts runs on its own layer only (the base layer when it names none).
  const guideSegs = P.guides.flatMap((g, gi) => g.slice(0, -1).map((a, i) => [a, g[i + 1]!, LY?.guideLayers[gi]?.[i] ?? base] as const))
  for (let id = 0; id < n; id++)
    for (const d of diag ? [0, 1, 4, 5] : [0, 1]) {
      const j = nb(id, d)
      if (j < 0) continue
      const a = pos(id)
      const b = pos(j)
      const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
      const lid = layerOf(id)
      const on = guideSegs.some(([g0, g1, gl]) => {
        if (gl !== lid) return false
        // Along the guide: the same heading, either way.
        const gx = g1.x - g0.x
        const gy = g1.y - g0.y
        const along = Math.abs(gx * DY[d]! - gy * DX[d]!) < 1e-6 * Math.hypot(gx, gy)
        return along && pointSegDist(m, g0, g1) < 1e-6
      })
      if (on) {
        guideFac[id * 8 + d] = P.guideWeight
        guideFac[j * 8 + opposite(d)] = P.guideWeight
      }
    }
  // Courtesy: runs through other parts' pad zones and bodies pay extra per mm (the cost the grade counts).
  for (const A of P.courtesy ?? []) {
    const ix0 = Math.max(0, lowerBound(xs, A.box.minX) - 1)
    const iy0 = Math.max(0, lowerBound(ys, A.box.minY) - 1)
    for (let l = 0; l < NL; l++) {
      if (!((A.layers >> l) & 1)) continue
      for (let iy = iy0; iy < ny && ys[iy]! <= A.box.maxY; iy++)
        for (let ix = ix0; ix < nx && xs[ix]! <= A.box.maxX; ix++) {
          const id = at(ix, iy, l)
          for (const d of diag ? [0, 1, 4, 5] : [0, 1]) {
            const j = nb(id, d)
            if (j < 0) continue
            const a = pos(id)
            const b = pos(j)
            if (!A.inside({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })) continue
            const k = id * 8 + d
            const kb = j * 8 + opposite(d)
            const extra = A.cost - (courtesyPaid[k] ?? 0)
            if (extra <= 0) continue
            courtesyPaid[k] = A.cost
            guideFac[k] = guideFac[k]! + extra
            guideFac[kb] = guideFac[kb]! + extra
          }
        }
    }
  }

  // Starts: each pad on the grid, and how far it can run out square in each direction.
  // Each obstacle's and copper segment's bounding box: one farther from an exit than a line's clearance
  // (with a margin far above rounding) can't stop it, so only the rest get the exact distance.
  const obBox = P.obstacles.map((o) => {
    const r = Math.hypot(o.width, o.height) / 2
    return { minX: o.center.x - r, maxX: o.center.x + r, minY: o.center.y - r, maxY: o.center.y + r }
  })
  const cuBox = P.copper.map((c) => ({ minX: Math.min(c.a.x, c.b.x) - c.half, maxX: Math.max(c.a.x, c.b.x) + c.half, minY: Math.min(c.a.y, c.b.y) - c.half, maxY: Math.max(c.a.y, c.b.y) + c.half }))
  const reach = w / 2 + clr + 1e-3
  const farFrom = (b: { minX: number; maxX: number; minY: number; maxY: number }, a: Pt, q: Pt) =>
    b.minX - Math.max(a.x, q.x) > reach || Math.min(a.x, q.x) - b.maxX > reach || b.minY - Math.max(a.y, q.y) > reach || Math.min(a.y, q.y) - b.maxY > reach
  const legFreeFrom = (s: TreeStart, home: number, at: Pt, half: (e: Pt) => number) => {
    const lb = 1 << layerOf(home)
    return [0, 1, 2, 3].map((d) => {
      const e = { x: DX[d]!, y: DY[d]! }
      const a = { x: at.x + e.x * half(e), y: at.y + e.y * half(e) }
      let free = 0
      for (let id = nb(home, d); id >= 0; id = nb(id, d)) {
        const q = pos(id)
        const t = dist(q, at)
        if (t > P.maxLeg + hw(N) + 1e-9) break
        const ok =
          P.obstacles.every((o, oi) => s.own.has(oi) || !(obMask(oi) & lb) || farFrom(obBox[oi]!, a, q) || segShapeDist(a, q, o) - w / 2 >= clr - 1e-9) &&
          P.copper.every((c, ci) => !(cuMask(ci) & lb) || farFrom(cuBox[ci]!, a, q) || segSegDist(a, q, c.a, c.b) - c.half - w / 2 >= clr - 1e-9)
        if (!ok) break
        free = t
      }
      return free
    })
  }
  const sites: Site[][] = P.starts.map((s) => {
    if (!s.via) {
      // One site per layer the pad is on (a through-hole pad may leave on either).
      const ls = (s.layers ?? [LY?.start ?? base]).filter((l) => l >= 0 && l < NL)
      if (!ls.length) throw new TreePlanError(s.key, `pad ${s.key} is on none of the layers the tree may use`)
      return ls.map((l) => {
        const id = nodeAt(s.pos, l)
        if (id < 0) throw new TreePlanError(s.key, `pad ${s.key} isn't on the planning grid`)
        return { pos: s.pos, half: s.half, node: id, legFree: legFreeFrom(s, id, s.pos, s.half), extra: 0, via: false }
      })
    }
    // A via on the line's own copper: a grid node on it, straight from the pad along that copper,
    // clear of everything on the bundle layer and wherever the caller says it fits.
    const V = s.via
    const onCopper = (q: Pt) => V.segs.some((g) => pointSegDist(q, g.a, g.b) < 1e-3)
    const out: Site[] = []
    const half = () => V.d / 2
    const vl = LY?.start ?? base
    for (let id = vl * cells; id < (vl + 1) * cells; id++) {
      const q = pos(id)
      const aligned = Math.abs(q.x - s.pos.x) < 1e-6 || Math.abs(q.y - s.pos.y) < 1e-6
      const len = dist(q, s.pos)
      if (!aligned || len < V.minDist - 1e-9 || room[id]! < V.d / 2 + clr - 1e-9 || !onCopper(q)) continue
      let covered = true
      for (let t = 0.2; t < len && covered; t += 0.2) covered = onCopper({ x: s.pos.x + ((q.x - s.pos.x) * t) / len, y: s.pos.y + ((q.y - s.pos.y) * t) / len })
      if (!covered || !V.ok(q)) continue
      out.push({ pos: q, half, node: id, legFree: legFreeFrom(s, id, q, half), extra: V.cost, via: true })
    }
    if (!out.length) throw new TreePlanError(s.key, `no place on the copper of ${s.key} for a via`)
    return out
  })

  // 45° runs keep away from the pads: a line leaves its pad square and taps a run square, so a diagonal
  // run beside a pad (its band over the pad) would shut that pad out.
  const nearPad = new Uint8Array(diag ? cells : 0)
  if (diag) {
    for (const ss of sites)
      for (const site of ss) {
        if (site.via) continue
        const R = Math.max(site.half({ x: 1, y: 0 }), site.half({ x: 0, y: 1 })) + hw(N) + p
        for (let iy = lowerBound(ys, site.pos.y - R); iy < ny && ys[iy]! <= site.pos.y + R; iy++)
          for (let ix = lowerBound(xs, site.pos.x - R); ix < nx && xs[ix]! <= site.pos.x + R; ix++)
            if (Math.hypot(xs[ix]! - site.pos.x, ys[iy]! - site.pos.y) < R) nearPad[iy * nx + ix] = 1
      }
  }

  // Each node's neighbour and the step's length per heading, tabled: the search walks them millions of times.
  const nbTable = new Int32Array(n * 8)
  const stepLen = new Float64Array(n * 8)
  for (let id = 0; id < n; id++)
    for (let d = 0; d < 8; d++) {
      const j = nb(id, d)
      nbTable[id * 8 + d] = j
      stepLen[id * 8 + d] = j < 0 ? 0 : edgeLen(id, j)
    }
  const nbFast = (id: number, d: number) => nbTable[id * 8 + d]!
  return { endD, tailStart, xs, ys, nx, ny, n, cells, NL, at, layerOf, cellOf, twin, pos, nodeAt, nb: nbFast, edgeLen, stepLen, headingOf, room, inEndZone, guideFac, sites, nearPad, diag, maxSkip }
}

function planTreeWith(P: TreeProblem, perChain: boolean): TreePlan {
  const { width: w, pitch: p, clearance: clr, step: h } = P
  const N = P.starts.length
  const alpha = 1 - Math.min(1, Math.max(0, P.merge))
  const fa = (n: number) => (n <= 0 ? 0 : Math.pow(n, alpha))
  const mc = (n: number) => fa(n + 1) - fa(n)
  const hw = (n: number) => (Math.max(1, n) - 1) * p / 2 + w / 2

  const grid = gridFor(P)
  const { endD, tailStart, xs, ys, nx, ny, n, cells, NL, at, layerOf, cellOf, twin, pos: pos0, nodeAt, nb, edgeLen, headingOf, room, inEndZone, guideFac, sites, nearPad, diag, stepLen } = grid
  const memo = searchMemo(grid, P, perChain)
  const LY = P.layers
  /** A node's point; with layers, carrying the node's layer (the layer of the segment it starts). */
  const pos = LY ? (id: number): GuidedPt => ({ ...pos0(id), layer: LY.names[layerOf(id)]! }) : pos0
  const fits = (id: number, lines: number) => room[id]! >= hw(lines) + clr - 1e-9
  /** The via row a block of n lanes takes, and whether a row's centre is clear (memoised per TreeLayers: both are dear). */
  const layerMemo = LY ? memoOf(LY) : undefined
  const rowOf = (lanes: number) => {
    let r = layerMemo!.rows.get(lanes)
    if (!r) {
      count("viaRowsSized")
      layerMemo!.rows.set(lanes, (r = LY!.row(Math.max(1, lanes))))
    }
    return r
  }
  const rowSiteOK = (at: Pt, lanes: number) => {
    const byLanes = layerMemo!.ok
    const byX = byLanes.get(lanes) ?? byLanes.set(lanes, new Map()).get(lanes)!
    const byY = byX.get(at.x) ?? byX.set(at.x, new Map()).get(at.x)!
    let v = byY.get(at.y)
    if (v === undefined) {
      count("viaRowSitesChecked")
      byY.set(at.y, (v = LY!.ok!(at, lanes)))
    }
    return v
  }
  /** Whether a and b are the same cell on two layers: a via edge of the tree. */
  const isVia = NL === 1 ? (_a: number, _b: number) => false : (a: number, b: number) => a !== b && a >= 0 && b >= 0 && cellOf(a) === cellOf(b)
  // The tree.
  const next = new Int32Array(n).fill(-1)
  /** Each tree node's heading towards next. */
  const head = new Int8Array(n)
  const flow = new Int32Array(n)
  const pinned = new Uint8Array(n)
  const root = nodeAt(P.end)
  const tailNode = nodeAt(tailStart)
  if (root < 0 || tailNode < 0) throw new TreePlanError("end", "the bundle's end isn't on the planning grid")
  for (let id = tailNode; id !== root; ) {
    const j = nb(id, endD)
    if (j < 0) throw new TreePlanError("end", "the bundle's end runs off the board")
    next[id] = j
    head[id] = endD
    pinned[id] = 1
    id = j
  }
  pinned[root] = 1
  /** Every node on the tree. */
  // A list with each member's index (swap-remove): cheaper than a Set on the planner's hot path. Its order
  // is never read (rebuild sorts it).
  const treeList: number[] = []
  const treeIdx = new Int32Array(n).fill(-1)
  const treeAdd = (id: number) => {
    if (treeIdx[id]! >= 0) return
    treeIdx[id] = treeList.push(id) - 1
  }
  const treeDelete = (id: number) => {
    const i = treeIdx[id]!
    if (i < 0) return
    const last = treeList.pop()!
    if (last !== id) {
      treeList[i] = last
      treeIdx[last] = i
    }
    treeIdx[id] = -1
  }
  treeAdd(root)
  for (let id = tailNode; id !== root; id = next[id]!) treeAdd(id)
  /**
   * Each tree node's children, in the order they joined the tree, kept as lines are added and removed
   * so `chains` needn't regroup the whole tree on every evaluation.
   */
  const children: (number[] | undefined)[] = new Array(n)
  const childOf = (id: number) => (children[next[id]!] ??= []).push(id)
  for (let id = tailNode; id !== root; id = next[id]!) childOf(id)
  const inTree = (id: number) => id === root || next[id]! >= 0
  const outDir = (id: number) => {
    if (id === root) return endD
    return head[id]!
  }

  const lines: (Line | undefined)[] = P.starts.map(() => undefined)
  /** Back to the bare tail, for another attempt. */
  const reset = () => {
    for (const L of lines) if (L) remove(L)
    partners.clear()
    evictions.fill(0)
    for (const r of refused) r.clear()
  }
  const evictions = new Int32Array(N)
  /** Joins stage 1 refused, per line: not offered again in this attempt. */
  const refused: Set<string>[] = P.starts.map(() => new Set())
  /** Reroutes left while the order is enforced: an attempt that can't untangle soon gives way to the next. */
  let budget = Infinity

  // Per-search views of the tree, rebuilt after every change.
  let treeNodes: number[] = []
  const kids = new Map<number, number[]>()
  const bend = new Uint8Array(n)
  const behind = new Float64Array(n)
  const backToBend = new Float64Array(n)
  /** Where the straight through a node starts (its farthest collinear child). */
  const firstOf = new Int32Array(n)
  const ahead = new Float64Array(n)
  const follow = new Float64Array(n)
  const accepts = new Uint8Array(n)
  /** Per node, the headings that may cross it (a bit per heading; OPEN beyond every band). */
  const band = new Uint8Array(n)
  /**
   * With 45° runs a step can pass between nodes, so it is checked for crossings:
   * - a one-cell diagonal (the regular grid) can only cross the cell's other diagonal (`cellDiag`);
   * - a diagonal that skips grid lines (near pads and guides) can cross anything on them, so those are
   *   checked exactly against the tree's edges and the lines' exits, bucketed by area (`allSegs`), and
   *   every step is checked against those skipping diagonals of the tree (`skipSegs`).
   */
  const cellDiag = new Uint8Array(diag ? n : 0)
  const cellsMarked: number[] = []
  type Bucket = { segs: { a: Pt; b: Pt; l: number }[]; hash: Map<number, number[]> }
  const allSegs: Bucket = { segs: [], hash: new Map() }
  const skipSegs: Bucket = { segs: [], hash: new Map() }
  const CELL = 2
  const cellKey = (cx: number, cy: number) => cx * 100003 + cy
  const addSeg = (B: Bucket, a: Pt, b: Pt, l = 0) => {
    const k = B.segs.push({ a, b, l }) - 1
    for (let cx = Math.floor(Math.min(a.x, b.x) / CELL); cx <= Math.floor(Math.max(a.x, b.x) / CELL); cx++)
      for (let cy = Math.floor(Math.min(a.y, b.y) / CELL); cy <= Math.floor(Math.max(a.y, b.y) / CELL); cy++) {
        const key = cellKey(cx, cy)
        const list = B.hash.get(key)
        if (list) list.push(k)
        else B.hash.set(key, [k])
      }
  }
  const clearSegs = () => {
    for (const B of [allSegs, skipSegs]) {
      B.segs.length = 0
      B.hash.clear()
    }
    for (const c of cellsMarked) cellDiag[c] = cellSkip[c] = 0
    cellsMarked.length = 0
  }
  const crossesAny = (B: Bucket, A: Pt, Bp: Pt, l = 0) => {
    if (!B.segs.length) return false
    for (let cx = Math.floor(Math.min(A.x, Bp.x) / CELL); cx <= Math.floor(Math.max(A.x, Bp.x) / CELL); cx++)
      for (let cy = Math.floor(Math.min(A.y, Bp.y) / CELL); cy <= Math.floor(Math.max(A.y, Bp.y) / CELL); cy++) {
        const list = B.hash.get(cellKey(cx, cy))
        if (list) for (const k of list) if ((NL === 1 || B.segs[k]!.l === l) && crosses(A, Bp, B.segs[k]!.a, B.segs[k]!.b)) return true
      }
    return false
  }
  /** One-cell diagonal steps: the cell's lower-left node, else -1. */
  const cy = NL === 1 ? (id: number) => (id / nx) | 0 : (id: number) => ((id % cells) / nx) | 0
  const oneCell = (a: number, b: number) => {
    const dx = (b % nx) - (a % nx)
    const dy = cy(b) - cy(a)
    return Math.abs(dx) === 1 && Math.abs(dy) === 1 ? at(Math.min(a % nx, b % nx), Math.min(cy(a), cy(b)), layerOf(a)) : -1
  }
  /** Cells a skipping diagonal of the tree passes through (its box): only steps beside them need the exact check. */
  const cellSkip = new Uint8Array(diag ? n : 0)
  const markSkip = (a: number, b: number) => {
    const l = layerOf(a)
    for (let iy = Math.min(cy(a), cy(b)); iy < Math.max(cy(a), cy(b)); iy++)
      for (let ix = Math.min(a % nx, b % nx); ix < Math.max(a % nx, b % nx); ix++) {
        cellSkip[at(ix, iy, l)] = 1
        cellsMarked.push(at(ix, iy, l))
      }
  }
  /** Whether the step from node a to node b crosses the tree or an exit between nodes. */
  const crossesTree = (a: number, b: number, isDiag: boolean) => {
    if (!isDiag && !skipSegs.segs.length) return false
    const ax = a % nx
    const ay = cy(a)
    const bx = b % nx
    const by = cy(b)
    const l = layerOf(a)
    if (isDiag) {
      const c = oneCell(a, b)
      if (c < 0) return crossesAny(allSegs, pos(a), pos(b), l)
      if (cellDiag[c]) return true
      return cellSkip[c] ? crossesAny(skipSegs, pos(a), pos(b), l) : false
    }
    if (!skipSegs.segs.length) return false
    // Along the grid: the cells on either side of the step.
    const x0 = Math.min(ax, bx)
    const y0 = Math.min(ay, by)
    const near = ay === by ? cellSkip[at(x0, y0, l)] || (y0 > 0 && cellSkip[at(x0, y0 - 1, l)]) : cellSkip[at(x0, y0, l)] || (x0 > 0 && cellSkip[at(x0 - 1, y0, l)])
    return near ? crossesAny(skipSegs, pos(a), pos(b), l) : false
  }
  const blocked = new Uint8Array(n)
  const tapAt = new Uint8Array(n)
  /** Per node: the lanes its branch's block will carry with one more line through it, and whether every straight of that branch is long enough for them. */
  const blockAfter = new Int32Array(n)
  const chainOK = new Uint8Array(n)
  const trunk = new Uint8Array(n)
  const chainIsTrunk = (id: number) => trunk[id] === 1
  /** Nodes at a via row's centre (both layers): nothing joins or taps there. */
  const viaNode = new Uint8Array(LY ? n : 0)
  const viaMarked: number[] = []

  /** Bumped on every add and remove: the views below are rebuilt only when the tree changed since. */
  let version = 0
  let builtAt = -1
  const rebuild = () => {
    if (builtAt === version) return
    builtAt = version
    for (const id of treeNodes) {
      bend[id] = 0
      tapAt[id] = 0
    }
    band.fill(OPEN)
    blocked.fill(0)
    treeNodes = treeList.slice().sort((a, b) => a - b)
    kids.clear()
    for (const id of treeNodes) if (id !== root) (kids.get(next[id]!) ?? kids.set(next[id]!, []).get(next[id]!)!).push(id)
    // A via edge (the same cell on another layer) is no straight-on child: the row is a bend of its own
    // for the straights around it (nothing joins or taps too near it).
    const collinearKid = (id: number) => (kids.get(id) ?? []).find((c) => outDir(c) === outDir(id) && !isVia(c, id))
    for (const id of treeNodes) bend[id] = (kids.get(id)?.length ?? 0) > 0 && collinearKid(id) === undefined ? 1 : 0
    // Straight distance behind (collinear children) and ahead (to the next bend or the end), each
    // straight walked once.
    const seen = new Set<number>()
    for (const id of treeNodes) {
      if (seen.has(id)) continue
      // Back along the straight to where it starts (or to a node already done), then fill forward.
      const chain = [id]
      for (let c = collinearKid(id); c !== undefined && !seen.has(chain[chain.length - 1]!); c = collinearKid(c)) chain.push(c)
      let k = chain.length - 1
      if (!seen.has(chain[k]!)) {
        behind[chain[k]!] = 0
        firstOf[chain[k]!] = chain[k]!
        seen.add(chain[k]!)
      }
      for (k--; k >= 0; k--) {
        const x = chain[k]!
        behind[x] = behind[chain[k + 1]!]! + edgeLen(chain[k + 1]!, x)
        firstOf[x] = firstOf[chain[k + 1]!]!
        seen.add(x)
      }
    }
    for (const id of treeNodes) backToBend[id] = bend[firstOf[id]!] ? behind[id]! : Infinity
    const aheadDone = new Set<number>([root])
    ahead[root] = 0
    for (const id of treeNodes) {
      if (aheadDone.has(id)) continue
      // Forward to the first node whose straight ahead is known or stops, then fill back.
      const chain: number[] = []
      for (let cur = id; !aheadDone.has(cur); ) {
        chain.push(cur)
        const j = next[cur]!
        if (j === root || bend[j] || outDir(j) !== outDir(cur)) break
        cur = j
      }
      for (let i = chain.length - 1; i >= 0; i--) {
        const x = chain[i]!
        const j = next[x]!
        const stop = j === root || bend[j] || outDir(j) !== outDir(x)
        ahead[x] = edgeLen(x, j) + (stop ? 0 : ahead[j]!)
        aheadDone.add(x)
      }
    }
    // Branches as stage 1 takes them (see chains): the trunk's block is every lane; a branch's is the
    // lines it carries where it merges, one more with a newcomer.
    {
      const taps = new Set<number>()
      for (const L of lines) if (L) taps.add(L.nodes[0]!)
      const walk = (top: number, size: (last: number) => number, mergeAt: number | undefined) => {
        const pts = [top]
        const others: number[] = []
        for (let cur = top; ; ) {
          const kk = kids.get(cur) ?? []
          if (!kk.length) break
          const main = kk.find((c) => outDir(c) === outDir(cur)) ?? kk.reduce((m, c) => (flow[c]! > flow[m]! || (flow[c] === flow[m] && c < m) ? c : m))
          for (const c of kk) if (c !== main) others.push(c)
          pts.push(main)
          cur = main
        }
        const m = size(top)
        const poly = removeCollinear([...pts.map(pos).reverse(), ...(mergeAt !== undefined ? [pos(mergeAt)] : [])])
        let shortest = Infinity
        for (let i = 0; i + 1 < poly.length; i++) shortest = Math.min(shortest, dist(poly[i]!, poly[i + 1]!))
        let ok = poly.length < 3 || shortest >= P.minRun(m) - 1e-9 ? 1 : 0
        // Its merges and taps must stay clear of its bends for the bigger block too.
        for (const id of pts) {
          if (!ok || id === root) break
          const side = (kids.get(id) ?? []).some((c) => outDir(c) !== outDir(id))
          if (!bend[id] && side && (behind[id]! < P.minRun(m) - 1e-9 || ahead[id]! < P.minRun(m) - 1e-9)) ok = 0
          if (!bend[id] && taps.has(id) && (ahead[id]! < P.tapRun(m) - 1e-9 || backToBend[id]! < P.tapBack(m) - 1e-9)) ok = 0
        }
        for (const id of pts) {
          trunk[id] = mergeAt === undefined ? 1 : 0
          blockAfter[id] = m
          chainOK[id] = ok
        }
        return others
      }
      const queue = walk(root, () => N, undefined)
      while (queue.length) {
        const c = queue.shift()!
        queue.push(...walk(c, (top) => Math.min(N, flow[top]! + 1), next[c]!))
      }
    }
    // The cost of one more line from a node to the end, and whether every run on the way has room for it.
    const done = new Uint8Array(n)
    const visit = (id: number) => {
      if (done[id]) return
      if (id === root) {
        follow[id] = 0
        accepts[id] = 1
        done[id] = 1
        return
      }
      const j = next[id]!
      visit(j)
      const turn = j !== root && outDir(j) !== outDir(id)
      // A via is one per line: no discount for sharing it.
      const via = LY && isVia(id, j) ? LY.viaCost : 0
      follow[id] = follow[j]! + (edgeLen(id, j) * guideFac[id * 8 + outDir(id)]! + (turn ? P.bendCost : 0)) * mc(flow[id]!) + via
      // At a via row the block is as wide as the row.
      const rowOK = !LY || !viaNode[id] || room[id]! >= rowOf(flow[id]! + 1).halfWidth + clr - 1e-9
      accepts[id] = accepts[j]! && (pinned[id] || (fits(id, flow[id]! + 1) && chainOK[id] && rowOK)) ? 1 : 0
      done[id] = 1
    }
    for (const id of treeNodes) visit(id)
    // Bands beside the tree: a node there may only be crossed heading straight for the tree.
    // With 45° runs a node there may also be crossed at 45° to that heading (a merge at 45°).
    const allow = (toward: number) => bit(toward) | (diag ? bit(rotate(toward, 1)) | bit(rotate(toward, -1)) : 0)
    for (const id of treeNodes) {
      const bw = (Math.max(1, flow[id]!) - 1) * p / 2 + p
      const axes = new Set<number>()
      if (outDir(id) < 4) axes.add(outDir(id) % 2)
      for (const c of kids.get(id) ?? []) if (outDir(c) < 4) axes.add(outDir(c) % 2)
      for (const ax of axes)
        for (const d of [ax === 0 ? 1 : 0, ax === 0 ? 3 : 2]) {
          for (let z = nb(id, d); z >= 0 && edgeLen(z, id) < bw - 1e-9; z = nb(z, d)) {
            if (inTree(z)) break
            band[z] = band[z]! & allow(opposite(d))
          }
        }
    }
    // A diagonal run's band: every node beside it, within the band's width, square to it.
    clearSegs()
    if (diag) {
      for (const id of treeNodes) {
        if (id === root) continue
        const o = outDir(id)
        const j = next[id]!
        if (isVia(id, j)) continue
        addSeg(allSegs, pos(id), pos(j), layerOf(id))
        if (o < 4) continue
        const c = oneCell(id, j)
        if (c >= 0) {
          cellDiag[c] = 1
          cellsMarked.push(c)
        } else {
          addSeg(skipSegs, pos(id), pos(j), layerOf(id))
          markSkip(id, j)
        }
        const bw = (Math.max(1, flow[id]!) - 1) * p / 2 + p
        const a = pos(id)
        const b = pos(j)
        const L = dist(a, b)
        const u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L }
        for (let iy = lowerBound(ys, Math.min(a.y, b.y) - bw); iy < ny && ys[iy]! <= Math.max(a.y, b.y) + bw; iy++)
          for (let ix = lowerBound(xs, Math.min(a.x, b.x) - bw); ix < nx && xs[ix]! <= Math.max(a.x, b.x) + bw; ix++) {
            const z = at(ix, iy)
            if (inTree(z)) continue
            const rx = xs[ix]! - a.x
            const ry = ys[iy]! - a.y
            const t = rx * u.x + ry * u.y
            const lat = rx * -u.y + ry * u.x
            if (t < -1e-9 || t > L + 1e-9 || Math.abs(lat) >= bw - 1e-9) continue
            // Left of the run (lat > 0) heads right to reach it.
            band[z] = band[z]! & allow(rotate(o, lat > 0 ? -2 : 2))
          }
      }
      for (const L of lines) if (L) addSeg(allSegs, sites[L.start]![L.site]!.pos, pos(L.nodes[0]!), layerOf(L.nodes[0]!))
    }
    // Via rows: their centres take no join or tap, and their footprint (every layer: the barrels go
    // through) takes no other run.
    if (LY) {
      for (const id of viaMarked) viaNode[id] = 0
      viaMarked.length = 0
      for (const id of treeNodes) {
        if (id === root || !isVia(id, next[id]!)) continue
        const j = next[id]!
        viaNode[id] = viaNode[j] = 1
        viaMarked.push(id, j)
        if (LY.trunkOnly) {
          // Nothing joins downstream of the row, or within half a row before it.
          for (let z = j; z !== root && !viaNode[next[z]!]; z = next[z]!) {
            viaNode[next[z]!] = 1
            viaMarked.push(next[z]!)
          }
          let back = 0
          for (let z = id; back < rowOf(Math.max(1, flow[id]!)).length / 2 + 1e-9; ) {
            const c = (kids.get(z) ?? []).find((k) => outDir(k) === outDir(z) && !isVia(k, z))
            if (c === undefined) break
            back += edgeLen(c, z)
            z = c
            viaNode[z] = 1
            viaMarked.push(z)
          }
        }
        const o = outDir(id)
        const r = rowOf(Math.max(1, flow[id]!))
        const u = { x: DX[o]!, y: DY[o]! }
        const ul = Math.hypot(u.x, u.y)
        const c = pos0(id)
        const half = r.length / 2
        const lat = r.halfWidth + clr + w / 2
        const R = half + lat
        for (let iy = lowerBound(ys, c.y - R); iy < ny && ys[iy]! <= c.y + R; iy++)
          for (let ix = lowerBound(xs, c.x - R); ix < nx && xs[ix]! <= c.x + R; ix++) {
            const rx = xs[ix]! - c.x
            const ry = ys[iy]! - c.y
            const t = (rx * u.x + ry * u.y) / ul
            const q = (rx * -u.y + ry * u.x) / ul
            if (Math.abs(t) > half + 1e-9 || Math.abs(q) >= lat - 1e-9) continue
            for (let l = 0; l < NL; l++) {
              const z = at(ix, iy, l)
              if (!inTree(z)) blocked[z] = 1
            }
          }
      }
    }
    // Other lines' square exits: no crossing, no crowding.
    for (const L of lines) {
      if (!L) continue
      tapAt[L.nodes[0]!] = 1
      for (const id of L.leg) {
        blocked[id] = 1
        for (const d of [0, 1, 2, 3]) {
          if (!perpendicular(d, L.e)) continue
          for (let z = nb(id, d); z >= 0 && edgeLen(z, id) < p - 1e-9; z = nb(z, d)) blocked[z] = 1
        }
      }
    }
  }

  const add = (L: Line) => {
    version++
    for (let i = 0; i < L.nodes.length; i++) {
      const id = L.nodes[i]!
      if (i < L.nodes.length - 1 && !inTree(id)) {
        next[id] = L.nodes[i + 1]!
        // A via keeps the run's heading (the row sits on a straight).
        head[id] = isVia(id, next[id]!) ? head[L.nodes[i - 1]!]! : headingOf(id, next[id]!)
        treeAdd(id)
        childOf(id)
      }
      flow[id] = flow[id]! + 1
    }
    lines[L.start] = L
  }
  const remove = (L: Line) => {
    version++
    for (const id of L.nodes) flow[id] = flow[id]! - 1
    for (const id of L.nodes)
      if (flow[id] === 0 && !pinned[id]) {
        if (next[id]! >= 0) {
          const sib = children[next[id]!]!
          sib.splice(sib.indexOf(id), 1)
        }
        next[id] = -1
        treeDelete(id)
      }
    lines[L.start] = undefined
  }

  /** Fixed pins are enforced once the tree is built (building freely first avoids painting into corners). */
  let enforce = false
  const rank = new Map((P.endOrder ?? []).map((k, i) => [k, i]))
  /** For each line, the lines it is delivered the wrong way round with. */
  const inversions = (order: string[]) => {
    const inv = new Map<string, Set<string>>(order.map((k) => [k, new Set<string>()]))
    for (let i = 0; i < order.length; i++)
      for (let j = i + 1; j < order.length; j++)
        if (rank.get(order[i]!)! > rank.get(order[j]!)!) {
          inv.get(order[i]!)!.add(order[j]!)
          inv.get(order[j]!)!.add(order[i]!)
        }
    return inv
  }
  /** The lines a line out of order was inverted with, when it was taken out. */
  const partners = new Map<number, number[]>()

  /**
   * The tree as stage 1 will see it: from the end, follow the straight-on child (else the busiest);
   * every other child starts a branch that ends on its parent.
   */
  const chains = () => {
    const chainFrom = (top: number) => {
      const pts = [top]
      const others: number[] = []
      for (let cur = top; ; ) {
        const kk = children[cur]
        if (!kk || !kk.length) break
        const main = kk.find((c) => outDir(c) === outDir(cur)) ?? kk.reduce((m, c) => (flow[c]! > flow[m]! || (flow[c] === flow[m] && c < m) ? c : m))
        for (const c of kk) if (c !== main) others.push(c)
        pts.push(main)
        cur = main
      }
      return { pts, others }
    }
    // Nodes in path order (each one's next is the one after it): keep the ends and every bend.
    // A layer change is a vertex too: the first node on the new layer, at the via row's centre.
    const compress = (ids: number[]) =>
      ids.filter((id, i) => i === 0 || i === ids.length - 1 || outDir(ids[i - 1]!) !== outDir(id) || (LY && layerOf(ids[i - 1]!) !== layerOf(id))).map(pos)
    const trunk = chainFrom(root)
    const path = compress(trunk.pts.reverse())
    const branches: Pt[][] = []
    const queue = trunk.others.sort((a, b) => a - b).map((c) => ({ c, at: next[c]! }))
    while (queue.length) {
      const { c, at: m } = queue.shift()!
      const ch = chainFrom(c)
      branches.push(compress([...ch.pts.reverse(), m]))
      for (const o of ch.others.sort((a, b) => a - b)) queue.push({ c: o, at: next[o]! })
    }
    return { path, branches }
  }

  /**
   * Predict stage 1 on the current tree: the lane order, and each placed line's exit and stub at its
   * exact lane offset. Returns the first line that's out of place (order) or whose tap doesn't work.
   */
  const evaluate = (focus?: number, ignore?: Set<number>, broken?: Set<number>) => {
    const { path, branches } = chains()
    const nodeLines = [path, ...branches]
    const tp = treeParents(nodeLines)
    const placed = lines.filter((L): L is Line => !!L)
    if ("error" in tp) return { order: [] as string[], bad: placed[0]?.start, reason: "tree" as const }
    const taps: { key: string; node: number; s: number; lat: number }[] = []
    const where = new Map<number, ReturnType<typeof locateTap>>()
    for (const L of placed) {
      const st = P.starts[L.start]!
      const pl = locateTap(nodeLines, sites[L.start]![L.site]!.pos, pos(L.nodes[0]!))
      if (!pl) return { order: [], bad: L.start, reason: "tap" as const }
      where.set(L.start, pl)
      taps.push({ key: st.key, node: pl.node, s: pl.s, lat: pl.lat })
    }
    const orders = nodeOrders(nodeLines, tp.parents, taps)
    const order = orders[0]!
    if (enforce && P.endOrder && !broken) {
      // Pairs of lines the tree delivers the wrong way round.
      const inv = inversions(order)
      if (focus !== undefined) {
        if ((inv.get(P.starts[focus]!.key)?.size ?? 0) > 0) return { order, bad: focus, reason: "order" as const }
      } else {
        let worst: string | undefined
        for (const [k, ps] of inv) if (ps.size && (!worst || ps.size > inv.get(worst)!.size)) worst = k
        if (worst !== undefined) {
          const bad = P.starts.findIndex((st) => st.key === worst)
          partners.set(bad, [...inv.get(worst)!].map((k) => P.starts.findIndex((st) => st.key === k)))
          return { order, bad, reason: "order" as const }
        }
      }
    }
    // Exact taps: square exit to the lane line, then the jog; the stub within maxUncoupled. With a
    // focus, it goes first, and the others count too (a newcomer shifts their lanes), bar `ignore`.
    const check = focus !== undefined ? [...placed.filter((x) => x.start === focus), ...placed.filter((x) => x.start !== focus && !ignore?.has(x.start))] : placed
    for (const L of check) {
      const st = P.starts[L.start]!
      const pl = where.get(L.start)!
      const o = orders[pl.node]!
      const d = (o.indexOf(st.key) - (o.length - 1) / 2) * p
      const qLat = pl.lat - d
      const half = sites[L.start]![L.site]!.half({ x: DX[L.e]!, y: DY[L.e]! })
      const stub = Math.abs(qLat) - P.jog + P.jog * Math.SQRT2
      if (qLat * pl.lat <= 0 || Math.abs(qLat) < half + P.exitBase - 1e-9 || stub > P.maxUncoupled + 1e-9) {
        if (broken) broken.add(L.start)
        else return { order, bad: L.start, reason: "tap" as const }
      }
    }
    return { order, bad: undefined, reason: undefined }
  }

  // Dijkstra over (node, heading, ready), from the pad's exits to the tree. After a turn (or an exit)
  // a line must run straight for minRun before it may turn or join, so that run is taken as one jump:
  // "fresh" states (slot 0) mark where a jump starts, "ready" states (slot 1) where it lands.
  // Slot 2 (layers only): the two ends of a via edge, never queued (see viaJump).
  const S = LY ? 3 : 2
  const best = new Float64Array(n * 8 * S).fill(Infinity)
  const prev = new Int32Array(n * 8 * S)
  const touched: number[] = []
  const sid = (id: number, d: number, b: number) => (id * 8 + d) * S + b

  /**
   * A new run's straights are sized for the block it may grow into: the whole bundle first, as many
   * lines as fit where it is, down to its own line alone (it then takes only what its straights allow).
   */
  let runFor = 0
  /** The lanes a corner of the run being routed must have room for. */
  let cornerLanes = 1
  const sizes = [...new Set([N, Math.ceil(N / 2), Math.ceil(N / 4), Math.ceil(N / 8), 1])].filter((k) => k >= 1)
  const route = (si: number): Line | undefined => {
    // Stage 1 cuts every corner of the trunk for all its lanes, and the outer lane swings out at a cut,
    // so a corner needs the room for them (a free plan that turns closer to an obstacle than that is a
    // tree stage 1 refuses, whatever the pins). Look for a way whose corners have it, then for any way.
    // Only the lanes a corner will carry count (see planTree), not the whole bundle.
    // A new run's corners carry its own line and whatever joins it later, at most the lines not yet in
    // the tree (the first line, which becomes the trunk, needs all N lanes; the last one, only its own).
    const unplaced = lines.reduce((c, L, i) => c + (i !== si && !L ? 1 : 0), 0)
    const carried = perChain ? Math.min(N, 1 + unplaced) : N
    for (const lanes of carried > 1 ? [carried, 1] : [1]) {
      cornerLanes = lanes
      for (const k of sizes) {
        runFor = P.minRun(k)
        const L = routeSized(si)
        if (L) return L
      }
    }
    return undefined
  }
  const routeSized = (si: number): Line | undefined => {
    if (enforce && --budget < 0) throw new TreePlanError(P.starts[si]!.key, "ran out of reroutes fitting the tree to the pins", "order")
    const key = `${si}|${enforce ? 1 : 0}|${cornerLanes}|${runFor}|${[...refused[si]!].sort().join(";")}|${lines.map((L) => (L ? `${L.site},${L.e},${L.nodes.join(",")}/${L.leg.join(",")}` : "")).join("|")}`
    const seen = memo.get(key)
    count("searches")
    if (seen) {
      count("searchesReplayed")
      Object.assign(rejected, seen.rejected)
      return seen.line && copyLine(seen.line)
    }
    const line = search(si)
    if (!line) count("searchesFailed")
    memo.set(key, { line: line && copyLine(line), rejected: { ...rejected } })
    return line
  }
  /** fits(z, 1)'s bound, computed once (the same expression, so the same value). */
  const room1 = hw(1) + clr - 1e-9
  /**
   * Per node, the headings a single line may step onto it with: its band, or none where it is blocked, in
   * the end zone or too tight for one line. Folded into one byte per search (the search's hot check).
   */
  const pass = new Uint8Array(n)
  let passAt = -1
  /** 45° runs: stepOK's answers for the tree as rebuilt, per node and heading (0 unknown, 1 ok, 2 not). */
  const stepCache = new Uint8Array(diag ? n * 8 : 0)
  const search = (si: number): Line | undefined => {
    rebuild()
    if (passAt !== version) {
      passAt = version
      for (let z = 0; z < n; z++) pass[z] = blocked[z] || inEndZone[z] || !(room[z]! >= room1) ? 0 : band[z]!
      stepCache.fill(0)
    }
    // Trunk-only layer changes: only a line placed alone (it makes the trunk) may take a via row.
    viaOK = !LY?.trunkOnly || lines.every((L, i) => !L || i === si)
    rejected.order = rejected.tap = rejected.tree = 0
    // Taps already broken stay someone else's problem; a candidate mustn't break any others.
    const broken = new Set<number>()
    evaluate(undefined, undefined, broken)
    for (const t of touched) best[t] = Infinity
    touched.length = 0
    const heap = new Heap()
    const legs = new Map<number, { e: number; len: number; leg: number[]; site: number }>()
    let found: { cost: number; line: Line } | undefined
    const tailFrom = (z: number) => {
      const tail: number[] = []
      for (let x = z; ; x = next[x]!) {
        tail.push(x)
        if (x === root) break
      }
      return tail
    }
    /**
     * Candidates wait in cost order; one is checked (stage 1 would accept it: the order fits the pins,
     * its tap works) only once the search can't find anything cheaper. So only the cheapest few get the
     * full check, not every improvement.
     */
    const cands = new Heap()
    const pending: { L: Line; key: string }[] = []
    /**
     * Where a newcomer lands in the order depends only on how it meets the tree (the node, the way in,
     * its exit and first heading), not on its route before that: once one such join is out of order,
     * the rest are too.
     */
    const outOfOrder = new Set<string>()
    const candidate = (cost: number, L: Line, key: string) => {
      if (refused[si]!.has(key)) return
      L.join = key
      pending.push({ L, key })
      cands.push(cost, pending.length - 1)
    }
    const settleUpTo = (g: number) => {
      while (!found && cands.size && cands.peek() <= g + 1e-9) {
        const k = cands.pop()
        const cost = cands.popped
        const { L, key } = pending[k]!
        if (outOfOrder.has(key)) {
          rejected.order++
          continue
        }
        add(L)
        count("candidateChecks")
        const ev = evaluate(si, broken)
        remove(L)
        if (ev.bad === undefined) found = { cost, line: L }
        else {
          rejected[ev.reason ?? "tap"]++
          if (ev.reason === "order") outOfOrder.add(key)
        }
      }
    }
    /** The nodes up to a state: each state follows its predecessor straight along its heading. */
    const bodyTo = (state: number) => {
      const chain: number[] = []
      for (let x = state; x >= 0; x = prev[x]!) chain.push(x)
      chain.reverse()
      const first = chain[0]!
      const body = [Math.floor(first / S / 8)]
      for (let i = 1; i < chain.length; i++) {
        const to = Math.floor(chain[i]! / S / 8)
        const d = Math.floor(chain[i]! / S) % 8
        // A via: the same cell on the next layer.
        if (LY && isVia(body[body.length - 1]!, to)) {
          body.push(to)
          continue
        }
        for (let x = body[body.length - 1]!; x !== to; ) body.push((x = nb(x, d)))
      }
      return { first, body }
    }
    /** A join at z, reached from `state` straight along d (passing every node in between). */
    const offer = (cost: number, state: number, d: number, z: number) => {
      const { first, body } = bodyTo(state)
      for (let x = body[body.length - 1]!; nb(x, d) !== z; ) body.push((x = nb(x, d)))
      const lg = legs.get(first)!
      candidate(cost, { start: si, site: lg.site, e: lg.e, legLen: lg.len, leg: lg.leg, nodes: [...body, ...tailFrom(z)] }, `${lg.site},${z},${d},${lg.e},${Math.floor(first / S) % 8}`)
    }
    /**
     * Whether every straight of the run up to a state and on to z is long enough for m lanes. The last
     * carries on into the tree, so it counts only when it ends at a merge (`last`).
     */
    const straightsFit = (state: number, m: number, z: number, last = false) => {
      if (P.minRun(m) <= runFor + 1e-9 && !last) return true
      const { body } = bodyTo(state)
      const poly = removeCollinear([...body.map(pos), pos(z)])
      for (let i = 0; i + (last ? 1 : 2) < poly.length; i++) if (dist(poly[i]!, poly[i + 1]!) < P.minRun(m) - 1e-9) return false
      return true
    }
    /** Meet the tree at z square, on a straight, away from its bends; or carry on straight into the start of a run. */
    const join = (cost: number, state: number, d: number, z: number) => {
      if (z === root || !accepts[z] || (LY && viaNode[z])) return
      const o = outDir(z)
      if (o === d) {
        // Straight into the start of a run, or into a lone bend (whose line then merges here).
        const ks = kids.get(z) ?? []
        if (ks.length > 1 || (ks.length === 1 && (tapAt[z] || ahead[z]! < P.minRun(blockAfter[z]!) - 1e-9))) return
        // The newcomer carries this branch on upstream: its own straights join its block.
        if (!straightsFit(state, blockAfter[z]!, z, ks.length === 1)) return
        offer(cost + follow[z]!, state, d, z)
      } else if (perpendicular(o, d) || (diag && turnOf(o, d) === 1)) {
        // Square, or (45° runs) at 45° heading on with the run.
        const need = P.minRun(blockAfter[z]!)
        // Onto the loose end of a run: the newcomer turns there, a corner of its block.
        if (!(kids.get(z) ?? []).length) {
          if (tapAt[z] || ahead[z]! < need - 1e-9 || !straightsFit(state, blockAfter[z]!, z)) return
          return offer(cost + P.bendCost + follow[z]!, state, d, z)
        }
        if (bend[z] || tapAt[z] || behind[z]! < need - 1e-9 || ahead[z]! < need - 1e-9) return
        offer(cost + P.bendCost + follow[z]!, state, d, z)
      }
    }
    const free = (z: number, d: number) => (pass[z]! & (1 << d)) !== 0
    /**
     * 45° runs: a step mustn't cross the tree or an exit between nodes, and a diagonal step longer than
     * a cell needs the room its middle lacks.
     */
    const stepOK = (x: number, z: number, d: number) => {
      if (!diag) return true
      // z is always x's neighbour along d: the answer depends on (x, d) and the tree as rebuilt.
      const k = x * 8 + d
      const known = stepCache[k]!
      if (known) return known === 1
      const ok = stepCheck(x, z, d)
      stepCache[k] = ok ? 1 : 2
      return ok
    }
    const stepCheck = (x: number, z: number, d: number) => {
      if (d >= 4) {
        if (NL === 1 ? nearPad[x] || nearPad[z] : nearPad[cellOf(x)] || nearPad[cellOf(z)]) return false
        const extra = edgeLen(x, z) / 2 - h * Math.SQRT1_2
        if (extra > 1e-9 && (room[x]! < hw(1) + clr + extra - 1e-9 || room[z]! < hw(1) + clr + extra - 1e-9)) return false
        return !crossesTree(x, z, true)
      }
      return !crossesTree(x, z, false)
    }
    const relax = (ns: number, cost: number, from: number) => {
      if (cost >= best[ns]! - 1e-12) return
      if (best[ns] === Infinity) touched.push(ns)
      best[ns] = cost
      prev[ns] = from
      heap.push(cost, ns)
    }
    /**
     * Run straight from `from` (a fresh or ready state at node id) along d for minRun, then land ready.
     * Nothing may turn or join on the way; the first step is a turn when `turn` is set (it can't join).
     */
    const jump = (from: number, id: number, d: number, g: number, turn: boolean, need = runFor, rowNeed = 0, rowRun = 0) => {
      if (turn && !fits(id, cornerLanes)) return
      let cost = g + (turn ? P.bendCost : 0)
      let run = 0
      for (let x = id, step = 0; ; step++) {
        const z = nb(x, d)
        if (z < 0) return
        if (!stepOK(x, z, d)) return
        const L = stepLen[x * 8 + d]!
        cost += L * guideFac[x * 8 + d]!
        run += L
        if (inTree(z)) {
          if (!(turn && step === 0) && run >= need - 1e-9 && run > rowRun + 1e-9) join(cost, from, d, z)
          return
        }
        if (!free(z, d)) return
        // Out of a via row: as wide as the row until it has fanned back in.
        if (rowNeed && run <= rowRun + 1e-9 && room[z]! < rowNeed - 1e-9) return
        if (run >= need - 1e-9) return relax(sid(z, d, 1), cost, from)
        x = z
      }
    }
    /**
     * Layers: change layer on this straight. Run on for half the via row (as wide as the row) to its centre,
     * change layer there (every line pays its via), then run straight on the new layer for the other half
     * and a minimum run before turning or joining. The row's footprint must be clear on every layer.
     */
    const viaJump = (from: number, id: number, d: number, g: number) => {
      if (!LY || NL < 2 || !viaOK) return
      const row = rowOf(cornerLanes)
      const half = Math.max(h, row.length / 2)
      const rowNeed = row.halfWidth + clr
      const la = layerOf(id)
      let cost = g
      let run = 0
      let x = id
      while (run < half - 1e-9) {
        const z = nb(x, d)
        if (z < 0 || !stepOK(x, z, d) || inTree(z) || !free(z, d) || room[z]! < rowNeed - 1e-9) return
        const L = edgeLen(x, z)
        cost += L * guideFac[x * 8 + d]!
        run += L
        x = z
      }
      if (LY.ok && !rowSiteOK(pos0(x), cornerLanes)) return
      const s1 = sid(x, d, 2)
      if (cost >= best[s1]! - 1e-12) return
      if (best[s1] === Infinity) touched.push(s1)
      best[s1] = cost
      prev[s1] = from
      for (let l = 0; l < NL; l++) {
        if (l === la) continue
        // The barrels go through every layer: the row's half behind the centre must be clear on the others too.
        let clear = true
        for (let k = 0; k < NL && clear; k++) {
          if (k === la) continue
          let z = twin(x, k)
          if (inTree(z) || blocked[z] || inEndZone[z] || band[z] !== OPEN || room[z]! < rowNeed - 1e-9) clear = false
          for (let back = 0; clear && back < half - 1e-9; ) {
            const y = nb(z, opposite(d))
            if (y < 0) break
            back += edgeLen(y, z)
            z = y
            if (inTree(z) || blocked[z] || room[z]! < rowNeed - 1e-9) clear = false
          }
        }
        if (!clear) continue
        const v = twin(x, l)
        const s2 = sid(v, d, 2)
        const c2 = cost + LY.viaCost
        if (c2 >= best[s2]! - 1e-12) continue
        if (best[s2] === Infinity) touched.push(s2)
        best[s2] = c2
        prev[s2] = s1
        jump(s2, v, d, c2, false, half + runFor, rowNeed, half)
      }
    }

    sites[si]!.forEach((site, sk) => {
    const home = site.node
    // A via sits on no run, no exit and nothing's band.
    if (site.via && (inTree(home) || blocked[home] || band[home] !== OPEN || inEndZone[home])) return
    for (let e = 0; e < 4; e++) {
      const ev = { x: DX[e]!, y: DY[e]! }
      const half = site.half(ev)
      const leg: number[] = [home]
      for (let z = nb(home, e); z >= 0; z = nb(z, e)) {
        const t = dist(pos(z), site.pos)
        if (t > site.legFree[e]! + 1e-9 || blocked[z] || (inEndZone[z] && !inTree(z))) break
        // The shortest exit any lane could use; the exact one is checked once the tree is known.
        const minExit = half + P.exitBase
        if (inTree(z)) {
          const o = outDir(z)
          if (z !== root && perpendicular(o, e) && !bend[z] && !tapAt[z] && !(LY && viaNode[z]) && ahead[z]! >= P.tapRun(blockAfter[z]!) - 1e-9 && backToBend[z]! >= P.tapBack(blockAfter[z]!) - 1e-9 && accepts[z] && t >= minExit - 1e-9)
            candidate(t + site.extra + follow[z]!, { start: si, site: sk, e, legLen: t, leg: [...leg], nodes: tailFrom(z) }, `tap ${sk},${z},${e}`)
          break
        }
        if ((band[z]! & bit(e)) === 0) break
        if (t >= minExit - 1e-9 && t <= P.maxLeg + 1e-9 && band[z] === OPEN && fits(z, 1))
          for (const hd of [(e + 1) % 4, (e + 3) % 4]) {
            const st = sid(z, hd, 0)
            if (t + site.extra < best[st]!) {
              if (best[st] === Infinity) touched.push(st)
              best[st] = t + site.extra
              prev[st] = -1
              legs.set(st, { e, len: t, leg: [...leg], site: sk })
              jump(st, z, hd, t + site.extra, false)
            }
          }
        leg.push(z)
      }
    }
    })

    while (heap.size) {
      const st = heap.pop()
      const g = heap.popped
      if (g > best[st]! + 1e-12) continue
      settleUpTo(g)
      if (found) break
      // States are small non-negative integers: integer division is exact.
      const hd = ((st / S) | 0) % 8
      const id = (st / S / 8) | 0
      for (let d = 0; d < (diag ? 8 : 4); d++) {
        // Turns of 45° (with 45° runs) and 90°; nothing sharper.
        if (turnOf(d, hd) > 2) continue
        if (d !== hd) {
          jump(st, id, d, g, true)
          continue
        }
        const z = nb(id, d)
        if (z < 0 || !stepOK(id, z, d)) continue
        const cost = g + stepLen[id * 8 + d]! * guideFac[id * 8 + d]!
        if (inTree(z)) join(cost, st, d, z)
        else if (free(z, d)) relax(sid(z, d, 1), cost, st)
      }
      if (LY) viaJump(st, id, hd, g)
    }
    settleUpTo(Infinity)
    return found?.line
  }
  const rejected = { order: 0, tap: 0, tree: 0 }
  let viaOK = true

  /**
   * Taking a line out can leave another line's merge or tap on a bend, or too close to one. Find the
   * first such node and the lines to move off it: those through its side branches, else its tap.
   */
  const firstConflict = (): number[] | undefined => {
    rebuild()
    for (const id of treeNodes) {
      const ks = kids.get(id) ?? []
      const side = ks.filter((c) => outDir(c) !== outDir(id))
      // Sized for the block as it stands (blockAfter counts one more line on a branch).
      const m = id === root ? N : Math.max(1, blockAfter[id]! - (chainIsTrunk(id) ? 0 : 1))
      const bad = bend[id]
        ? ks.length > 1 || tapAt[id]
        : (side.length > 0 && (behind[id]! < P.minRun(m) - 1e-9 || ahead[id]! < P.minRun(m) - 1e-9)) || (tapAt[id] && id !== root && (ahead[id]! < P.tapRun(m) - 1e-9 || backToBend[id]! < P.tapBack(m) - 1e-9))
      if (!bad) continue
      const through = (L: Line) => (side.length ? side.some((c) => L.nodes.includes(c)) && !(bend[id] && ks.length > 1 && L.nodes.includes(ks.reduce((m, c) => (flow[c]! > flow[m]! ? c : m)))) : L.nodes[0] === id)
      const out = lines.filter((L): L is Line => !!L && through(L)).map((L) => L.start)
      if (out.length) return out
    }
    return undefined
  }
  /** A line stage 1 wouldn't accept on the current tree: out of order, or a tap that doesn't fit. */
  const badLine = (): number[] | undefined => {
    const ev = evaluate()
    return ev.bad === undefined ? undefined : [ev.bad]
  }
  const noRoute = (si: number) => {
    const key = P.starts[si]!.key
    if (rejected.order > 0 && P.endOrder) {
      const i = P.endOrder.indexOf(key)
      const nbrs = [P.endOrder[i - 1], P.endOrder[i + 1]].filter(Boolean).join(" and ")
      return new TreePlanError(key, `no tree brings ${key} to its place at the end${nbrs ? `, between ${nbrs}` : ""}, with the other lines in theirs`, "order")
    }
    return new TreePlanError(key, `no way from pad ${key} into the bundle`)
  }
  const settle = (pending: number[]) => {
    for (let guard = 0; guard < 8 * N; guard++) {
      const out = firstConflict() ?? badLine()
      if (out) {
        for (const si of out) if (enforce && ++evictions[si]! > 4) throw new TreePlanError(P.starts[si]!.key, `line ${P.starts[si]!.key} keeps being pushed out of order`, "order")
        for (const si of out) {
          remove(lines[si]!)
          pending.push(si)
        }
        continue
      }
      if (!pending.length) return
      const later: number[] = []
      for (const si of pending) {
        if (lines[si]) continue
        let L = route(si)
        // Out of order with nowhere to go: lift the lines in its way, place it, then them (nearest pin
        // first). First the lines it was inverted with; then every line whose pin lies between them.
        const rk = (x: number) => rank.get(P.starts[x]!.key)!
        for (let level = 0; !L && enforce && rejected.order > 0 && level < 2; level++) {
          const ps = (partners.get(si) ?? []).filter((x) => lines[x])
          let lift = ps
          if (level === 1) {
            const span = [si, ...(partners.get(si) ?? [])].map(rk)
            const lo = Math.min(...span) - 1
            const hi = Math.max(...span) + 1
            lift = lines.filter((x): x is Line => !!x && rk(x.start) >= lo && rk(x.start) <= hi).map((x) => x.start)
          }
          if (!lift.length) continue
          for (const x of lift) remove(lines[x]!)
          later.push(...lift)
          L = route(si)
        }
        later.sort((a, b) => Math.abs(rank.get(P.starts[a]!.key)! - rank.get(P.starts[si]!.key)!) - Math.abs(rank.get(P.starts[b]!.key)! - rank.get(P.starts[si]!.key)!))
        if (!L) throw noRoute(si)
        add(L)
      }
      pending = later
    }
    throw new TreePlanError("tree", "the tree wouldn't settle: lines keep pushing each other off their merges", enforce ? "order" : "route")
  }

  /** The current tree as stage 1 takes it. */
  const current = () => {
    const tapPoints: Record<string, Pt> = {}
    for (const L of lines) if (L) tapPoints[P.starts[L.start]!.key] = pos(L.nodes[0]!)
    return { ...chains(), tapPoints, vias: viasOf() }
  }
  const viasOf = () => {
    const vias: Record<string, Pt> = {}
    for (const L of lines) if (L && sites[L.start]![L.site]!.via) vias[P.starts[L.start]!.key] = sites[L.start]![L.site]!.pos
    return vias
  }
  /** Hand the settled tree to stage 1; move each line it refuses off that join, and settle again. */
  const validate = () => {
    if (!P.validate) return
    for (let tries = 0; ; tries++) {
      count("stage1Checks")
      const key = P.validate(current())
      if (key === undefined) return
      const si = P.starts.findIndex((st) => st.key === key)
      const L = si >= 0 ? lines[si] : undefined
      if (!L || tries > VALIDATE_TRIES * N) throw new TreePlanError(key, `stage 1 can't route line ${key} on any tree found`)
      if (L.join) refused[si]!.add(L.join)
      remove(L)
      budget += 2
      settle([si])
    }
  }

  /** Give up on this seed once its tree costs more than another seed's plan (see `TreeProblem.bound`). Only free builds: a pin-order build is the same for every seed. */
  const checkBound = () => {
    if (P.bound === undefined || enforce) return
    if (treeCost() > P.bound * BOUND_SLACK) {
      count("seedsBounded")
      throw new PlanBounded("tree", `costs more than ${BOUND_SLACK}× the best plan another seed found`)
    }
  }
  /** Route every line in this sequence, then rip up and reroute until the tree settles. */
  let rounds = 0
  const build = (sequence: number[]) => {
    for (const si of sequence) {
      const L = route(si)
      if (!L) throw noRoute(si)
      add(L)
      settle([])
      // A tree only grows dearer as lines go in.
      checkBound()
    }
    for (rounds = 0; rounds < P.rounds; rounds++) {
      let changed = false
      // Thorough: rip up and reroute in the reverse order of the build, so the lines placed last, which
      // had to take whatever way in was left, get the first chance at a better one.
      for (const si of P.thorough ? [...sequence].reverse() : sequence) {
        const old = lines[si]!
        const before = lines.map((L) => L && L.nodes.join(",") + "|" + L.leg.join(","))
        remove(old)
        settle([si])
        if (lines.some((L, i) => (L && L.nodes.join(",") + "|" + L.leg.join(",")) !== before[i])) changed = true
      }
      if (!changed) break
    }
    branchRipUp(sequence)
  }
  /**
   * Branch rip-up: a line rerouted alone can only follow the others, so a branch whose lines would all
   * be better off elsewhere stays put. Take out every line through one branch (and the branches on it),
   * reroute them together in build order, and keep the result if the tree is cheaper.
   */
  const branchRipUp = (sequence: number[]) => {
    const rank = new Map(sequence.map((si, i) => [si, i]))
    for (let round = 0; round < (P.branchRounds ?? 0); round++) {
      rebuild()
      // A branch starts at every child of a node with more than one: the lines through it.
      const groups = new Map<string, number[]>()
      for (const id of treeNodes) {
        const ks = kids.get(id) ?? []
        if (ks.length < 2) continue
        for (const c of ks) {
          const g = lines.filter((L): L is Line => !!L && L.nodes.includes(c)).map((L) => L.start)
          // One line alone is what the per-line rounds already did; all of them is a rebuild.
          if (g.length < 2 || g.length === N) continue
          g.sort((a, b) => rank.get(a)! - rank.get(b)!)
          groups.set(g.join(","), g)
        }
      }
      let improved = false
      for (const g of groups.values()) {
        if (g.some((si) => !lines[si])) continue
        const before = treeCost()
        const saved = lines.slice()
        const savedBudget = budget
        const restore = () => {
          for (const L of lines) if (L) remove(L)
          for (const L of saved) if (L) add(L)
          budget = savedBudget
        }
        try {
          for (const si of g) remove(lines[si]!)
          settle([...g])
          if (treeCost() < before - 1e-6) improved = true
          else restore()
        } catch (err) {
          if (!(err instanceof TreePlanError)) throw err
          restore()
        }
      }
      if (!improved) break
    }
  }
  const treeCost = () => {
    rebuild()
    let cost = 0
    for (const id of treeNodes) {
      if (id === root || flow[id]! === 0) continue
      const j = next[id]!
      const turn = j !== root && outDir(j) !== outDir(id)
      cost += (edgeLen(id, j) * guideFac[id * 8 + outDir(id)]! + (turn ? P.bendCost : 0)) * fa(flow[id]!)
      if (LY && isVia(id, j)) cost += LY.viaCost * flow[id]!
    }
    for (const L of lines) if (L) cost += L.legLen + sites[L.start]![L.site]!.extra
    return cost
  }
  const farthestFirst = seedOrder(P)
  // A: build freely (farthest first), then hold the tree to the pins: reroute lines it delivers out of
  // order until none are. B, C: if that can't be untangled, build again holding the order from the
  // start, placing lines in pin order (each lands at the edge of the lines already placed), then the
  // reverse. The first to succeed wins.
  // Fixed pins: first build freely (farthest first); if that tree already delivers the pins' order,
  // done. Otherwise build again holding the order from the start, placing lines in pin order (each
  // lands at the edge of the lines already placed), then in reverse. Last, go back to the free tree
  // and reroute the lines it delivers out of order until none are. The first to succeed wins; each
  // has a budget of reroutes, so one that can't untangle gives way quickly.
  type Attempt = { enforce: boolean; sequence: number[]; repair: number; reuse?: boolean }
  const attempts: Attempt[] = [{ enforce: false, sequence: farthestFirst, repair: P.endOrder ? 0 : Infinity }]
  if (P.endOrder) {
    const byPin = [...P.endOrder].map((k) => P.starts.findIndex((st) => st.key === k)).filter((i) => i >= 0)
    attempts.push(
      { enforce: true, sequence: byPin, repair: 3 * N },
      { enforce: true, sequence: [...byPin].reverse(), repair: 3 * N },
      { enforce: false, sequence: farthestFirst, repair: 3 * N, reuse: true },
    )
  }
  let freeTree: { lines: Line[]; rounds: number; order: string[] } | undefined
  let lastError: unknown
  let ok = false
  const pinOrderFailed = P.endOrder ? pinOrderMemo(grid, P, perChain) : undefined
  for (const [ai, a] of attempts.entries()) {
    reset()
    enforce = a.enforce
    budget = 6 * N
    try {
      const known = a.enforce ? pinOrderFailed?.get(ai) : undefined
      if (known) {
        count("pinOrderReplayed")
        throw known
      }
      if (a.reuse && freeTree) {
        for (const L of freeTree.lines) add(L)
        rounds = freeTree.rounds
      } else {
        build(a.sequence)
        if (!a.enforce) {
          freeTree = { lines: lines.filter((L): L is Line => !!L), rounds, order: evaluate().order }
          checkBound()
        }
      }
      budget = a.repair
      enforce = !!P.endOrder
      settle([])
      validate()
      ok = true
      break
    } catch (err) {
      if (!(err instanceof TreePlanError)) throw err
      if (a.enforce) pinOrderFailed?.set(ai, err)
      if (err instanceof PlanBounded) throw err
      // Keep the most telling error: a line with no place beats running out of reroutes.
      if (!lastError || !err.message.startsWith("ran out")) lastError = err
      // Only order trouble is worth another attempt; a pad that can't reach the tree can't anyway.
      // Once the free tree is built every pad can reach it, so later failures are all order trouble.
      if (err.kind !== "order" && !(freeTree && P.endOrder)) break
    }
  }
  if (!ok) {
    const err = lastError as TreePlanError
    if (!freeTree || !P.endOrder) throw err
    // Every line routes with free pins: say what goes wrong with these, and what free pins would give.
    const named = err.kind === "order" && !err.message.startsWith("ran out")
    const why = named ? err.message : `no tree brings every line to its pin in order (${err.key} found no place that keeps it)`
    throw new TreePlanError(err.key, `${why}; with free pins the tree delivers ${freeTree.order.join(", ")} (index 0 at the trunk's right)`, "order")
  }

  // Cost of the final tree.
  const cost = treeCost()

  const { path, branches } = chains()
  const final = evaluate()
  if (final.bad !== undefined) throw new TreePlanError(P.starts[final.bad]!.key, `the tree wouldn't settle: line ${P.starts[final.bad]!.key} has no valid ${final.reason === "order" ? "place in the order" : "tap"}`, final.reason === "order" ? "order" : "route")
  const tapPoints: Record<string, Pt> = {}
  for (const L of lines) tapPoints[P.starts[L!.start]!.key] = pos(L!.nodes[0]!)
  const vias = viasOf()
  return { order: final.order, path, branches, tapPoints, ...(Object.keys(vias).length ? { vias } : {}), cost, rounds }
}

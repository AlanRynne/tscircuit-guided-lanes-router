import { type Pt, type RectShape, EPS, add, cross, dist, dot, mul, norm, perpLeft, pointInShape, segSegDist, segShapeDist, sub } from "./geometry"
import { type Pad, type ResolvedBundle, centroid, defaultCornerLength, fail, minSegmentLength, netMatcher, obstacleShape, padsOf } from "./bundle"
import { type Crowd, padCrowd, padExitDirection } from "./router"
import { cornerLeads, leadEnd } from "./corner"
import { GuidedLanesError } from "./errors"
import { pointInPolygon } from "./rules"
import { traceIndex } from "./spatial"
import { copperLayers, placeViaRow } from "./viarow"
import type { GuidedPt, SimpleRouteJsonInput } from "./types"

/**
 * `path: "auto"` on a direct-entry bundle: plan the guide instead of drawing a straight line between the
 * two pad groups.
 *
 * - Each end starts in front of its pad group, heading straight out of the pads (the way stage 1's stubs
 *   leave them), far enough out for the stubs to reach their lanes.
 * - Between the ends, an A* search on a square lattice anchored at the start finds the cheapest octilinear
 *   corridor whose every point keeps the bundle's half width plus clearance from other nets' pads, holes and
 *   copper and from the board edge. Turns are 45° only (a right angle is two of them with a straight between,
 *   so no corner is ever cut), and a straight between two turns is at least the bundle's corner length, the
 *   room the outermost lane needs to turn without a short segment. Points near an obstacle cost a little
 *   more, so the corridor keeps to the middle of a gap.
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
}

/** The two pad groups of a direct-entry bundle and the way each is left. */
interface EndGroup {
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
    return planOnce(srj, rb, { ...opts, step: fine })
  }
}

function planOnce(srj: SimpleRouteJsonInput, rb: ResolvedBundle, opts: AutoPathOptions): AutoPathResult {
  const N = rb.connections.length
  const w = rb.width
  const p = rb.pitch
  const lmin = minSegmentLength(w)
  const dMax = ((N - 1) * p) / 2
  const halfBundle = dMax + w / 2
  const c0 = defaultCornerLength(dMax, w)

  const [A, B] = endGroups(srj, rb, opts.exits, opts.fitStubs, opts.inward)
  // Lattice: fine enough to thread gaps, coarse enough that a corner length is a few steps.
  const h = opts.step ?? defaultStep(c0)
  const K = Math.max(1, Math.ceil(c0 / h - 1e-9))
  const halfK = Math.ceil(K / 2)

  // Each end: the guide starts `standoff` in front of the pads and runs straight out for a lead, the length the
  // outermost stub needs to reach its lane at 45° (pads wider than the bundle), before it may turn or change
  // layer. It may start off the pads' centre line by up to `maxOffset`, which costs `offsetCost` per mm and
  // lengthens the lead by as much.
  const extra = opts.extraStandoff ?? [0, 0]
  const standoff = (k: 0 | 1) => Math.max(0.5, 2 * lmin) + (opts.standoff ?? 0) + extra[k]
  const lead = (g: EndGroup) => Math.max(0, g.halfSpan - dMax) + lmin
  const maxOffset = (g: EndGroup) => Math.max(2, g.halfSpan)
  const offsetCost = 1
  const S0 = add(A.c, mul(A.n, A.front + standoff(0)))
  const E0 = add(B.c, mul(B.n, B.front + standoff(1)))

  const box = searchBox(rb, S0, E0, halfBundle)
  const ix0 = Math.floor((box.minX - S0.x) / h)
  const iy0 = Math.floor((box.minY - S0.y) / h)
  const nx = Math.ceil((box.maxX - S0.x) / h) - ix0 + 1
  const ny = Math.ceil((box.maxY - S0.y) / h) - iy0 + 1
  if (nx < 2 || ny < 2) fail("CONFIG_INVALID", rb, `path: "auto" can't lay a search grid over the board (${nx}×${ny} cells)`)
  const at = (i: number, j: number): Pt => ({ x: S0.x + (i + ix0) * h, y: S0.y + (j + iy0) * h })
  const cellOf = (q: Pt) => {
    const i = Math.round((q.x - S0.x) / h) - ix0
    const j = Math.round((q.y - S0.y) / h) - iy0
    return i < 0 || j < 0 || i >= nx || j >= ny ? -1 : j * nx + i
  }

  // Layers the search may use, and the via row a layer change takes (placeViaRow: the same geometry stage 1 lays).
  const names = copperLayers(rb.rules.layerCount)
  // Default: the outer layers (inner ones are often planes, and reaching them takes two rows from surface pads).
  const layers = opts.layers ?? (opts.vias === false ? [rb.layer] : names.filter((l) => l === "top" || l === "bottom"))
  const L = layers.length
  const padOn = (pad: Pad, l: string) => pad.layers.includes(l) || pad.point.layer === l
  const startLayers = layers.map((l, i) => (A.pads.every((q) => padOn(q, l)) ? i : -1)).filter((i) => i >= 0)
  const endLayers = new Set(layers.map((l, i) => (B.pads.every((q) => padOn(q, l)) ? i : -1)).filter((i) => i >= 0))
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

  // Clearance field per layer: the room each lattice point has (mm beyond what the bundle needs). The ends are
  // checked first on a field over just the cells their leads cross: a bundle with no room to leave its pads is
  // refused before the whole board's field is built (the same values: a point's room doesn't depend on the window).
  const margin = 1
  const fieldOver = (i0: number, j0: number, wx: number, wy: number) =>
    layers.map((l) => clearanceField(srj, rb, l, { nx: wx, ny: wy, at: (i, j) => at(i + i0, j + j0), h }, dMax, margin, [A, B], [S0, E0], opts.copper ?? []))

  // The ends: per lateral offset, the guide's end point, its lead's far point (a lattice cell), and the cost.
  interface End {
    pt: Pt
    cell: number
    cost: number
    lead: number
  }
  const endsOf = (g: EndGroup, P0: Pt, okLayers: number[], room: (l: number, dc: number, cell: number) => number): Map<number, End>[] => {
    const lat = perpLeft(g.n)
    const [lo, hi] = g.offsets
    const M = Math.ceil(Math.max(maxOffset(g), Number.isFinite(lo) ? Math.abs(lo) : 0, Number.isFinite(hi) ? Math.abs(hi) : 0) / h)
    const byLayer = layers.map(() => new Map<number, End>())
    for (let o = -M; o <= M; o++) {
      const off = o * h
      if (off < lo - 1e-9 || off > hi + 1e-9) continue
      const len = lead(g) + Math.abs(off)
      const far = add(add(P0, mul(lat, off)), mul(g.n, len))
      const cell = cellOf(far)
      if (cell < 0) continue
      const q = at(cell % nx, Math.floor(cell / nx))
      // The end point: back from the lattice cell along the pads' direction, by the lead.
      const along = dot(sub(q, add(P0, mul(lat, off))), g.n)
      const pt = sub(q, mul(g.n, along))
      // The lead must be clear on its layer, all the way from the end point to the cell.
      const steps = Math.ceil(along / (h / 2))
      for (const l of okLayers) {
        let clear = along > 0
        for (let t = 0; t <= steps && clear; t++) {
          const c2 = cellOf(add(pt, mul(g.n, (along * t) / steps)))
          clear = c2 >= 0 && room(l, octant(g.n) % 4, c2) >= 0
        }
        if (!clear) continue
        const e = { pt, cell, cost: along + Math.abs(off) * offsetCost, lead: along }
        const was = byLayer[l]!.get(cell)
        if (!was || was.cost > e.cost) byLayer[l]!.set(cell, e)
      }
    }
    return byLayer
  }
  // The cells the ends' leads cross (every lead clear, so none is skipped), then their window's field.
  let wi0 = nx, wj0 = ny, wi1 = -1, wj1 = -1
  const visit = (_l: number, _dc: number, c: number) => {
    const i = c % nx
    const j = Math.floor(c / nx)
    wi0 = Math.min(wi0, i)
    wi1 = Math.max(wi1, i)
    wj0 = Math.min(wj0, j)
    wj1 = Math.max(wj1, j)
    return 0
  }
  endsOf(A, S0, startLayers, visit)
  endsOf(B, E0, [...endLayers], visit)
  let starts: Map<number, End>[] = layers.map(() => new Map())
  let goals: Map<number, End>[] = layers.map(() => new Map())
  if (wi1 >= 0) {
    const wx = wi1 - wi0 + 1
    const window = fieldOver(wi0, wj0, wx, wj1 - wj0 + 1)
    const inWindow = (l: number, dc: number, c: number) => window[l]![dc]![(Math.floor(c / nx) - wj0) * wx + (c % nx) - wi0]!
    starts = endsOf(A, S0, startLayers, inWindow)
    goals = endsOf(B, E0, [...endLayers], inWindow)
  }
  if (!starts.some((m) => m.size) || !goals.some((m) => m.size))
    fail("BUNDLE_DOES_NOT_FIT", rb, `path: "auto": no room for the bundle to leave the ${starts.some((m) => m.size) ? "far" : "start"} end's pads straight on any layer they are on`, "path")
  const rooms = fieldOver(0, 0, nx, ny)

  // A* over (layer, cell, heading, steps since the last turn).
  const cells = nx * ny
  const KS = K + 1
  const nState = L * cells * 8 * KS
  if (nState > 8e7) fail("CONFIG_INVALID", rb, `path: "auto" can't search this board at a ${h} mm step (${nx}×${ny} cells on ${L} layers)`)
  const g = new Float32Array(nState).fill(Infinity)
  const from = new Int32Array(nState).fill(-1)
  const closed = new Uint8Array(nState)
  const dA = octant(A.n)
  const dB = (octant(B.n) + 4) % 8
  const sid = (l: number, c: number, d: number, k: number) => ((l * cells + c) * 8 + d) * KS + k
  const unpack = (s: number) => {
    const k = s % KS
    const d = Math.floor(s / KS) % 8
    const lc = Math.floor(s / KS / 8)
    return { k, d, c: lc % cells, l: Math.floor(lc / cells) }
  }
  // Heuristic: octile distance to the box around every goal cell.
  let gx0 = Infinity, gx1 = -Infinity, gy0 = Infinity, gy1 = -Infinity
  for (const m of goals)
    for (const c of m.keys()) {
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
  const k0 = Math.max(0, K - halfK)
  starts.forEach((m, l) => {
    for (const [c, e] of m) {
      // The lead is straight already: it counts towards the straight a first turn or via row needs.
      const s0 = sid(l, c, dA, k0)
      if (e.cost < g[s0]!) {
        g[s0] = e.cost
        heap.push(s0, e.cost + H(c))
      }
    }
  })
  const turnCost = 0.5 * h + 0.2
  const nearCost = 0.6
  // A layer neither end's pads are on costs a little more per mm, so the guide comes back once it is past what
  // it went under.
  const layerCost = layers.map((_, l) => (startLayers.includes(l) || endLayers.has(l) ? 0 : 0.15))
  const relax = (s: number, ns: number, cost: number, nc: number) => {
    const ng = g[s]! + cost
    if (ng < g[ns]! - 1e-6) {
      g[ns] = ng
      from[ns] = s
      heap.push(ns, ng + H(nc))
    }
  }
  // A goal reached is pushed once more as a terminal (id -1 - s) with its end's cost added; the first terminal popped wins.
  let expanded = 0
  let found = -1
  while (heap.size) {
    const s = heap.pop()
    if (s < 0) {
      found = -1 - s
      break
    }
    if (closed[s]) continue
    closed[s] = 1
    expanded++
    const { k, d, c, l } = unpack(s)
    if (d === dB) {
      const e = goals[l]!.get(c)
      if (e && k >= halfK) heap.push(-1 - s, g[s]! + e.cost)
    }
    const ci = c % nx
    const cj = Math.floor(c / nx)
    for (const turn of [0, -1, 1]) {
      if (turn && k < K) continue
      const nd = (d + turn + 8) % 8
      const room = rooms[l]![nd % 4]!
      // A turn: the cross-section at the corner, in the new heading, must be clear too.
      if (turn && room[c]! < 0) continue
      const v = DIRS[nd]!
      const ni = ci + v.x
      const nj = cj + v.y
      if (ni < 0 || nj < 0 || ni >= nx || nj >= ny) continue
      const nc = nj * nx + ni
      const r = room[nc]!
      if (r < 0) continue
      const step = nd % 2 ? h * Math.SQRT2 : h
      relax(s, sid(l, nc, nd, turn ? 1 : Math.min(K, k + 1)), step * (1 + layerCost[l]! + nearCost * Math.max(0, 1 - r / margin)) + (turn ? turnCost : 0), nc)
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
          if (2 * t <= rowSteps + 1) ok = rooms[l]![d % 4]![q]! >= rowExtra
          if (ok && 2 * t >= rowSteps - 1) ok = rooms[l2]![d % 4]![q]! >= rowExtra
        }
        if (!ok) continue
        const nc = ej * nx + ei
        const step = (d % 2 ? h * Math.SQRT2 : h) * rowSteps
        relax(s, sid(l2, nc, d, k0), step + rowCost, nc)
      }
    }
  }
  if (found < 0)
    fail(
      "BUNDLE_DOES_NOT_FIT",
      rb,
      `path: "auto" found no corridor ${(2 * halfBundle).toFixed(2)} mm wide (plus ${rb.clearance} mm clearance each side) from ${fmt(S0)} to ${fmt(E0)} on ${layers.join(" or ")}${L > 1 ? ", with or without a via row" : ""}; draw a path`,
      "path",
    )

  // States back to a polyline: the start's end point, one vertex per heading change, one in the middle of each
  // via row naming its new layer, and the far end's end point.
  const trail: { c: number; d: number; l: number }[] = []
  for (let s = found; s >= 0; s = from[s]!) trail.push(unpack(s))
  trail.reverse()
  const first = trail[0]!
  const lastT = trail[trail.length - 1]!
  const startEnd = starts[first.l]!.get(first.c)!
  const goalEnd = goals[lastT.l]!.get(lastT.c)!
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
  return {
    path: tidy(pts),
    layer: layers[first.l]!,
    step: h,
    expanded,
    standoff: [standoff(0), standoff(1)],
    exits: [A.n, B.n],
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

/**
 * The directions worth trying to leave each end in, start then end, best first: the one its pads face on
 * average, then each way some of its pads face, most pads first. Pads on two sides of a part's corner face two
 * ways, and the average (the diagonal between them) leaves both sets of stubs at an angle they can't take.
 */
export function exitCandidates(srj: SimpleRouteJsonInput, rb: ResolvedBundle): [Pt[], Pt[]] {
  const [A, B] = endGroups(srj, rb)
  const list = (g: EndGroup, other: EndGroup): Pt[] => {
    const towards = norm(sub(other.c, g.c))
    const count = new Map<number, number>()
    for (const pad of g.pads) {
      const k = octant(padExitDirection(pad, g.pads, towards, other.c, rb, false, padCrowd(srj)))
      count.set(k, (count.get(k) ?? 0) + 1)
    }
    const first = octant(g.n)
    const rest = [...count.entries()].filter(([k]) => k !== first).sort((a, b) => b[1] - a[1] || dot(norm(DIRS[b[0]]!), towards) - dot(norm(DIRS[a[0]]!), towards))
    return [first, ...rest.map(([k]) => k)].map((k) => norm(DIRS[k]!))
  }
  return [list(A, B), list(B, A)]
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
  for (const o of srj.obstacles) {
    if (o.isCopperPour) continue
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

import { obstacleShape } from "./bundle"
import { type Pt, type RectShape, dir, dist, pointInShape, polylineLength, rotate, turnDeg } from "./geometry"
import type { BundleQuality, BundleReport, QualityOptions, SimpleRouteJsonInput, SrjObstacle, SrjTrace } from "./types"

/**
 * Guide quality (brief D-021): what a designer would call a good guide, measured on a routed bundle. Measure only:
 * nothing here steers routing (the planner starts minimising these terms in later steps). Each term has a "good"
 * bound and a "gate" bound; a bundle with every term good is grade A, one past any gate is grade C, the rest B.
 * `score` (0..100) ranks bundles within a grade: each term's badness, 0 at its good bound and 1 at its gate, is
 * weighted and summed.
 *
 *   detour    guide length / the straight 45° (octile) distance between its ends. good ≤ 1.15, gate > 1.4.
 *             (The proposal measures against the shortest free corridor; that needs the planner's room map, so it
 *             comes with the planner that builds one. Octile is the stricter reading: a guide forced round a part
 *             reads long here, which is the point.)
 *   copper    total copper / the sum of each line's straight pad-to-pad distance. Reported beside detour.
 *   bends     guide turning in 45° units per 100 mm of guide (a guide under 100 mm counts as 100 mm, so a short
 *             guide is judged by its count). good ≤ 4, gate > 12. `shortStraight` is the
 *             shortest straight between two corners; under the corner length is a gate.
 *   escape    the angle the guide sweeps round the centre of each end's part before it leaves that part's
 *             reach, worst end. Stretches inside the part's pad area (diving under the chip) don't count. good < 90°, gate ≥ 180° (a wrap round the chip).
 *   courtesy  copper (mm of line) laid in other pads' escape zones (in front of each pad, one pad length deep, on the
 *             pad's layer) or over another part's body on its pads' layer. The bundle's own pads' zones don't
 *             count. Over its own part's body on the pads' layer counts too, except within OWN_BODY_EDGE of the
 *             bundle's own pads, where an inward stub runs to the via row that dives under the chip (under the chip
 *             on the other layer is fine: see dip). good ≤ 1, gate > 10.
 *   vias      via rows (the most vias on any one line). good ≤ 1, gate > 2.
 *   dip       the longest stretch a line spends on another layer before coming back to the layer it left (mm).
 *             Under a chip is allowed, but the grade falls the longer the dip runs. good ≤ 5, gate > 50.
 *   margin    the fit check's least spare room on the guide's straights (mm), when it ran. Reported only.
 */

export const QUALITY_BOUNDS = {
  detour: { good: 1.15, gate: 1.4, weight: 3 },
  bends: { good: 4, gate: 12, weight: 1 },
  escape: { good: 90, gate: 180, weight: 2 },
  courtesy: { good: 1, gate: 10, weight: 2 },
  vias: { good: 1, gate: 2, weight: 1 },
  dip: { good: 5, gate: 50, weight: 1.5 },
} as const

type Term = keyof typeof QUALITY_BOUNDS

/** How far from its own pads (mm, past the pad) a bundle's copper over its own chip's body on the pads' layer is free: room for inward stubs and a via row. */
export const OWN_BODY_EDGE = 2

const wiresOf = (t: SrjTrace) => t.route.filter((r) => r.route_type === "wire") as { x: number; y: number; layer: string; width: number }[]

const octile = (a: Pt, b: Pt) => {
  const dx = Math.abs(a.x - b.x)
  const dy = Math.abs(a.y - b.y)
  return Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy)
}

/** Small pads: what parts are made of (pours, holes and big copper left out). */
const isPad = (o: SrjObstacle) => !o.isCopperPour && !o.isNonPlatedHole && !o.isFanoutSourceKeepout && Math.max(o.width, o.height) < 6 && Math.min(o.width, o.height) > 0

/**
 * Pads grouped into parts: by part name when tscircuit sends it, else by chains of pads closer than a pad's own
 * size plus 1.5 mm (a chip's pad rows join at its corners; a lone two-pad part stays its own).
 */
export function padParts(srj: SimpleRouteJsonInput): SrjObstacle[][] {
  const pads = srj.obstacles.filter(isPad)
  const named = new Map<string, SrjObstacle[]>()
  const rest: SrjObstacle[] = []
  for (const o of pads) {
    const n = o.circuitJsonMetadata?.source_component_name
    if (n) named.set(n, [...(named.get(n) ?? []), o])
    else rest.push(o)
  }
  const parent = rest.map((_, i) => i)
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)))
  const order = rest.map((_, i) => i).sort((a, b) => rest[a]!.center.x - rest[b]!.center.x)
  const reachOf = (o: SrjObstacle) => Math.max(o.width, o.height)
  for (let a = 0; a < order.length; a++) {
    const p = rest[order[a]!]!
    for (let b = a + 1; b < order.length; b++) {
      const q = rest[order[b]!]!
      const r = Math.max(reachOf(p), reachOf(q)) + 1.5
      if (q.center.x - p.center.x > r + 6) break
      if (dist(p.center, q.center) <= r) parent[find(order[a]!)] = find(order[b]!)
    }
  }
  const groups = new Map<number, SrjObstacle[]>()
  rest.forEach((o, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), o]))
  return [...named.values(), ...groups.values()]
}

interface Part {
  pads: SrjObstacle[]
  centre: Pt
  /** Largest pad-centre distance from the centre. */
  radius: number
  /** The pads' bounding box. */
  box: { x0: number; x1: number; y0: number; y1: number }
  /** Escape zones: in front of each pad, away from the part's centre, one pad length deep. */
  zones: { shape: RectShape; layers: string[]; pad: SrjObstacle }[]
  /** The pad ring's inside, shrunk off the pads: a chip's body. Absent for parts too small to have one. */
  body?: { shape: RectShape; layers: string[] }
}

function partInfo(pads: SrjObstacle[]): Part {
  const centre = { x: pads.reduce((s, o) => s + o.center.x, 0) / pads.length, y: pads.reduce((s, o) => s + o.center.y, 0) / pads.length }
  const radius = Math.max(...pads.map((o) => dist(o.center, centre)))
  const zones: Part["zones"] = []
  if (pads.length >= 4)
    for (const o of pads) {
      if (o.shape === "circle") continue
      const s = obstacleShape(o)
      const long = s.width >= s.height ? rotate({ x: 1, y: 0 }, s.rotation ?? 0) : rotate({ x: 0, y: 1 }, s.rotation ?? 0)
      const out = (o.center.x - centre.x) * long.x + (o.center.y - centre.y) * long.y >= 0 ? long : { x: -long.x, y: -long.y }
      const depth = Math.max(s.width, s.height)
      const across = Math.min(s.width, s.height)
      zones.push({
        shape: { center: { x: o.center.x + out.x * depth, y: o.center.y + out.y * depth }, width: s.width >= s.height ? depth : across, height: s.width >= s.height ? across : depth, rotation: s.rotation },
        layers: o.layers,
        pad: o,
      })
    }
  let body: Part["body"]
  if (pads.length >= 8) {
    const xs = pads.map((o) => o.center.x)
    const ys = pads.map((o) => o.center.y)
    const pad = Math.max(...pads.map((o) => Math.max(o.width, o.height)))
    const w = Math.max(...xs) - Math.min(...xs) - pad
    const h = Math.max(...ys) - Math.min(...ys) - pad
    if (w > 0.5 && h > 0.5) body = { shape: { center: centre, width: w, height: h }, layers: pads[0]!.layers }
  }
  const box = {
    x0: Math.min(...pads.map((o) => o.center.x - o.width / 2)),
    x1: Math.max(...pads.map((o) => o.center.x + o.width / 2)),
    y0: Math.min(...pads.map((o) => o.center.y - o.height / 2)),
    y1: Math.max(...pads.map((o) => o.center.y + o.height / 2)),
  }
  return { pads, centre, radius, box, zones, ...(body ? { body } : {}) }
}

const partsMemo = new WeakMap<SimpleRouteJsonInput, Part[]>()
const partsFor = (srj: SimpleRouteJsonInput) => {
  let p = partsMemo.get(srj)
  if (!p) partsMemo.set(srj, (p = padParts(srj).map(partInfo)))
  return p
}

/**
 * The angle (degrees) a path sweeps round `c` from its start until it first leaves `reach` of it. Stretches inside
 * `skip` (a part's own pad area: a bus diving under the chip) don't count as swinging round it.
 */
export function sweepRound(path: Pt[], c: Pt, reach: number, skip?: (p: Pt) => boolean): number {
  let total = 0
  let worst = 0
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!
    const b = path[i]!
    // Sample the segment so a long straight past the centre counts its true angle.
    const n = Math.max(1, Math.ceil(dist(a, b) / 0.5))
    for (let k = 1; k <= n; k++) {
      const p = { x: a.x + ((b.x - a.x) * (k - 1)) / n, y: a.y + ((b.y - a.y) * (k - 1)) / n }
      const q = { x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n }
      if (dist(q, c) > reach) return worst
      if (skip && (skip(p) || skip(q))) continue
      const t = turnDeg({ x: p.x - c.x, y: p.y - c.y }, { x: q.x - c.x, y: q.y - c.y })
      if (Number.isFinite(t)) total += t
      worst = Math.max(worst, Math.abs(total))
    }
  }
  return worst
}

/** Discrete Fréchet distance between two polylines (mm), resampled every `step`: how unlike a hand-drawn guide a planned one is. */
export function likeness(a: Pt[], b: Pt[], step = 0.5): number {
  const sample = (p: Pt[]) => {
    const out: Pt[] = [p[0]!]
    for (let i = 1; i < p.length; i++) {
      const n = Math.max(1, Math.ceil(dist(p[i - 1]!, p[i]!) / step))
      for (let k = 1; k <= n; k++) out.push({ x: p[i - 1]!.x + ((p[i]!.x - p[i - 1]!.x) * k) / n, y: p[i - 1]!.y + ((p[i]!.y - p[i - 1]!.y) * k) / n })
    }
    return out
  }
  let P = sample(a)
  const Q = sample(b)
  // Either direction: a guide drawn from the other end is the same guide.
  const run = (P: Pt[]) => {
    let prev = new Array<number>(Q.length)
    for (let i = 0; i < P.length; i++) {
      const cur = new Array<number>(Q.length)
      for (let j = 0; j < Q.length; j++) {
        const d = dist(P[i]!, Q[j]!)
        if (i === 0 && j === 0) cur[j] = d
        else if (i === 0) cur[j] = Math.max(cur[j - 1]!, d)
        else if (j === 0) cur[j] = Math.max(prev[0]!, d)
        else cur[j] = Math.max(Math.min(prev[j]!, prev[j - 1]!, cur[j - 1]!), d)
      }
      prev = cur
    }
    return prev[Q.length - 1]!
  }
  const fwd = run(P)
  P = [...P].reverse()
  return Math.min(fwd, run(P))
}

/** Length (mm) of the given wires lying in any of `areas` on a shared layer, sampled every 0.05 mm. */
/** Where courtesy is counted: a shape on some layers, less the disks round `free` points (a bundle's own pads). */
export interface CourtesyArea {
  shape: RectShape
  layers: string[]
  free?: { pts: Pt[]; r: number }
}

/** Whether a point lies in a courtesy area. */
export const inArea = (q: Pt, z: CourtesyArea) => pointInShape(q, z.shape) && !z.free?.pts.some((f) => dist(f, q) <= z.free!.r)

function lengthIn(wires: { a: Pt; b: Pt; layer: string; width: number }[], areas: CourtesyArea[]): number {
  if (!areas.length) return 0
  const boxes = areas.map((z) => {
    const r = Math.hypot(z.shape.width, z.shape.height) / 2
    return { z, x0: z.shape.center.x - r, x1: z.shape.center.x + r, y0: z.shape.center.y - r, y1: z.shape.center.y + r }
  })
  let total = 0
  for (const w of wires) {
    const [x0, x1] = [Math.min(w.a.x, w.b.x), Math.max(w.a.x, w.b.x)]
    const [y0, y1] = [Math.min(w.a.y, w.b.y), Math.max(w.a.y, w.b.y)]
    const hit = boxes.filter((b) => b.x1 >= x0 && b.x0 <= x1 && b.y1 >= y0 && b.y0 <= y1 && b.z.layers.includes(w.layer)).map((b) => b.z)
    if (!hit.length) continue
    const L = dist(w.a, w.b)
    const n = Math.max(1, Math.ceil(L / 0.05))
    for (let k = 0; k < n; k++) {
      const p = { x: w.a.x + ((w.b.x - w.a.x) * (k + 0.5)) / n, y: w.a.y + ((w.b.y - w.a.y) * (k + 0.5)) / n }
      if (hit.some((z) => inArea(p, z))) total += L / n
    }
  }
  return total
}

/** Turning of a polyline in 45° units, and its shortest straight between two corners. */
function turning(path: Pt[]): { units: number; shortStraight?: number } {
  let units = 0
  const corners: number[] = []
  for (let i = 1; i < path.length - 1; i++) {
    if (dist(path[i - 1]!, path[i]!) < 1e-6 || dist(path[i]!, path[i + 1]!) < 1e-6) continue
    const t = Math.abs(turnDeg(dir(path[i - 1]!, path[i]!), dir(path[i]!, path[i + 1]!)))
    if (t > 1) {
      units += Math.max(1, Math.round(t / 45))
      corners.push(i)
    }
  }
  let shortStraight: number | undefined
  for (let k = 1; k < corners.length; k++) {
    const len = polylineLength(path.slice(corners[k - 1]!, corners[k]! + 1))
    shortStraight = Math.min(shortStraight ?? Infinity, len)
  }
  return { units, ...(shortStraight !== undefined ? { shortStraight } : {}) }
}

/** The longest stretch (mm) any wire run spends off a layer before returning to it. */
function longestDip(t: SrjTrace): number {
  const w = wiresOf(t)
  let best = 0
  // Runs of wire points on one layer, in order.
  const runs: { layer: string; len: number }[] = []
  for (let i = 0; i < w.length; i++) {
    const seg = i > 0 && w[i - 1]!.layer === w[i]!.layer ? Math.hypot(w[i]!.x - w[i - 1]!.x, w[i]!.y - w[i - 1]!.y) : 0
    if (!runs.length || runs[runs.length - 1]!.layer !== w[i]!.layer) runs.push({ layer: w[i]!.layer, len: 0 })
    runs[runs.length - 1]!.len += seg
  }
  // A dip: the runs between two runs on the same layer, none of them on that layer.
  for (let i = 0; i < runs.length; i++)
    for (let j = i + 2; j < runs.length; j++) {
      if (runs[j]!.layer !== runs[i]!.layer) continue
      best = Math.max(best, runs.slice(i + 1, j).reduce((s, r) => s + r.len, 0))
      break
    }
  return best
}

const badness = (term: Term, v: number) => {
  const { good, gate } = QUALITY_BOUNDS[term]
  return Math.max(0, Math.min(1, (v - good) / (gate - good)))
}

/**
 * Where copper costs courtesy (see `courtesy` above): other pads' escape zones, and chip bodies on their pads'
 * layer (a bundle's own chip except within OWN_BODY_EDGE of its own pads, and not with `overChip: false`). The planner avoids the same
 * areas (src/autopath.ts).
 */
export function courtesyAreas(srj: SimpleRouteJsonInput, own: (o: SrjObstacle) => boolean, opts: QualityOptions = {}): { zones: CourtesyArea[]; bodies: CourtesyArea[] } {
  const parts = partsFor(srj)
  const zones = parts.flatMap((p) => p.zones.filter((z) => !own(z.pad)))
  const bodies = parts.flatMap((p) => {
    if (!p.body) return []
    if (!p.pads.some(own)) return [p.body]
    if (opts.overChip === false) return []
    // Its own chip: all of it but the room in front of its own pads, where an inward stub reaches its via row.
    const mine = p.pads.filter(own)
    const r = OWN_BODY_EDGE + Math.max(...mine.map((o) => Math.max(o.width, o.height) / 2))
    return [{ ...p.body, free: { pts: mine.map((o) => o.center), r } }]
  })
  return { zones, bodies }
}

export interface QualityInput {
  report: BundleReport
  traces: SrjTrace[]
  /** The guide the bundle was routed on (trunk for a tree). */
  guide: Pt[]
  /**
   * A tree's branches: then the bundle is graded as a tree. Detour is per line (its copper over the 45° distance
   * between its pads), bends count the trunk and branches, and escape is taken at the trunk's end only (the
   * other end is many taps, not one exit).
   */
  branches?: Pt[][]
  tree?: boolean
}

/** Measure one routed bundle's guide quality. */
export function measureQuality(srj: SimpleRouteJsonInput, b: QualityInput, opts: QualityOptions = {}): BundleQuality {
  const { report, traces, guide } = b
  const tree = !!b.tree || !!b.branches?.length
  const nets = new Set(report.lanes.map((l) => l.connection))
  const own = (o: SrjObstacle) => o.connectedTo.some((c) => nets.has(c))
  const guideLen = polylineLength(guide)
  const ends = guide.length >= 2 ? octile(guide[0]!, guide[guide.length - 1]!) : 0
  let detour = ends > 1e-6 ? guideLen / ends : 1
  let detourWorst: number | undefined

  const byLine = new Map<string, SrjTrace[]>()
  for (const t of traces) byLine.set(t.connection_name ?? t.pcb_trace_id, [...(byLine.get(t.connection_name ?? t.pcb_trace_id) ?? []), t])
  let straight = 0
  const lineDetours: number[] = []
  for (const [, ts] of byLine) {
    const pts = ts.flatMap(wiresOf)
    if (pts.length >= 2) {
      // Pad to pad: the two piece ends farthest apart (a line's traces may come in pieces, in any order). Only
      // ends count: a point out on a detour is farther from a pad than the other pad, and would hide the detour.
      const ends = ts.flatMap((t) => {
        const w = wiresOf(t)
        return w.length ? [w[0]!, w[w.length - 1]!] : []
      })
      let far = 0
      let pair: [Pt, Pt] = [pts[0]!, pts[0]!]
      for (const p of ends)
        for (const q of ends)
          if (dist(p, q) > far) [far, pair] = [dist(p, q), [p, q]]
      straight += far
      const o = octile(pair[0], pair[1])
      let len = 0
      for (const t of ts) {
        const w = wiresOf(t)
        for (let i = 1; i < w.length; i++) len += dist(w[i - 1]!, w[i]!)
      }
      if (o > 1e-6) lineDetours.push(len / o)
    }
  }
  const copper = straight > 1e-6 ? report.totalLength / straight : 1
  if (tree && lineDetours.length) {
    const sorted = [...lineDetours].sort((x, y) => x - y)
    detour = sorted[Math.floor((sorted.length - 1) / 2)]!
    detourWorst = sorted[sorted.length - 1]!
  }

  // Bends: a tree's trunk and branches together.
  const runs = tree ? [guide, ...(b.branches ?? [])] : [guide]
  let units = 0
  let shortStraight: number | undefined
  let runLen = 0
  for (const r of runs) {
    const t = turning(r)
    units += t.units
    runLen += polylineLength(r)
    if (t.shortStraight !== undefined) shortStraight = Math.min(shortStraight ?? Infinity, t.shortStraight)
  }
  const bends = (units / Math.max(runLen, 100)) * 100

  // Escape: the parts the bundle's own pads sit on, one per end of the guide.
  const parts = partsFor(srj)
  let escape = 0
  if (guide.length >= 2)
    for (const [from, path] of [
      ...(tree ? [] : ([[guide[0]!, guide]] as const)),
      [guide[guide.length - 1]!, [...guide].reverse()],
    ] as const) {
      const part = parts
        .filter((p) => p.pads.length >= 4 && p.pads.some(own))
        .sort((p, q) => dist(p.centre, from) - dist(q.centre, from))[0]
      if (!part || dist(part.centre, from) > part.radius * 2 + 3) continue
      const { x0, x1, y0, y1 } = part.box
      escape = Math.max(escape, sweepRound(path, part.centre, part.radius * 1.5 + 2, (p) => p.x > x0 && p.x < x1 && p.y > y0 && p.y < y1))
    }

  // Courtesy: copper in other pads' escape zones and over chip bodies on their pads' layer.
  const wires = traces.flatMap((t) => {
    const w = wiresOf(t)
    return w.slice(1).flatMap((q, i) => (w[i]!.layer === q.layer ? [{ a: w[i]!, b: q as Pt, layer: q.layer, width: q.width }] : []))
  })
  const { zones, bodies } = courtesyAreas(srj, own, opts)
  const courtesy = lengthIn(wires, zones) + lengthIn(wires, bodies)

  const vias = Math.max(0, ...report.lanes.map((l) => l.vias?.length ?? 0))
  const viaCount = report.lanes.reduce((s, l) => s + (l.vias?.length ?? 0), 0)
  const dip = Math.max(0, ...[...byLine.values()].flat().map(longestDip))
  const margin = report.fit?.slack

  const values: Record<Term, number> = { detour, bends, escape, courtesy, vias, dip }
  const flags: string[] = []
  let worse = false
  let sum = 0
  let wsum = 0
  for (const term of Object.keys(QUALITY_BOUNDS) as Term[]) {
    const v = values[term]
    const { good, gate, weight } = QUALITY_BOUNDS[term]
    if (v > gate + 1e-9) flags.push(`${term} ${round(v)} past ${gate}`)
    else if (v > good + 1e-9) worse = true
    sum += weight * badness(term, v)
    wsum += weight
  }
  if (shortStraight !== undefined && shortStraight < report.cornerLength - 1e-6) flags.push(`straight ${round(shortStraight)} mm under the corner length ${round(report.cornerLength)}`)
  const grade = flags.length ? "C" : worse ? "B" : "A"
  return {
    grade,
    score: Math.round(100 * (1 - sum / wsum)),
    detour: round(detour),
    ...(detourWorst !== undefined ? { detourWorst: round(detourWorst) } : {}),
    copper: round(copper),
    bends: round(bends),
    ...(shortStraight !== undefined ? { shortStraight: round(shortStraight) } : {}),
    escape: Math.round(escape),
    courtesy: round(courtesy),
    vias,
    viaCount,
    dip: round(dip),
    ...(margin !== undefined ? { margin: round(margin) } : {}),
    ...(flags.length ? { flags } : {}),
  }
}

const round = (v: number) => Math.round(v * 100) / 100

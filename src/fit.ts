import { type Pt, TAN_22_5, add, dir, dist, dot, mul, perpLeft, rotate, sub } from "./geometry"
import { GuidedLanesError } from "./errors"
import { locateTap, nodeOrders, treeParents, along } from "./order"
import { pointInPolygon } from "./rules"
import {
  type ResolvedBundle,
  bundleLabel,
  defaultCornerLength,
  laneOffset,
  minSegmentLength,
  netMatcher,
  obstacleShape,
  resolveBundle,
} from "./bundle"
import { chamferPath, cleanPath } from "./path"
import { obstacleIndex, traceIndex } from "./spatial"
import { parseLength } from "./units"
import { layerChanges, placeViaRow } from "./viarow"
import type { BundleConfig, SimpleRouteJsonInput } from "./types"

/**
 * Pre-route fit check: before any bundle is routed, each stretch of each drawn guide is measured for the
 * room the bundle needs (its lanes at their pitch, plus clearance) against the room it has (pads, holes,
 * earlier phases' copper and the board edge, on the bundle's layer), as Allegro's spatial feasibility
 * analysis and SimplifyPLANR's what-if runs do. A bundle that can't fit fails with BUNDLE_DOES_NOT_FIT,
 * saying how much room it needs, how much there is, and what would make it fit.
 *
 * The check is never stricter than stage 1: it measures each lane's centreline against what it must keep
 * clear of, along straights of the guide only (corners and pad stubs are left to stage 1), and a tap
 * lane counts only from where it has surely joined. Rules come from tscircuit, as for routing (rules.ts).
 */

/** One stretch of a guide where the bundle doesn't fit. */
export interface FitSpot {
  /** "path", or "branch i". */
  line: string
  /** The stretch of the guide (after corner cuts), in board mm. */
  from: Pt
  to: Pt
  /** The point on the guide where the lanes run into something. */
  near: Pt
  /** Lanes running along this stretch. */
  lanes: number
  /** Copper width those lanes span, edge to edge (mm). */
  needs: number
  /** Widest bundle that fits beside this stretch, edge to edge, with every clearance kept (mm): in the gaps the lanes reach into, else the nearest gap on each side. */
  has: number
  /** Where a shift would fit the lanes: how far to move this stretch, in mm, + to the left looking along the guide. */
  shift?: number
  /** Most lanes that fit at the bundle's pitch, and the pitch at which all of them would (when no narrower than the rules allow). */
  maxLanes: number
  maxPitch?: number
  /** What the lanes run into here (pads, holes, traces, the board edge). */
  blockers: string[]
  /** How far along the stretch (mm from `from`) the lanes first and last run into them. */
  along?: [number, number]
}

/** The fit check's result for one bundle. */
export interface FitResult {
  bundle: string
  /** Least room to spare on any stretch checked: how far the nearest lane is from breaking a clearance (mm). Negative when it doesn't fit. */
  slack?: number
  /** Where the least room is ("path (x, y)–(x, y)"). */
  at?: string
  /** Why the bundle wasn't checked (stage 1 checks it while routing). */
  skipped?: string
  misfits: FitSpot[]
}

/** What lane centres must keep clear of on one stretch, across it (+ left), with the margin already added. */
export interface Blocker {
  lo: number
  hi: number
  /** Along the stretch: the part of it the blocker sits beside. */
  s0: number
  s1: number
  label: string
}

const EPSF = 1e-6
const fmt = (p: Pt) => `(${p.x.toFixed(3)}, ${p.y.toFixed(3)})`
const mm = (v: number) => `${+v.toFixed(3)} mm`

/** Clip a polygon to the strip 0 ≤ (q − A)·u ≤ L. */
function clipToStrip(poly: Pt[], A: Pt, u: Pt, L: number): Pt[] {
  const half = (pts: Pt[], f: (q: Pt) => number) => {
    const out: Pt[] = []
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i]!
      const b = pts[(i + 1) % pts.length]!
      const fa = f(a)
      const fb = f(b)
      if (fa >= 0) out.push(a)
      if ((fa >= 0) !== (fb >= 0)) out.push(add(a, mul(sub(b, a), fa / (fa - fb))))
    }
    return out
  }
  const s = (q: Pt) => dot(sub(q, A), u)
  return half(half(poly, s), (q) => L - s(q))
}

/** Extent of a shape's part inside the strip: across it (+ left) and along it; undefined when none of it is inside. */
type Extent = { lo: number; hi: number; s0: number; s1: number }
function lateralExtent(poly: Pt[], A: Pt, u: Pt, L: number): Extent | undefined {
  const c = clipToStrip(poly, A, u, L)
  if (!c.length) return undefined
  const n = perpLeft(u)
  const ls = c.map((q) => dot(sub(q, A), n))
  const ss = c.map((q) => dot(sub(q, A), u))
  return { lo: Math.min(...ls), hi: Math.max(...ls), s0: Math.min(...ss), s1: Math.max(...ss) }
}

/** A segment as a degenerate polygon (clipping keeps both ends of the part inside). */
const segPoly = (a: Pt, b: Pt): Pt[] => [a, b]

/** A circle's lateral extent within the strip. */
function circleExtent(c: Pt, r: number, A: Pt, u: Pt, L: number): Extent | undefined {
  const s = dot(sub(c, A), u)
  const l = dot(sub(c, A), perpLeft(u))
  const out = s < 0 ? -s : s > L ? s - L : 0
  if (out >= r) return undefined
  const h = Math.sqrt(r * r - out * out)
  return { lo: l - h, hi: l + h, s0: Math.max(0, s - r), s1: Math.min(L, s + r) }
}

const rectCorners = (o: { center: Pt; width: number; height: number; rotation?: number }): Pt[] =>
  [
    { x: -o.width / 2, y: -o.height / 2 },
    { x: o.width / 2, y: -o.height / 2 },
    { x: o.width / 2, y: o.height / 2 },
    { x: -o.width / 2, y: o.height / 2 },
  ].map((q) => add(o.center, rotate(q, o.rotation ?? 0)))

/** A pad as the designer knows it: "J1.pin3", else its port or obstacle id. */
function obstacleLabel(o: SimpleRouteJsonInput["obstacles"][number]): string {
  const m = o.circuitJsonMetadata
  if (o.isNonPlatedHole) return `the hole at ${fmt(o.center)}`
  if (m?.source_port_name) return `pad ${m.source_component_name ? `${m.source_component_name}.` : ""}${m.source_port_name}`
  if (m?.pcb_port_id) return `pad ${m.pcb_port_id}`
  return `obstacle ${o.obstacleId ?? fmt(o.center)}`
}

interface Ctx {
  srj: SimpleRouteJsonInput
  rb: ResolvedBundle
  /** Whether a net name belongs to one of the bundle's own lanes (their pads and copper aren't in the way). */
  own: (net: string) => boolean
}

/** Everything lane centres on the stretch A→B must keep clear of. */
function blockersOn(ctx: Ctx, A: Pt, B: Pt, layers: string[] = [ctx.rb.layer]): Blocker[] {
  const { srj, rb, own } = ctx
  const u = dir(A, B)
  const L = dist(A, B)
  const w = rb.width
  const out: Blocker[] = []
  const push = (ext: Extent | undefined, margin: number, label: string) => {
    if (ext) out.push({ ...ext, lo: ext.lo - margin, hi: ext.hi + margin, label })
  }
  // Only what lies across the stretch can bound it; the indexes give those, in the routing data's order.
  const obstacles = obstacleIndex(srj)
  for (const i of [...new Set(layers.flatMap((l) => obstacles.queryStrip(l, A, B)))].sort((x, y) => x - y)) {
    const o = srj.obstacles[i]!
    if (o.connectedTo.some(own)) continue
    const shape = obstacleShape(o)
    const margin = (o.isNonPlatedHole ? rb.rules.traceToHole : rb.clearance) + w / 2
    const ext = shape.circle
      ? circleExtent(shape.center, Math.min(shape.width, shape.height) / 2, A, u, L)
      : lateralExtent(rectCorners(shape), A, u, L)
    push(ext, margin, obstacleLabel(o))
  }
  // Earlier phases' copper on these layers: each trace's wires, then its vias.
  const traces = traceIndex(srj, rb.rules.existingViaDiameter)
  const segs = [...new Set(layers.flatMap((l) => traces.queryStrip(l, A, B)))]
    .map((i) => traces.items[i]!)
    .sort((x, y) => x.trace - y.trace || (x.kind === y.kind ? 0 : x.kind === "wire" ? -1 : 1) || x.at - y.at)
  for (let k = 0; k < segs.length; k++) {
    const t = segs[k]!
    // A via whose two layers are both this one is indexed twice; it counts once.
    if (k > 0 && t.kind === "via" && segs[k - 1]!.kind === "via" && segs[k - 1]!.trace === t.trace && segs[k - 1]!.at === t.at) continue
    if (own(t.connection)) continue
    if (t.kind === "wire") {
      const spacing = rb.spacingToOther ? rb.spacingToOther(t.width) : 0
      push(lateralExtent(segPoly(t.a, t.b), A, u, L), Math.max(rb.clearance + (w + t.width) / 2, spacing), `a trace of ${t.connection}`)
    } else push(circleExtent(t.a, t.width / 2, A, u, L), rb.clearance + w / 2, `a via of ${t.connection}`)
  }
  // The board edge: the nearest edge on each side bounds the room, so it reaches outward without end.
  const outline = rb.rules.outline
  const edgeMargin = rb.rules.boardEdge + w / 2
  const mid = mul(add(A, B), 0.5)
  if (!pointInPolygon(mid, outline)) out.push({ lo: -Infinity, hi: Infinity, s0: 0, s1: L, label: "the board edge (the guide runs outside the board)" })
  else {
    let left: Blocker | undefined
    let right: Blocker | undefined
    for (let i = 0; i < outline.length; i++) {
      const ext = lateralExtent(segPoly(outline[i]!, outline[(i + 1) % outline.length]!), A, u, L)
      if (!ext) continue
      const b = { ...ext, lo: ext.lo - edgeMargin, hi: ext.hi + edgeMargin, label: "the board edge" }
      if (ext.lo > 0) {
        if (!left || b.lo < left.lo) left = b
      } else if (ext.hi < 0) {
        if (!right || b.hi > right.hi) right = b
      } else out.push(b)
    }
    if (left) out.push({ ...left, hi: Infinity })
    if (right) out.push({ ...right, lo: -Infinity })
  }
  return out
}

/** How far each lane centre in `D`, moved by `shift`, keeps from the nearest blocker; negative inside one. */
function slackOf(D: number[], blockers: Blocker[], shift = 0): number {
  let s = Infinity
  for (const d0 of D) {
    const d = d0 + shift
    for (const b of blockers) s = Math.min(s, d <= b.lo ? b.lo - d : d >= b.hi ? d - b.hi : -Math.min(d - b.lo, b.hi - d))
  }
  return s
}

/** The free gaps between blockers, across the stretch. */
function freeGaps(blockers: Blocker[]): [number, number][] {
  const iv = blockers.map((b) => [b.lo, b.hi] as [number, number]).sort((a, b) => a[0] - b[0])
  const gaps: [number, number][] = []
  let at = -Infinity
  for (const [lo, hi] of iv) {
    if (lo > at) gaps.push([at, lo])
    at = Math.max(at, hi)
  }
  if (at < Infinity) gaps.push([at, Infinity])
  return gaps
}

/** Check one stretch: lane centres D (+ left of A→B). Returns the slack, and a misfit when it's negative. */
function checkStretch(ctx: Ctx, line: string, A: Pt, B: Pt, D: number[], layers?: string[]): { slack: number; misfit?: FitSpot } {
  if (!D.length || dist(A, B) < EPSF) return { slack: Infinity }
  const blockers = blockersOn(ctx, A, B, layers)
  const slack = slackOf(D, blockers)
  if (slack >= -EPSF) return { slack }
  const { rb } = ctx
  const w = rb.width
  const lo = Math.min(...D)
  const hi = Math.max(...D)
  const span = hi - lo
  // The room beside the stretch: the free gaps the lanes already reach into, else the nearest on each side.
  // (A gap across the board, past a blocker, is a different route, not more room here.)
  const gaps = freeGaps(blockers).filter(([a, z]) => Number.isFinite(a) && Number.isFinite(z))
  let rooms = gaps.filter(([a, z]) => a < hi - EPSF && z > lo + EPSF)
  if (!rooms.length) {
    const below = gaps.filter(([, z]) => z <= lo + EPSF).sort((x, y) => y[1] - x[1])[0]
    const above = gaps.filter(([a]) => a >= hi - EPSF).sort((x, y) => x[0] - y[0])[0]
    rooms = [below, above].filter((g): g is [number, number] => g !== undefined)
  }
  // The smallest shift that slides every lane into one of those gaps.
  let shift: number | undefined
  for (const [a, z] of rooms) {
    if (z - a < span - EPSF) continue
    const s = Math.min(Math.max(0, a - lo), z - hi)
    if (shift === undefined || Math.abs(s) < Math.abs(shift)) shift = s
  }
  const widest = Math.max(0, ...rooms.map(([a, z]) => z - a))
  const has = rooms.length ? widest + w : 0
  const n = D.length
  const maxLanes = rooms.length ? Math.floor(widest / rb.pitch + EPSF) + 1 : 0
  const minPitch = rb.width + Math.min(rb.clearance, rb.gap ?? Infinity)
  const maxPitch = n > 1 && widest / (n - 1) >= minPitch - EPSF ? widest / (n - 1) : undefined
  const hitting = blockers.filter((b) => D.some((d) => d > b.lo + EPSF && d < b.hi - EPSF))
  const hit = [...new Set(hitting.map((b) => b.label))]
  // Where on the stretch the lanes run into them.
  const sMid = (Math.min(...hitting.map((b) => b.s0)) + Math.max(...hitting.map((b) => b.s1))) / 2
  const near = add(A, mul(dir(A, B), sMid))
  return {
    slack,
    misfit: {
      line,
      from: A,
      to: B,
      near,
      lanes: n,
      needs: span + w,
      has,
      ...(shift !== undefined ? { shift } : {}),
      maxLanes: Math.min(maxLanes, n),
      ...(maxPitch !== undefined ? { maxPitch } : {}),
      blockers: hit,
      along: [Math.min(...hitting.map((b) => b.s0)), Math.max(...hitting.map((b) => b.s1))],
    },
  }
}

/** The text of a BUNDLE_DOES_NOT_FIT error for one stretch. */
export function describeMisfit(spot: FitSpot, rb: { pitch: number; width: number; kind: "bus" | "pair" }, layerCount: number): string {
  const what = spot.lanes === 1 ? "1 lane needs" : `${spot.lanes} lanes need`
  const how = `${what} ${mm(spot.needs)} of copper (${mm(rb.width)} traces at ${mm(rb.pitch)} pitch)`
  const names = spot.blockers.length > 3 ? [...spot.blockers.slice(0, 3), `${spot.blockers.length - 3} more`] : spot.blockers
  const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0]
  const into = list ? ` but near ${fmt(spot.near)} run into ${list}` : ""
  if (spot.shift !== undefined) {
    const side = spot.shift > 0 ? "left" : "right"
    return `${how}${into}; they fit ${mm(Math.abs(spot.shift))} to the ${side} (looking along the guide): move this stretch of the guide ${mm(Math.abs(spot.shift))} ${side}`
  }
  const room = spot.has > 0 ? `the room there fits ${mm(spot.has)} with every clearance kept` : "there is no room there"
  const ways: string[] = []
  if (rb.kind === "bus" && spot.maxLanes >= 1 && spot.maxLanes < spot.lanes) ways.push(`${spot.maxLanes} lane${spot.maxLanes === 1 ? "" : "s"} fit at this pitch`)
  if (rb.kind === "bus" && spot.maxPitch !== undefined) ways.push(`all ${spot.lanes} fit at a pitch of ${mm(Math.floor(spot.maxPitch * 1000) / 1000)}`)
  if (rb.kind === "bus" && layerCount >= 2 && spot.lanes > 1) ways.push("or split the bundle across two layers")
  return `${how}${into}; ${room}${ways.length ? `. ${ways.join(", ")}` : ""}`
}

/**
 * What lane centres on the stretch A→B of a bundle's guide must keep clear of, on `layers` (default the bundle's):
 * each blocker's extent across the stretch (+ left, widened by its clearance and half a trace) and along it. Pads
 * and copper of `ownNets` (default the bundle's own connections) don't count.
 */
export function stretchBlockers(srj: SimpleRouteJsonInput, cfg: BundleConfig, index: number, A: Pt, B: Pt, layers?: string[], ownNets?: string[]): Blocker[] {
  const rb = resolveBundle(srj, cfg, index)
  const sameNet = netMatcher(srj)
  const names = ownNets ?? rb.connections.map((c) => c.name)
  return blockersOn({ srj, rb, own: (net) => names.some((n) => sameNet(net, n)) }, A, B, layers)
}

/**
 * Check that a bundle fits its drawn guide. Returns the slack and every stretch where it doesn't fit;
 * bundles whose guide isn't drawn yet (`tree`, no `path`) are skipped, and stage 1 checks them while routing.
 */
export function checkFit(srj: SimpleRouteJsonInput, cfg: BundleConfig, index = 0): FitResult {
  const label = bundleLabel(cfg, index)
  const skip = (why: string): FitResult => ({ bundle: label, skipped: why, misfits: [] })
  if (cfg.replay !== undefined) return skip("saved: the saved routes are replayed and rechecked")
  if (cfg.tree) return skip("the planner draws the tree; stage 1 checks it")
  if (!cfg.path) return skip("no guide drawn (the default straight path is checked by stage 1)")
  const entry = cfg.entry ?? "direct"
  const rb = resolveBundle(srj, cfg, index)
  const N = rb.connections.length
  const p = rb.pitch
  const w = rb.width
  const sameNet = netMatcher(srj)
  const names = rb.connections.map((c) => c.name)
  const ctx: Ctx = { srj, rb, own: (net) => names.some((n) => sameNet(net, n)) }

  // The centerline as stage 1 lays it: cleaned, with its corners cut.
  let path: Pt[]
  let centerline: Pt[]
  try {
    path = cleanPath(cfg.path, rb, cfg.geometry)
    const dMax = ((rb.layers ? Math.ceil(N / 2) - 1 : N - 1) * p) / 2
    const c0 = cfg.cornerLength !== undefined ? parseLength(cfg.cornerLength, "cornerLength") : defaultCornerLength(dMax, w)
    centerline = chamferPath(path, c0, rb)
  } catch {
    return skip("the guide itself is refused; stage 1 says why")
  }

  if (rb.layers) return checkSplit(ctx, rb, centerline, names)

  // Layer changes (Phase 3): each stretch is checked on its own layer; a via row's fan-out and fan-in are left
  // to stage 1 (as corners are), and each line of vias is checked on every layer, at the row's spread pitch.
  const { changes } = layerChanges(path, rb.layer)
  if (changes.length && entry === "taps") return skip("layer changes on a tap bundle are checked by stage 1")
  if (cfg.branches?.some((br) => br.some((q) => q.layer !== undefined))) return skip("a branch that names layers is checked by stage 1")
  const sOf = (q: Pt) => {
    let acc = 0
    for (let k = 0; k < centerline.length - 1; k++) {
      const A = centerline[k]!
      const B = centerline[k + 1]!
      if (dist(A, q) + dist(q, B) - dist(A, B) < 1e-6) return { s: acc + dist(A, q), u: dir(A, B) }
      acc += dist(A, B)
    }
    return undefined
  }
  const spans: { s0: number; s1: number; from: string; to: string; lines: { at: Pt; u: Pt; D: number[] }[] }[] = []
  for (const ch of changes) {
    const where = sOf(ch.at)
    if (!where) return skip("a layer change falls inside a corner cut; stage 1 says why")
    const row = placeViaRow({
      at: ch.at,
      dir: where.u,
      lanes: names.map((name, i) => ({ name, offset: laneOffset(i, N, p) })),
      pitch: p,
      via: { pad: rb.viaDiameter, hole: rb.viaHoleDiameter },
      clearance: { viaToVia: rb.rules.viaToVia, holeToHole: rb.rules.viaHoleToViaHole, viaToTrace: rb.rules.viaToTrace },
      from: ch.from,
      to: ch.to,
      width: w,
      traceGap: rb.clearance,
    })
    // One line square to the path through each row of vias; its lanes there are the row's.
    const lines = new Map<number, { at: Pt; u: Pt; D: number[] }>()
    for (const v of row.vias) {
      const t = Math.round(dot(sub(v.at, ch.at), where.u) * 1e6)
      const l = lines.get(t) ?? { at: add(ch.at, mul(where.u, t / 1e6)), u: where.u, D: [] }
      l.D.push(dot(sub(v.at, ch.at), perpLeft(where.u)))
      lines.set(t, l)
    }
    spans.push({ s0: where.s - row.length / 2, s1: where.s + row.length / 2, from: ch.from, to: ch.to, lines: [...lines.values()] })
  }
  const layerAt = (sMid: number) => spans.filter((sp) => sp.s1 <= sMid).reduce((_, sp) => sp.to, rb.layer)

  /** Per node line: who joins it, where (distance along it), and its lane order (index 0 rightmost). */
  let lines: Pt[][] = [centerline]
  let orders: string[][] = [[]]
  let joins: { s: number; keys: string[] }[][] = [[]]
  if (entry !== "taps") {
    // Every lane runs the whole guide; the order across it doesn't change the room it needs.
    orders = [names]
    joins = [[{ s: -Infinity, keys: names }]]
  } else {
    let branches: Pt[][]
    try {
      branches = (cfg.branches ?? []).map((b) => cleanPath(b, rb, cfg.geometry))
    } catch {
      return skip("a branch is refused; stage 1 says why")
    }
    lines = [centerline, ...branches]
    const tree = treeParents(lines)
    if ("error" in tree) return skip("the branches don't form a tree; stage 1 says why")
    const Pn = centerline[centerline.length - 1]!
    const clusterRadius = Math.max(3 * p, 2.5)
    // Each line's start pad, as stage 1 picks it: the end pad is the one nearest the path end (with its cluster).
    const starts = new Map<string, Pt>()
    for (const c of rb.connections) {
      const pads = c.pointsToConnect.map((q) => ({ x: q.x, y: q.y }))
      if (pads.length < 2) return skip(`connection ${c.name} has fewer than two pads; stage 1 says why`)
      const term = pads.reduce((m, x) => (dist(x, Pn) < dist(m, Pn) ? x : m))
      const st = pads.filter((x) => dist(x, term) > clusterRadius)
      if (st.length !== 1) return skip(`connection ${c.name} has no single start pad; stage 1 says why`)
      starts.set(c.name, st[0]!)
    }
    const nearestLine = (q: Pt) => [...starts].reduce((m, x) => (dist(x[1], q) < dist(m[1], q) ? x : m))[0]
    // Where each line joins: its last via, else its last approach waypoint, else its pad (as stage 1 taps it).
    const joinAt = new Map(starts)
    if (Array.isArray(cfg.vias))
      for (const v of cfg.vias) {
        const chain = Array.isArray(v) ? v : [v]
        if (chain.length) joinAt.set(nearestLine(chain[0]!), chain[chain.length - 1]!)
      }
    if (cfg.approach && !Array.isArray(cfg.approach)) {
      for (const [name, pts] of Object.entries(cfg.approach)) if (pts.length && joinAt.has(name)) joinAt.set(name, pts[pts.length - 1]!)
    } else for (const pts of cfg.approach ?? []) if (pts.length) joinAt.set(nearestLine(pts[0]!), pts[pts.length - 1]!)
    const taps: { key: string; node: number; s: number; lat: number }[] = []
    for (const c of rb.connections) {
      const place = locateTap(lines, joinAt.get(c.name)!, cfg.tapPoints?.[c.name])
      if (!place) return skip(`connection ${c.name} has no straight beside where it joins; stage 1 says why`)
      taps.push({ key: c.name, ...place })
    }
    orders = nodeOrders(lines, tree.parents, taps)
    joins = lines.map(() => [])
    // A tap lane surely runs from past its jog: its pad's distance from the line plus the line's half-width.
    for (const t of taps) {
      const half = ((orders[t.node]!.length - 1) * p) / 2
      joins[t.node]!.push({ s: t.s + Math.abs(t.lat) + half, keys: [t.key] })
    }
    // A branch's lanes run in its parent from past where the branch meets it.
    for (let ni = 1; ni < lines.length; ni++) {
      const parent = tree.parents[ni]!
      const bp = lines[ni]!
      const { s } = along(lines[parent]!, bp[bp.length - 1]!)
      const half = ((orders[parent]!.length - 1) * p) / 2 + ((orders[ni]!.length - 1) * p) / 2
      joins[parent]!.push({ s: s + half + w, keys: orders[ni]! })
    }
  }

  const result: FitResult = { bundle: rb.label, misfits: [] }
  const note = (lineName: string, a: Pt, b: Pt, r: { slack: number; misfit?: FitSpot }) => {
    if (result.slack === undefined || r.slack < result.slack) {
      result.slack = r.slack
      result.at = `${lineName} ${fmt(a)}–${fmt(b)}`
    }
    if (r.misfit) result.misfits.push(r.misfit)
  }
  // Each line of a via row's vias: the via pads reach past a trace's width, so this is never stricter than stage 1.
  for (const sp of spans)
    for (const l of sp.lines) {
      const a = add(l.at, mul(l.u, -5e-4))
      const b = add(l.at, mul(l.u, 5e-4))
      note("path", a, b, checkStretch(ctx, "path", a, b, l.D, [sp.from, sp.to]))
    }
  lines.forEach((line, ni) => {
    const order = orders[ni]!
    const lineName = ni === 0 ? "path" : `branch ${ni - 1}`
    const js = joins[ni]!
    let acc = 0
    for (let k = 0; k < line.length - 1; k++) {
      const A = line[k]!
      const B = line[k + 1]!
      const L = dist(A, B)
      const u = dir(A, B)
      // Split the straight where lanes join, so each piece holds the lanes surely on it.
      const rowCuts = ni === 0 ? spans.flatMap((sp) => [sp.s0 - acc, sp.s1 - acc]) : []
      const cuts = [0, ...[...js.map((j) => j.s - acc), ...rowCuts].filter((s) => s > EPSF && s < L - EPSF), L].sort((a, b) => a - b)
      for (let c = 0; c < cuts.length - 1; c++) {
        const s0 = cuts[c]!
        const s1 = cuts[c + 1]!
        if (s1 - s0 < EPSF) continue
        const sMid = acc + (s0 + s1) / 2
        if (ni === 0 && spans.some((sp) => sMid > sp.s0 && sMid < sp.s1)) continue
        const present = new Set(js.filter((j) => j.s <= acc + s0 + EPSF).flatMap((j) => j.keys))
        const D = order.filter((n) => present.has(n)).map((n) => laneOffset(order.indexOf(n), order.length, p))
        const a = add(A, mul(u, s0))
        const b = add(A, mul(u, s1))
        note(lineName, a, b, checkStretch(ctx, lineName, a, b, D, ni === 0 ? [layerAt(sMid)] : undefined))
      }
      acc += L
    }
  })
  if (result.slack === Infinity) delete result.slack
  return result
}

/**
 * A split bundle (`layers`): each half on its own layer, at the bundle's pitch around the guide, where it is
 * surely split. Stage 1 splits past the stubs (at most `maxUncoupled`), a via row and a 45° shift, so the
 * check leaves out an upper bound on that much at each end, and the full-width stretches there are stage 1's.
 */
function checkSplit(ctx: Ctx, rb: ResolvedBundle, centerline: Pt[], names: string[]): FitResult {
  const N = names.length
  const p = rb.pitch
  const w = rb.width
  const halves = [Math.ceil(N / 2), N - Math.ceil(N / 2)]
  const lmin = minSegmentLength(w)
  const cMax = (halves[0]! * p) / 2
  const dM = ((halves[0]! - 1) * p) / 2
  const row = placeViaRow({
    at: { x: 0, y: 0 },
    dir: { x: 1, y: 0 },
    lanes: Array.from({ length: halves[0]! }, (_, i) => ({ name: String(i), offset: laneOffset(i, halves[0]!, p) })),
    pitch: p,
    via: { pad: rb.viaDiameter, hole: rb.viaHoleDiameter },
    clearance: { viaToVia: rb.rules.viaToVia, holeToHole: rb.rules.viaHoleToViaHole, viaToTrace: rb.rules.viaToTrace },
    from: rb.layers![0],
    to: rb.layers![1],
    width: w,
    minSegment: lmin,
  })
  const T = rb.maxUncoupled + row.length + rb.viaDiameter + rb.rules.viaToTrace + w + 2 * lmin + cMax + 2 * TAN_22_5 * dM + 2 * lmin
  const total = centerline.slice(1).reduce((a, q, i) => a + dist(centerline[i]!, q), 0)
  const result: FitResult = { bundle: rb.label, misfits: [] }
  let acc = 0
  for (let k = 0; k < centerline.length - 1; k++) {
    const A = centerline[k]!
    const B = centerline[k + 1]!
    const L = dist(A, B)
    const u = dir(A, B)
    const s0 = Math.max(0, T - acc)
    const s1 = Math.min(L, total - T - acc)
    acc += L
    if (s1 - s0 < EPSF) continue
    const a = add(A, mul(u, s0))
    const b = add(A, mul(u, s1))
    rb.layers!.forEach((layer, h) => {
      const D = Array.from({ length: halves[h]! }, (_, i) => laneOffset(i, halves[h]!, p))
      const { slack, misfit } = checkStretch(ctx, `path (${layer})`, a, b, D, [layer])
      if (result.slack === undefined || slack < result.slack) {
        result.slack = slack
        result.at = `path (${layer}) ${fmt(a)}–${fmt(b)}`
      }
      if (misfit) result.misfits.push(misfit)
    })
  }
  if (result.slack === undefined) result.skipped = "split bundle: no straight is long enough to be surely split there; stage 1 checks it"
  if (result.slack === Infinity) delete result.slack
  return result
}

/** The error for a bundle's first misfit, carrying all of them. */
export function fitError(srj: SimpleRouteJsonInput, cfg: BundleConfig, index: number, fit: FitResult): GuidedLanesError {
  const rb = resolveBundle(srj, cfg, index)
  const errs = fit.misfits.map((spot) =>
    Object.assign(
      new GuidedLanesError("BUNDLE_DOES_NOT_FIT", fit.bundle, describeMisfit(spot, rb, srj.layerCount), `${spot.line} ${fmt(spot.from)}–${fmt(spot.to)}`),
      { fit: spot },
    ),
  )
  return Object.assign(errs[0]!, { also: errs })
}

/**
 * A tuning zone's widest stretch (src/meander.ts), checked as a guide stretch is: lane centres and meander
 * crests at offsets `D` (+ left of A→B) against pads, holes, earlier phases' copper and the board edge on
 * `layers`. Stage 1 calls it while placing the zone, so it is never stricter than stage 1.
 */
export function checkZoneFit(srj: SimpleRouteJsonInput, rb: ResolvedBundle, names: string[], A: Pt, B: Pt, D: number[], layers: string[]): { slack: number; misfit?: FitSpot } {
  const sameNet = netMatcher(srj)
  const ctx: Ctx = { srj, rb, own: (net) => names.some((n) => sameNet(net, n)) }
  return checkStretch(ctx, "tuning zone", A, B, D, layers)
}

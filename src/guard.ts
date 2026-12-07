import { type Pt, dir, dist, dot, perpLeft, pointInShape, pointSegDist, polylineLength, segShapeDist, sub } from "./geometry"
import { GuidedLanesError } from "./errors"
import { edgeClearance, type BoardRules } from "./rules"
import { obstacleShapeOf, traceIndex } from "./spatial"
import { parseLength } from "./units"
import { copperLayers } from "./viarow"
import type { BundleConfig, BundleReport, CrosstalkConfig, CrosstalkReport, GuardLanesConfig, GuardReport, SimpleRouteJsonInput, SrjConnection, SrjPoint, SrjTrace } from "./types"

/**
 * Guard lanes (Phase 4 P): extra lanes of a named net (GND) inside a bus, at the bus pitch, at its edges
 * and/or after every N lanes. A guard is routed as a lane of the bundle, from a pad of its net at the start
 * to one at the far end, so it shares the bus's exact pitch, corners, fit check and relaxation.
 *
 * Why pad to pad: tscircuit's DRC refuses a trace whose ends touch nothing (`disconnected endpoint`), and a
 * via only counts when it joins another trace or a pad; a pour doesn't. Probed in probes/p12-guard-net.tsx.
 *
 * Inside the router a guard is a connection named `<net>~guard<k>`; its output traces carry the net id
 * (`source_net_0`) as their connection name, which tscircuit maps to the net. netMatcher treats the
 * guard's name as its net, so the net's own pads aren't obstacles to it.
 */
export const GUARD_SEP = "~guard"

/** The net a guard connection belongs to, or undefined for an ordinary connection. */
export const guardNetOf = (name: string): string | undefined => {
  const i = name.indexOf(GUARD_SEP)
  return i < 0 ? undefined : name.slice(0, i)
}
export const isGuard = (name: string) => name.includes(GUARD_SEP)

const fail = (code: "GUARD_NOT_CONNECTED" | "CONFIG_INVALID", label: string, detail: string, at?: string): never => {
  throw new GuidedLanesError(code, label, detail, at)
}

export interface GuardOptions {
  net: string
  every?: number
  edges: boolean
  stitch?: number
}

/** The guard config, checked: what it asks for and on which kinds of bundle it can run (so far). */
export function guardOptions(cfg: BundleConfig, label: string): GuardOptions | undefined {
  const g = cfg.guardLanes as GuardLanesConfig | boolean | undefined
  if (g === undefined || g === false) return undefined
  if (g === true || typeof g !== "object" || typeof g.net !== "string" || !g.net)
    return fail("CONFIG_INVALID", label, 'guardLanes takes the guard net, e.g. { net: "GND", stitch: "5mm" }')
  const edges = g.edges ?? true
  if (g.every !== undefined && !(Number.isInteger(g.every) && g.every >= 1)) fail("CONFIG_INVALID", label, `guardLanes.every must be a whole number of lanes, 1 or more (got ${g.every})`)
  if (!edges && g.every === undefined) fail("CONFIG_INVALID", label, "guardLanes with edges: false and no every places no guard")
  const stitch = g.stitch !== undefined ? parseLength(g.stitch, "guardLanes.stitch") : undefined
  if (stitch !== undefined && stitch <= 0) fail("CONFIG_INVALID", label, "guardLanes.stitch must be above zero; leave it out for no stitching vias")
  const why = cfg.pair !== undefined ? "pairs (buses only so far)" : cfg.tree ? "tree: auto" : cfg.branches?.length ? "branches" : cfg.layers ? "split bundles (layers)" : (cfg.entry ?? "direct") !== "direct" ? `entry: "${cfg.entry}" (direct only so far)` : cfg.path?.some((q) => q.layer !== undefined && q.layer !== cfg.path![0]!.layer) ? "a guide that changes layer" : undefined
  if (why) fail("CONFIG_INVALID", label, `guardLanes doesn't run on ${why} yet`)
  return { net: g.net, every: g.every, edges, stitch }
}

/**
 * The routing data's id for a net: as given when an obstacle names it, else the circuit's (set on the config by
 * applyDeclarations). Undefined when neither knows it: the routing data carries no net names, so the guards then
 * take the net of the pads in their slots (guardConnections), which must all be on one net.
 */
export function guardNetId(srj: SimpleRouteJsonInput, cfg: BundleConfig, net: string, label: string): string | undefined {
  const known = (id: string) => srj.obstacles.some((o) => o.connectedTo.includes(id))
  if (known(net)) return net
  if (cfg.guardNetId === "") return fail("GUARD_NOT_CONNECTED", label, `the circuit has no net named ${net}`)
  if (cfg.guardNetId) return known(cfg.guardNetId) ? cfg.guardNetId : fail("GUARD_NOT_CONNECTED", label, `net ${net} (${cfg.guardNetId}) has no pad in this phase's routing data`)
  return undefined
}

const netIdsOf = (connectedTo: string[]) => connectedTo.filter((n) => n.startsWith("source_net_"))

/**
 * The guard connections of a bus: one per guard slot, each from a pad of the guard net at the start to one at
 * the far end. Slots: beside the outermost lanes (edges) and after every `every` lanes, counted in lane order.
 * At each end the lanes are ordered across the bundle; a guard's pad must lie between the lanes either side
 * of its slot (or beyond the outermost one), within reach of them; the nearest such pad is used.
 */
export function guardConnections(
  srj: SimpleRouteJsonInput,
  cfg: BundleConfig,
  opts: GuardOptions,
  netIdIn: string | undefined,
  connections: SrjConnection[],
  layer: string,
  pitch: number,
  label: string,
  sameNet: (a: string, b: string) => boolean,
): { netId: string; connections: SrjConnection[] } {
  const N = connections.length
  // The bundle's ends, as routeBundle takes them: the path's ends, else the two pad groups of the first lane.
  let P0: Pt
  let Pn: Pt
  let u0: Pt
  let uN: Pt
  if (cfg.path && cfg.path.length >= 2) {
    const p = cfg.path
    P0 = p[0]!
    Pn = p[p.length - 1]!
    u0 = dir(p[0]!, p[1]!)
    uN = dir(p[p.length - 2]!, p[p.length - 1]!)
  } else {
    const first = connections[0]!.pointsToConnect
    let A: Pt = first[0]!
    let B: Pt = first[1] ?? first[0]!
    for (const x of first) for (const y of first) if (dist(x, y) > dist(A, B)) [A, B] = [x, y]
    const starts: Pt[] = []
    const ends: Pt[] = []
    for (const c of connections) for (const q of c.pointsToConnect) (dist(q, A) <= dist(q, B) ? starts : ends).push(q)
    const mean = (ps: Pt[]) => ({ x: ps.reduce((s, q) => s + q.x, 0) / ps.length, y: ps.reduce((s, q) => s + q.y, 0) / ps.length })
    P0 = mean(starts)
    Pn = mean(ends)
    u0 = uN = dir(P0, Pn)
  }
  const lanePorts = new Set(connections.flatMap((c) => c.pointsToConnect.map((q) => q.pcb_port_id ?? q.pointId)))
  const netPads = srj.obstacles.filter(
    (o) =>
      !o.isCopperPour &&
      o.circuitJsonMetadata?.pcb_port_id !== undefined &&
      !lanePorts.has(o.circuitJsonMetadata.pcb_port_id) &&
      o.layers.includes(layer) &&
      (netIdIn !== undefined ? o.connectedTo.some((n) => sameNet(n, netIdIn)) : netIdsOf(o.connectedTo).length > 0),
  )
  // Guard slots, by the lane they follow in order across the bundle (-1: before the first; N - 1: after the last).
  const after: number[] = []
  if (opts.edges) after.push(-1)
  if (opts.every) for (let k = opts.every; k < N; k += opts.every) after.push(k - 1)
  if (opts.edges) after.push(N - 1)
  const reach = Math.max(3 * pitch, 2.5)
  const padsAt = (E: Pt, other: Pt, u: Pt, which: "start" | "end") => {
    const n = perpLeft(u)
    const lat = (q: Pt) => dot(sub(q, E), n)
    // Each lane's point at this end, ordered across the bundle (most negative lateral first: the right).
    const pts = connections
      .map((c) => c.pointsToConnect.filter((q) => dist(q, E) <= dist(q, other)).reduce<SrjPoint | undefined>((m, q) => (!m || dist(q, E) < dist(m, E) ? q : m), undefined))
      .filter((q): q is SrjPoint => q !== undefined)
      .sort((a, b) => lat(a) - lat(b))
    const near = netPads.filter((o) => dist(o.center, E) <= dist(o.center, other) && pts.some((q) => dist(q, o.center) <= reach))
    const used = new Set<object>()
    return after.map((k) => {
      const lo = k >= 0 ? lat(pts[k]!) : -Infinity
      const hi = k + 1 < pts.length ? lat(pts[k + 1]!) : Infinity
      const nb = pts[Math.max(0, Math.min(pts.length - 1, k < 0 ? 0 : k))]!
      const cand = near
        .filter((o) => !used.has(o) && lat(o.center) > lo + 1e-6 && lat(o.center) < hi - 1e-6)
        .sort((a, b) => dist(a.center, nb) - dist(b.center, nb))[0]
      if (!cand) {
        const where = k < 0 ? `before the first lane (${connections.length ? "right-hand edge" : ""})` : k === N - 1 ? "after the last lane (left-hand edge)" : `between lanes ${k + 1} and ${k + 2} in order`
        return fail(
          "GUARD_NOT_CONNECTED",
          label,
          `no pad of net ${opts.net} sits ${where} at the ${which} of the bus, within ${reach.toFixed(2)} mm of its lanes' pads; a guard lane runs from a pad of its net at each end`,
          `${which} of the bus`,
        )
      }
      used.add(cand)
      const port = cand.circuitJsonMetadata!.pcb_port_id!
      return { pt: { x: cand.center.x, y: cand.center.y, layer, pcb_port_id: port, pointId: port } as SrjPoint, ob: cand }
    })
  }
  const s = padsAt(P0, Pn, u0, "start")
  const e = padsAt(Pn, P0, uN, "end")
  let netId = netIdIn
  if (netId === undefined) {
    // No id for the name: every guard pad must be on one net, and that net is the guard's.
    const all = [...s, ...e]
    const common = netIdsOf(all[0]!.ob.connectedTo).find((n) => all.every((x) => x.ob.connectedTo.some((m) => sameNet(m, n))))
    if (!common)
      fail(
        "GUARD_NOT_CONNECTED",
        label,
        `net ${opts.net} isn't named in the routing data (it carries net ids only), and the pads in the guard slots aren't all on one net; pass the circuit in the config (circuit) or give the net's id`,
      )
    netId = common!
  }
  return { netId, connections: after.map((_, g) => ({ name: `${netId}${GUARD_SEP}${g}`, pointsToConnect: [s[g]!.pt, e[g]!.pt], netConnectionName: netId })) }
}

/* ---- Stitching vias ---- */

export interface StitchInput {
  /** The guard's lane between its join points (where it runs at pitch), and its connection. */
  core: Pt[]
  connection: string
  netId: string
  layer: string
  width: number
  stitch: number
  viaDiameter: number
  viaHoleDiameter: number
  rules: BoardRules
  /** Copper to keep clear of: this bundle's, earlier bundles', with their connections. */
  copper: { a: Pt; b: Pt; width: number; connection: string; role: string }[]
  srj: SimpleRouteJsonInput
  sameNet: (a: string, b: string) => boolean
  /** Vias already placed (other guards of the bundle). */
  placed: Pt[]
}

/**
 * Stitching vias along a guard: aimed every `stitch` mm along its run at pitch, each moved along the guard
 * (up to half the spacing) to the nearest spot where it keeps the via rules from everything not on its net:
 * viaToTrace from other nets' traces (any layer: the via goes through the board), viaToPad from pads,
 * viaToVia and via hole to via hole from other vias (its own guard's and other guards' too), and the board edge.
 * A spot with no room is skipped; `gaps` reports the longest stretch left without a via.
 */
export function stitchVias(input: StitchInput): { vias: Pt[]; longestGap: number } {
  const { core, viaDiameter: D, viaHoleDiameter: H, rules, srj } = input
  const L = polylineLength(core)
  const r = D / 2
  const traces = traceIndex(srj, rules.existingViaDiameter).items
  const obstacles = srj.obstacles.filter((o) => !o.isCopperPour)
  const mine = (c: string) => input.sameNet(c, input.connection) || input.sameNet(c, input.netId)
  const placed: Pt[] = [...input.placed]
  const fits = (q: Pt) => {
    if (edgeClearance(q, q, D, rules.outline) < rules.boardEdge - 1e-6) return false
    for (const c of input.copper) {
      if (mine(c.connection)) continue
      const need = c.role === "via" ? rules.viaToVia : rules.viaToTrace
      if (pointSegDist(q, c.a, c.b) - c.width / 2 - r < need - 1e-6) return false
    }
    for (const t of traces) {
      if (mine(t.connection)) continue
      const need = t.kind === "via" ? rules.viaToVia : rules.viaToTrace
      if (pointSegDist(q, t.a, t.b) - t.width / 2 - r < need - 1e-6) return false
    }
    for (const o of obstacles) {
      if (o.connectedTo.some((n) => mine(n))) continue
      const need = o.isNonPlatedHole ? rules.traceToHole : rules.viaToPad
      if (segShapeDist(q, q, obstacleShapeOf(o)) - r < need - 1e-6) return false
    }
    for (const v of placed) if (dist(v, q) - D < rules.viaToVia - 1e-6 || dist(v, q) - H < rules.viaHoleToViaHole - 1e-6) return false
    return true
  }
  const at = (s: number): Pt => {
    let acc = 0
    for (let i = 0; i < core.length - 1; i++) {
      const l = dist(core[i]!, core[i + 1]!)
      if (s <= acc + l || i === core.length - 2) {
        const t = l > 0 ? Math.max(0, Math.min(1, (s - acc) / l)) : 0
        return { x: core[i]!.x + (core[i + 1]!.x - core[i]!.x) * t, y: core[i]!.y + (core[i + 1]!.y - core[i]!.y) * t }
      }
      acc += l
    }
    return core[core.length - 1]!
  }
  const margin = r
  const usable = L - 2 * margin
  const vias: Pt[] = []
  const along: number[] = []
  if (usable >= 0) {
    const n = Math.max(1, Math.ceil(usable / input.stitch - 1e-9)) + 1
    const step = n > 1 ? usable / (n - 1) : 0
    for (let k = 0; k < n; k++) {
      const target = margin + k * step
      const lo = Math.max(margin, target - input.stitch / 2)
      const hi = Math.min(L - margin, target + input.stitch / 2)
      for (let d = 0; d <= input.stitch / 2 + 1e-9; d += 0.05) {
        const tries = d === 0 ? [target] : [target - d, target + d]
        const s = tries.find((x) => x >= lo - 1e-9 && x <= hi + 1e-9 && fits(at(x)))
        if (s !== undefined) {
          const q = at(s)
          vias.push(q)
          placed.push(q)
          along.push(s)
          break
        }
      }
    }
  }
  const marks = [0, ...along, L]
  let longestGap = 0
  for (let i = 1; i < marks.length; i++) longestGap = Math.max(longestGap, marks[i]! - marks[i - 1]!)
  return { vias, longestGap }
}

/** A stitching via as tscircuit takes it: a trace of its own, a point of wire on the guard, then the via (probed: DRC 0). */
export function stitchTrace(id: string, netId: string, q: Pt, layer: string, width: number, layerCount: number, d: number, hole: number): SrjTrace {
  const layers = copperLayers(layerCount)
  const to = layer === layers[layers.length - 1] ? layers[0]! : layers[layers.length - 1]!
  return {
    type: "pcb_trace",
    pcb_trace_id: id,
    connection_name: netId,
    route: [
      { route_type: "wire", x: q.x, y: q.y, width, layer },
      { route_type: "via", x: q.x, y: q.y, from_layer: layer, to_layer: to, via_diameter: d, via_hole_diameter: hole },
    ],
  } as SrjTrace
}

/* ---- Reference planes ---- */

/**
 * Where a bundle's lanes leave their reference plane: a copper layer next to the lane's in the stack (by layer
 * order) that carries a pour reaching the routing phase (`<copperpour unbroken>`; ordinary pours are filled
 * after routing and never reach it). A stretch of lane over no pour on either neighbouring layer crosses a
 * gap. Planes on neither neighbour: the bundle isn't checked, and `referencePlane.checked` says why.
 */
export function referencePlaneCheck(srj: SimpleRouteJsonInput, report: BundleReport, copper: { a: Pt; b: Pt; layer: string; connection: string; role: string }[], step = 0.2): BundleReport["referencePlane"] {
  const pours = srj.obstacles.filter((o) => o.isCopperPour)
  if (!pours.length) return undefined
  const layers = copperLayers(srj.layerCount)
  const byLayer = new Map<string, ReturnType<typeof obstacleShapeOf>[]>()
  for (const o of pours) for (const l of o.layers) (byLayer.get(l) ?? byLayer.set(l, []).get(l)!).push(obstacleShapeOf(o))
  const lanes = copper.filter((c) => (c.role === "lane" || c.role === "stub") && !isGuard(c.connection))
  const gaps: NonNullable<BundleReport["referencePlane"]>["gaps"] = []
  const planes = new Set<string>()
  const unchecked = new Set<string>()
  // Per connection, a run of uncovered samples becomes one gap.
  const open = new Map<string, { from: Pt; to: Pt; length: number; plane: string }>()
  const close = (name: string) => {
    const g = open.get(name)
    if (g && g.length > 1e-6) gaps.push({ connection: name, ...g, length: +g.length.toFixed(3) })
    open.delete(name)
  }
  let last = ""
  for (const c of lanes) {
    if (c.connection !== last) {
      close(last)
      last = c.connection
    }
    const i = layers.indexOf(c.layer)
    const adj = [layers[i - 1], layers[i + 1]].filter((l): l is string => l !== undefined && byLayer.has(l))
    if (!adj.length) {
      unchecked.add(c.layer)
      continue
    }
    adj.forEach((l) => planes.add(l))
    const L = dist(c.a, c.b)
    const n = Math.max(1, Math.ceil(L / step))
    for (let k = 0; k <= n; k++) {
      const q = { x: c.a.x + ((c.b.x - c.a.x) * k) / n, y: c.a.y + ((c.b.y - c.a.y) * k) / n }
      const covered = adj.some((l) => byLayer.get(l)!.some((s) => pointInShape(q, s, 1e-3)))
      const g = open.get(c.connection)
      if (!covered) {
        if (g) {
          g.length += dist(g.to, q)
          g.to = q
        } else open.set(c.connection, { from: q, to: q, length: 0, plane: adj.join("/") })
      } else if (g) close(c.connection)
    }
  }
  close(last)
  if (!planes.size) return { checked: false, reason: `no unbroken pour on a layer next to ${[...unchecked].join(", ")} reaches this phase`, gaps: [] }
  return { checked: true, planes: [...planes], gaps }
}

/* ---- Crosstalk ---- */

/**
 * Parallel runs between bundles: for every two lanes of different bundles on one layer, the length they run
 * side by side (within 5° of parallel) with an edge-to-edge gap of `spacing` or less, summed over their
 * segments. A pair over `length` breaks the budget. Guard lanes are left out (they are the shield).
 */
export function crosstalkCheck(
  bundles: { report: BundleReport; copper: { a: Pt; b: Pt; width: number; layer: string; connection: string; role: string }[] }[],
  cfg: CrosstalkConfig,
): CrosstalkReport {
  const maxLen = parseLength(cfg.length, "maxParallel.length")
  const spacing = parseLength(cfg.spacing, "maxParallel.spacing")
  const sin = Math.sin((5 * Math.PI) / 180)
  const segs = bundles.flatMap((b, bi) =>
    b.copper.filter((c) => (c.role === "lane" || c.role === "stub") && !isGuard(c.connection) && dist(c.a, c.b) > 1e-9).map((c) => ({ ...c, bi, bundle: b.report.bundle })),
  )
  const pairs = new Map<string, { a: string; b: string; bundles: [string, string]; length: number; minGap: number; at: Pt }>()
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i]!
    const u = dir(s.a, s.b)
    const L = dist(s.a, s.b)
    for (let j = i + 1; j < segs.length; j++) {
      const o = segs[j]!
      if (o.bi === s.bi || o.layer !== s.layer) continue
      const v = dir(o.a, o.b)
      if (Math.abs(u.x * v.y - u.y * v.x) > sin) continue
      const ta = dot(sub(o.a, s.a), u)
      const tb = dot(sub(o.b, s.a), u)
      const lo = Math.max(0, Math.min(ta, tb))
      const hi = Math.min(L, Math.max(ta, tb))
      if (hi - lo <= 1e-6) continue
      const n = perpLeft(u)
      const centre = (Math.abs(dot(sub(o.a, s.a), n)) + Math.abs(dot(sub(o.b, s.a), n))) / 2
      const gap = centre - (s.width + o.width) / 2
      if (gap > spacing + 1e-9) continue
      const [a, b] = s.connection < o.connection ? [s, o] : [o, s]
      const key = `${a.connection}|${b.connection}`
      const at = { x: s.a.x + u.x * (lo + hi) / 2, y: s.a.y + u.y * (lo + hi) / 2 }
      const e = pairs.get(key) ?? { a: a.connection, b: b.connection, bundles: [a.bundle, b.bundle] as [string, string], length: 0, minGap: Infinity, at }
      e.length += hi - lo
      if (gap < e.minGap) e.minGap = gap
      pairs.set(key, e)
    }
  }
  const over = [...pairs.values()]
    .filter((p) => p.length > maxLen + 1e-9)
    .map((p) => ({ ...p, length: +p.length.toFixed(3), minGap: +p.minGap.toFixed(3) }))
    .sort((x, y) => y.length - x.length)
  return { length: maxLen, spacing, strict: cfg.strict ?? false, pass: over.length === 0, over }
}

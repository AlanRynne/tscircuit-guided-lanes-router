import { GuidedLanesError } from "./errors"
import { dist, type Pt } from "./geometry"
import { netMatcher, resolveBundle, DRC_VIA_LENGTH, type CopperSeg, type RoutedBundle } from "./bundle"
import { clearanceViolations, type RouteContext } from "./router"
import { copperLayers } from "./viarow"
import { namesOf } from "./line-names"
import type { BundleConfig, BundleInput, BundleReport, LaneReport, SimpleRouteJsonInput, SrjPoint, SrjTrace } from "./types"

/**
 * Saved routes: a keyed route cache (step 1 of the way-forward plan; it replaces `lock`).
 *
 * Every routed bus comes back with its routes, in tscircuit's saved-path shape (`pcbTracePaths`: `{ connection:
 * port selector, route }`), and a key. Passed back in the phase's `saved` (by bus name, as the lanes file holds
 * them), a bus whose key still matches is replayed: its routes, unchanged, with no planning, relaxing or tuning.
 *
 * The key is three hashes, `guide.pads.rules`:
 * - guide: the bus's guide (the one it was routed on; the entry as written also matches, see `written`);
 * - pads: every pad on the bus's nets and every point its connections join (place, size, rotation, layers);
 * - rules: the bus's resolved rules (width, pitch, clearances, via sizes, length rules, layer count).
 * The router's version is not in the key: a saved route that still fits the board is kept across upgrades.
 *
 * When the key doesn't match, the bus is routed again from its guide, with an info issue naming what changed
 * (SAVED_STALE). A replayed route is checked against the board as stage 1's are (anything else on the board may
 * have moved); when it clashes, the bus is routed again from its guide (SAVED_CLASH).
 */

/** One saved route: tscircuit's saved-path shape (`<autoroutingphase pcbTracePaths>`), in board coordinates. */
export interface SavedRoute {
  /** The port the route starts at, as a tscircuit selector (`.U1 > .pin3`); else the line's name (`U1.pin3`, src/line-names.ts). */
  connection: string
  route: SrjTrace["route"]
}

/** A bus's saved routes and the key they replay under. */
export interface SavedBus {
  /** `guide.pads.rules` hashes (see above). */
  key: string
  /** The guide hash of the bus's entry as written, when it isn't the guide it was routed on: it replays too. */
  written?: string
  routes: SavedRoute[]
}

/** Why a saved bus wasn't replayed: SAVED_STALE (its key changed) or SAVED_CLASH (it no longer fits the board). */
export interface SavedMiss {
  code: "SAVED_STALE" | "SAVED_CLASH"
  why: string
}

/** Numbers to this many decimals in a key: 1 nm, well under anything that changes copper. */
const DP = 6

/** JSON with sorted keys and rounded numbers, so equal values give equal text. */
export function canonical(v: unknown): string {
  if (typeof v === "number") return Number.isFinite(v) ? String(Number(v.toFixed(DP))) : String(v)
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`
  if (v && typeof v === "object")
    return `{${Object.keys(v)
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined && typeof (v as Record<string, unknown>)[k] !== "function")
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
      .join(",")}}`
  return JSON.stringify(v) ?? "null"
}

/** A short, stable hash (cyrb53, 14 hex digits). Not cryptographic: it only tells a change apart. */
export function hash(s: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 2654435761)
    h2 = Math.imul(h2 ^ c, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0")
}

/** The guide part of a key. */
export const guideHash = (guide: BundleInput) => hash(canonical(guide))

/** The pads and rules parts of a bus's key. */
export function boardHashes(srj: SimpleRouteJsonInput, cfg: BundleConfig, index: number): { pads: string; rules: string } {
  const rb = resolveBundle(srj, { ...cfg, parts: undefined }, index)
  const sameNet = netMatcher(srj)
  const names = rb.connections.map((c) => c.name)
  const points = rb.connections.map((c) => ({ name: namesOf(srj).label(c.name), points: c.pointsToConnect.map((p) => ({ x: p.x, y: p.y, layer: p.layer })) }))
  const pads = srj.obstacles
    .filter((o) => !o.isCopperPour && o.connectedTo.some((n) => names.some((c) => sameNet(n, c))))
    .map((o) => ({ x: o.center.x, y: o.center.y, w: o.width, h: o.height, r: o.ccwRotationDegrees ?? 0, layers: o.layers, shape: o.shape ?? "rect" }))
    .sort((a, b) => a.x - b.x || a.y - b.y)
  const { outline: _o, ...rules } = rb.rules
  return {
    pads: hash(canonical({ points, pads })),
    rules: hash(
      canonical({
        rules,
        width: rb.width,
        pitch: rb.pitch,
        clearance: rb.clearance,
        other: rb.spacingToOther?.(rb.width),
        via: [rb.viaDiameter, rb.viaHoleDiameter],
        gap: rb.gap,
        length: [rb.skewLimit, rb.minLength, rb.maxLength],
        layers: rb.layers,
        impedance: rb.impedance ? Object.fromEntries(Object.entries(rb.impedance.byLayer).map(([l, r]) => [l, r.width])) : undefined,
      }),
    ),
  }
}

/** A bus's key: `guide.pads.rules`. */
export function savedKey(srj: SimpleRouteJsonInput, guide: BundleInput, cfg: BundleConfig, index: number): string {
  const { pads, rules } = boardHashes(srj, cfg, index)
  return `${guideHash(guide)}.${pads}.${rules}`
}

/**
 * Whether a saved bus replays for the bus as configured now (its guide as written, `written`), or what changed.
 */
export function savedMatch(saved: SavedBus, srj: SimpleRouteJsonInput, written: BundleInput, cfg: BundleConfig, index: number): SavedMiss | undefined {
  const bad = (why: string): SavedMiss => ({ code: "SAVED_STALE", why })
  if (!saved || typeof saved !== "object" || typeof saved.key !== "string" || !Array.isArray(saved.routes)) return bad("the saved entry has no key or routes")
  const [g, p, r] = saved.key.split(".")
  const now = boardHashes(srj, cfg, index)
  const gNow = guideHash(written)
  const changed = [
    gNow !== g && gNow !== saved.written ? "the guide" : undefined,
    now.pads !== p ? "a pad of the bus (moved, resized or gone)" : undefined,
    now.rules !== r ? "the bus's rules (width, pitch, clearances, vias or length rules)" : undefined,
  ].filter((x): x is string => !!x)
  return changed.length ? bad(`changed since it was saved: ${changed.join("; ")}`) : undefined
}

const near = (a: Pt, b: Pt) => dist(a, b) < 1e-4

/**
 * tscircuit's selector for each PCB port (`.U1 > port.pin3`, as core's getPortSelector writes it), by pcb_port_id,
 * from circuit JSON. The routing data a phase gets has no selectors, so saved routes need `circuit` in the config
 * to name their ports as tscircuit does; without it they are named by connection.
 */
export function portSelectors(circuitJson: readonly unknown[]): Map<string, string> {
  const byId = (type: string, key: string) => new Map((circuitJson as any[]).filter((e) => e?.type === type).map((e) => [e[key], e]))
  const ports = byId("source_port", "source_port_id")
  const parts = byId("source_component", "source_component_id")
  const out = new Map<string, string>()
  for (const e of circuitJson as any[]) {
    if (e?.type !== "pcb_port") continue
    const sp = ports.get(e.source_port_id)
    const part = sp && parts.get(sp.source_component_id)
    if (sp?.name && part?.name) out.set(e.pcb_port_id, `.${part.name} > port.${sp.name}`)
  }
  return out
}

/** A trace's routes in tscircuit's saved-path shape: each anchored at a port it starts (or, reversed, ends) on. */
export function routesOf(srj: SimpleRouteJsonInput, traces: SrjTrace[], selectors?: Map<string, string>): SavedRoute[] {
  const terminals = new Map<string, SrjPoint[]>(srj.connections.map((c) => [c.name, c.pointsToConnect]))
  const at = (p: SrjTrace["route"][number], end: boolean) =>
    p.route_type === "via" ? { x: p.x as number, y: p.y as number, layer: String(end ? p.to_layer : p.from_layer) } : { x: p.x as number, y: p.y as number, layer: String((p as { layer?: string }).layer) }
  const selectorOf = (t: SrjPoint) => t.port_selector ?? (t.pcb_port_id ? selectors?.get(t.pcb_port_id) : undefined)
  const portAt = (name: string, q: { x: number; y: number; layer: string }) => {
    const t = (terminals.get(name) ?? []).find((t) => near(t, q) && t.layer === q.layer && selectorOf(t))
    return t && selectorOf(t)
  }
  return traces.map((t) => {
    const name = t.connection_name ?? t.pcb_trace_id
    const route = JSON.parse(JSON.stringify(t.route)) as SrjTrace["route"]
    const start = portAt(name, at(route[0]!, false))
    if (start) return { connection: start, route }
    const end = portAt(name, at(route.at(-1)!, true))
    if (end) return { connection: end, route: reverseRoute(route) }
    return { connection: namesOf(srj).label(name), route }
  })
}

function reverseRoute(route: SrjTrace["route"]): SrjTrace["route"] {
  return route
    .slice()
    .reverse()
    .map((p) => (p.route_type === "via" ? { ...p, from_layer: p.to_layer, to_layer: p.from_layer } : p))
}

/**
 * The connection a saved route belongs to: the one whose port its selector names, else the one its line name
 * (src/line-names.ts: a pin, or the connection's name) refers to.
 */
function connectionOf(srj: SimpleRouteJsonInput, names: string[], selector: string, selectors?: Map<string, string>): string | undefined {
  if (names.includes(selector)) return selector
  const bySelector = srj.connections.find((c) => names.includes(c.name) && c.pointsToConnect.some((p) => (p.port_selector ?? (p.pcb_port_id ? selectors?.get(p.pcb_port_id) : undefined)) === selector))?.name
  if (bySelector !== undefined) return bySelector
  const named = namesOf(srj).resolve(selector, names)
  return named !== undefined && names.includes(named) ? named : undefined
}

/**
 * Replay a saved bus: its routes as traces, checked against the board as stage 1 checks its own copper (pads,
 * holes, the board edge, earlier phases' traces and earlier bundles). Throws the first clash.
 */
export function replaySaved(ctx: RouteContext, cfg: BundleConfig, index: number, saved: SavedBus, selectors?: Map<string, string>): RoutedBundle {
  const { srj } = ctx
  const rb = resolveBundle(srj, { ...cfg, parts: undefined }, index)
  // Guard lanes' traces are named by their net (src/guard.ts), not by a connection.
  const names = [...rb.connections.map((c) => c.name), ...(rb.guards ? [rb.guards.netId] : [])]
  const stale = (why: string): never => {
    throw new GuidedLanesError("CONFIG_INVALID", rb.label, `saved routes: ${why}`)
  }
  const traces: SrjTrace[] = saved.routes.map((r, k) => {
    const name = connectionOf(srj, names, r.connection, selectors) ?? stale(`"${r.connection}" names no connection of the bus`)
    if (!Array.isArray(r.route) || r.route.length < 2) stale(`route ${k} has fewer than 2 points`)
    return { type: "pcb_trace", pcb_trace_id: `${rb.label}_saved_${k}`, connection_name: name, route: JSON.parse(JSON.stringify(r.route)) }
  })
  const guards = new Set([...(rb.guards?.names ?? []), ...(rb.guards ? [rb.guards.netId] : [])])
  const missing = names.filter((n) => !guards.has(n) && !traces.some((t) => t.connection_name === n))
  if (missing.length) stale(`no route for ${missing.join(", ")}`)
  const layers = copperLayers(rb.rules.layerCount)
  const copper: CopperSeg[] = []
  for (const t of traces) {
    const pts = t.route
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i]!
      if (p.route_type === "via") {
        for (const layer of layers) copper.push({ a: { x: p.x as number, y: p.y as number }, b: { x: p.x as number, y: p.y as number }, width: Number(p.via_diameter ?? rb.viaDiameter), layer, connection: t.connection_name!, bundle: rb.label, role: "via" })
        continue
      }
      const q = pts[i + 1]
      if (q && q.route_type === "wire" && p.route_type === "wire" && q.layer === p.layer)
        copper.push({ a: { x: p.x as number, y: p.y as number }, b: { x: q.x as number, y: q.y as number }, width: Number(p.width), layer: String(p.layer), connection: t.connection_name!, bundle: rb.label, role: i === 0 || i + 1 === pts.length - 1 ? "stub" : "lane" })
    }
  }
  const found = clearanceViolations(ctx, rb, copper, [])
  if (found.length) {
    const first = found[0]!
    throw Object.assign(new GuidedLanesError(first.code, rb.label, first.message.replace(/^[A-Z_]+ in bundle "[^"]*"(?: at [^:]*)?: /, "").replace(/\. Fix: .*$/, ""), first.at), { also: found })
  }
  return { traces, copper, report: savedReport(rb, traces), centerline: [] }
}

/** A replayed bus's report: measured from its routes (no planning ran, so only lengths, vias and totals). */
function savedReport(rb: ReturnType<typeof resolveBundle>, traces: SrjTrace[]): BundleReport {
  const lanes: LaneReport[] = rb.connections.map((c) => {
    let length = 0
    let bends = 0
    const vias: NonNullable<LaneReport["vias"]> = []
    for (const t of traces.filter((x) => x.connection_name === c.name)) {
      const wires = t.route.filter((p) => p.route_type === "wire") as { x: number; y: number }[]
      for (let i = 0; i + 1 < wires.length; i++) length += dist(wires[i]!, wires[i + 1]!)
      for (let i = 1; i + 1 < wires.length; i++) {
        const a = Math.atan2(wires[i]!.y - wires[i - 1]!.y, wires[i]!.x - wires[i - 1]!.x)
        const b = Math.atan2(wires[i + 1]!.y - wires[i]!.y, wires[i + 1]!.x - wires[i]!.x)
        const turn = Math.abs(((b - a + 3 * Math.PI) % (2 * Math.PI)) - Math.PI)
        if (turn > Math.PI / 180) bends++
      }
      for (const p of t.route) if (p.route_type === "via") vias.push({ at: { x: p.x as number, y: p.y as number }, from: String(p.from_layer), to: String(p.to_layer) })
    }
    return { connection: c.name, length, uncoupledStart: 0, uncoupledEnd: 0, detour: 1, grouped: 0, ...(vias.length ? { vias } : {}), bends } as LaneReport & { bends: number }
  })
  const drc = lanes.map((l) => l.length + (l.vias?.length ?? 0) * DRC_VIA_LENGTH)
  const totalBends = lanes.reduce((a, l) => a + (l as LaneReport & { bends: number }).bends, 0)
  for (const l of lanes) delete (l as Partial<LaneReport & { bends: number }>).bends
  return {
    bundle: rb.label,
    kind: rb.single ? "trace" : rb.kind,
    layer: rb.layer,
    width: rb.width,
    pitch: rb.pitch,
    cornerLength: 0,
    lanes,
    skew: drc.length ? Math.max(...drc) - Math.min(...drc) : 0,
    pathSkew: 0,
    localSkew: 0,
    bumps: 0,
    ...(rb.skewLimit !== undefined || rb.minLength !== undefined || rb.maxLength !== undefined
      ? { lengthRules: { ...(rb.skewLimit !== undefined ? { maxLengthSkew: rb.skewLimit } : {}), ...(rb.minLength !== undefined ? { minLength: rb.minLength } : {}), ...(rb.maxLength !== undefined ? { maxLength: rb.maxLength } : {}) } }
      : {}),
    totalLength: lanes.reduce((a, l) => a + l.length, 0),
    bends: totalBends,
    longestLine: Math.max(0, ...lanes.map((l) => l.length)),
    rules: { clearance: rb.clearance, boardEdge: rb.rules.boardEdge, viaDiameter: rb.viaDiameter, viaHoleDiameter: rb.viaHoleDiameter },
    warnings: [],
    replayed: true,
  }
}

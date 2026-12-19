import type { BundleConfig, BundleInput, SimpleRouteJsonInput, SrjConnection } from "./types"

/**
 * Stable names for a bus's lines (brief D-027).
 *
 * The routing data names each connection by tscircuit's internal trace id (`source_trace_31`). Those ids are
 * numbered in render order, so they change when a trace or bus is added to or taken off the board, and a guide
 * or saved route keyed by them then points at another net, or at none. So everything the router hands back
 * names a line by a pin it connects: `J5.pin3` (part and port name) where the router knows the part names (the
 * circuit in the config, or the board `guided-lanes check` is rendering), else by the pad's port id
 * (`pcb_port_16`), which tscircuit numbers with the parts, so adding or removing traces and buses leaves it alone.
 * Where both ends' pins are shared with other connections, by both: `J5.pin3>U2.pin7`. A line with no pad (a
 * fanout exit at both ends) keeps the connection's name.
 *
 * Read back, a line may be named by any of: that pin name (either end), both ends, a tscircuit port selector
 * (`.J5 > .pin3`, `.J5 > port.pin3`), the connection's name or trace id, or, with `circuit` in the config, the
 * `<trace name>`. A name that matches nothing in the bus is left as written, so the error that follows quotes it.
 */
export interface LineNames {
  /** The stable name of a connection (by its name in the routing data). */
  label(conn: string): string
  /** The connection a name refers to, among `within` first (a bus's connections), then the whole phase. */
  resolve(ref: string, within?: readonly string[]): string | undefined
}

/** `.J5 > .pin3`, `.J5 > port.pin3`, `J5.pin3` → `J5.pin3`; anything else as it is. */
function normalizeSelector(ref: string): string {
  const m = ref.trim().match(/^\.?([^\s>.]+)\s*>\s*(?:port)?\.?([^\s>]+)$/)
  return m ? `${m[1]}.${m[2]}` : ref.trim()
}

/** `J5.pin3` for each pcb_port_id, from circuit JSON (as src/saved.ts portSelectors, in the short form). */
export function portNamesOf(circuitJson: readonly unknown[]): Map<string, string> {
  const byId = (type: string, key: string) => new Map((circuitJson as any[]).filter((e) => e?.type === type).map((e) => [e[key], e]))
  const ports = byId("source_port", "source_port_id")
  const parts = byId("source_component", "source_component_id")
  const out = new Map<string, string>()
  for (const e of circuitJson as any[]) {
    if (e?.type !== "pcb_port") continue
    const sp = ports.get(e.source_port_id)
    const part = sp && parts.get(sp.source_component_id)
    if (sp?.name && part?.name) out.set(e.pcb_port_id, `${part.name}.${sp.name}`)
  }
  return out
}

export function lineNames(srj: SimpleRouteJsonInput, opts: { ports?: Map<string, string>; traceNames?: Map<string, string> } = {}): LineNames {
  const { ports, traceNames } = opts
  const pinOf = new Map<string, string>()
  for (const o of srj.obstacles) {
    const m = o.circuitJsonMetadata
    if (m?.pcb_port_id && m.source_port_name && m.source_component_name) pinOf.set(m.pcb_port_id, `${m.source_component_name}.${m.source_port_name}`)
  }
  for (const [id, name] of ports ?? []) pinOf.set(id, name)
  // Without part names, the pad's port id: numbered with the parts, so traces and buses coming and going leave it.
  const pin = (id: string | undefined) => (id ? (pinOf.get(id) ?? (id.startsWith("pcb_port_") ? id : undefined)) : undefined)
  const ends = new Map<string, string[]>()
  const uses = new Map<string, number>()
  for (const c of srj.connections) {
    const pins = c.pointsToConnect.map((p) => pin(p.pcb_port_id ?? p.pointId)).filter((x): x is string => !!x)
    const unique = [...new Set(pins)]
    ends.set(c.name, unique)
    for (const p of unique) uses.set(p, (uses.get(p) ?? 0) + 1)
  }
  const labels = new Map<string, string>()
  const byLabel = new Map<string, string[]>()
  for (const c of srj.connections) {
    const pins = ends.get(c.name)!
    const own = pins.find((p) => uses.get(p) === 1)
    const label = own ?? (pins.length >= 2 ? pins.join(">") : c.name)
    labels.set(c.name, label)
  }
  // Every name a connection answers to, besides its own: each pin it connects, both ends, its trace id.
  const add = (k: string, conn: string) => {
    const list = byLabel.get(k) ?? []
    if (!list.includes(conn)) list.push(conn)
    byLabel.set(k, list)
  }
  for (const c of srj.connections) {
    const pins = ends.get(c.name)!
    for (const p of pins) add(p, c.name)
    if (pins.length >= 2) {
      add(pins.join(">"), c.name)
      add([...pins].reverse().join(">"), c.name)
    }
    if (c.source_trace_id) add(c.source_trace_id, c.name)
  }
  const names = new Set(srj.connections.map((c) => c.name))
  return {
    label: (conn) => labels.get(conn) ?? conn,
    resolve(ref, within) {
      if (typeof ref !== "string") return undefined
      const inside = (list: readonly string[]) => (within ? list.filter((c) => within.includes(c)) : [])
      if (within?.includes(ref)) return ref
      for (const key of [ref, normalizeSelector(ref)]) {
        const found = byLabel.get(key) ?? []
        const mine = inside(found)
        if (mine.length === 1) return mine[0]
        if (!within && found.length === 1) return found[0]
      }
      if (names.has(ref)) return ref
      const traced = traceNames?.get(ref)
      if (traced !== undefined) return traced
      const any = byLabel.get(normalizeSelector(ref)) ?? []
      return any.length === 1 ? any[0] : undefined
    },
  }
}

const cache = new WeakMap<SimpleRouteJsonInput, LineNames>()
/**
 * The phase's line names, built once per routing data; `ports` (part.port names by pcb_port_id, from the circuit)
 * when given (the solver's), which replace any built before.
 */
export function namesOf(srj: SimpleRouteJsonInput, ports?: Map<string, string>): LineNames {
  let n = ports ? undefined : cache.get(srj)
  if (!n) cache.set(srj, (n = lineNames(srj, { ports })))
  return n
}

/** The connection names of the bus, pair or trace a bundle names, for resolving its lines; undefined if unknown. */
function bundleConnections(srj: SimpleRouteJsonInput, b: BundleConfig): string[] | undefined {
  if (b.trace !== undefined) return undefined
  const buses = srj.buses ?? []
  if (b.pair === undefined && (b.bus !== undefined || buses.length === 1)) {
    const bus = b.bus === undefined ? buses[0] : buses.find((x) => x.busId === b.bus || x.name === b.bus)
    return bus?.connectionNames
  }
  return undefined
}

const mapKeys = <T>(rec: Record<string, T>, f: (k: string) => string): Record<string, T> => Object.fromEntries(Object.entries(rec).map(([k, v]) => [f(k), v]))
const isVia = (v: unknown) => !!v && typeof v === "object" && !Array.isArray(v) && typeof (v as { x?: unknown }).x === "number"
/** `vias` given by line (a planned tree's), as opposed to a list of via rows or "auto"/"far". */
const viasByLine = (v: unknown): v is Record<string, { x: number; y: number }> =>
  !!v && typeof v === "object" && !Array.isArray(v) && Object.values(v).every(isVia)

/**
 * A bundle with its lines named by connection, as the router works on them: `parts[].lines`, `order`,
 * `tapPoints` and `vias` by line, written with any name `resolve` takes.
 */
export function resolveLines<B extends BundleConfig | BundleInput>(srj: SimpleRouteJsonInput, b: B, names: LineNames): B {
  const within = bundleConnections(srj, b as BundleConfig)
  const r = (ref: string) => names.resolve(ref, within) ?? ref
  const out: Record<string, unknown> = { ...b }
  if (Array.isArray(b.parts)) out.parts = b.parts.map((p) => (p && Array.isArray(p.lines) ? { ...p, lines: p.lines.map(r) } : p))
  if (Array.isArray(b.order)) out.order = b.order.map(r)
  if (b.tapPoints && typeof b.tapPoints === "object") out.tapPoints = mapKeys(b.tapPoints, r)
  if (viasByLine(b.vias)) out.vias = mapKeys(b.vias, r)
  // bundleFromInput has already moved vias by line to plannedVias by the time the declarations are read.
  const planned = (b as BundleConfig).plannedVias
  if (planned && typeof planned === "object") out.plannedVias = mapKeys(planned, r)
  return out as B
}

/** A guide with its lines named stably (`label`), for handing back: the reverse of resolveLines. */
export function labelLines(g: BundleInput, names: LineNames): BundleInput {
  const l = (c: string) => names.label(c)
  const out: Record<string, unknown> = { ...g }
  if (Array.isArray(g.parts)) out.parts = g.parts.map((p) => ({ ...p, lines: p.lines.map(l) }))
  if (Array.isArray(g.order)) out.order = g.order.map(l)
  if (g.tapPoints) out.tapPoints = mapKeys(g.tapPoints, l)
  if (viasByLine(g.vias)) out.vias = mapKeys(g.vias, l)
  return out as BundleInput
}

export type { SrjConnection }

import { circuitJsonOf } from "./names"
import type { BundleConfig, GuidedLanesConfig, SimpleRouteJsonInput } from "./types"
import { bundleFromInput } from "./bundle"
import { lineNames, resolveLines, type LineNames } from "./line-names"
import type { Declarations } from "./wrapper"

/**
 * The bundles as the router reads them: each with what its `<GuidedBus>`/`<GuidedPair>` declared, and a
 * named pair with its index in the phase when the circuit says which one it is (the routing data carries
 * no pair names).
 */
export function applyDeclarations(srj: SimpleRouteJsonInput, config: GuidedLanesConfig, declarations?: Declarations, ports?: Map<string, string>): BundleConfig[] {
  const buses = srj.buses ?? []
  const pairs = srj.differentialPairs ?? []
  let pairIndexByName: Map<string, number> | undefined
  const pairIndex = (name: string) => {
    if (!config.circuit) return undefined
    pairIndexByName ??= pairIndices(srj, circuitJsonOf(config.circuit))
    return pairIndexByName.get(name)
  }
  let names: LineNames | undefined
  // Lines may be named by pin, selector, connection, trace id or (with the circuit) <trace name>: src/line-names.ts.
  const lines = () => (names ??= lineNames(srj, { ports, traceNames: config.circuit ? traceConnections(srj, circuitJsonOf(config.circuit)) : undefined }))
  return withGuardNets(config, config.bundles.map(bundleFromInput).map((input) => {
    const b = input.parts || Array.isArray(input.order) || input.tapPoints || input.plannedVias || (input.vias && typeof input.vias === "object" && !Array.isArray(input.vias)) ? resolveLines(srj, input, lines()) : input
    if (b.trace !== undefined) {
      // A <trace name> is only in the circuit, a pin name only in the pads; the routing data names the connection by its trace id.
      if (b.traceConnection !== undefined || srj.connections.some((c) => c.name === b.trace || c.source_trace_id === b.trace)) return b
      const conn = typeof b.trace === "string" ? lines().resolve(b.trace) : undefined
      return conn !== undefined ? { ...b, traceConnection: conn } : b
    }
    const isPair = b.pair !== undefined || (b.bus === undefined && buses.length === 0)
    if (!isPair) {
      const name = b.bus ?? (buses.length === 1 ? buses[0]!.busId : undefined)
      const declared = name !== undefined ? declarations?.buses.get(name) : undefined
      return declared && !b.declared ? { ...b, declared } : b
    }
    let out = b
    if (typeof b.pair === "string" && b.pairIndex === undefined && pairs.length > 1) {
      const i = pairIndex(b.pair)
      if (i !== undefined) out = { ...out, pairIndex: i }
    }
    const declared =
      typeof b.pair === "string"
        ? declarations?.pairs.get(b.pair)
        : declarations?.pairs.size === 1 && pairs.length === 1
          ? [...declarations.pairs.values()][0]
          : undefined
    return declared && !out.declared ? { ...out, declared } : out
  }))
}

/**
 * Guard lanes name their net as the designer does ("GND"); the routing data only carries net ids. With the
 * circuit in the config, a bundle's guard net name becomes its id (`guardNetId`).
 */
function withGuardNets(config: GuidedLanesConfig, bundles: BundleConfig[]): BundleConfig[] {
  if (!config.circuit || !bundles.some((b) => typeof b.guardLanes === "object" && b.guardLanes && !b.guardNetId)) return bundles
  const nets = new Map<string, string>()
  for (const e of circuitJsonOf(config.circuit) as any[]) if (e?.type === "source_net" && e.name) nets.set(e.name, e.source_net_id)
  return bundles.map((b) => {
    const net = typeof b.guardLanes === "object" ? b.guardLanes?.net : undefined
    const id = net !== undefined ? nets.get(net) : undefined
    // A name the circuit doesn't know (and that isn't an id the routing data uses) is an error in guardNetId.
    if (net === undefined || b.guardNetId !== undefined || net.startsWith("source_net_")) return b
    return { ...b, guardNetId: id ?? "" }
  })
}

/** Pair name → index in the phase's pairs, from the circuit's source_bus records. */
function pairIndices(srj: SimpleRouteJsonInput, circuitJson: readonly unknown[]): Map<string, number> {
  const traceOfConn = new Map(srj.connections.map((c) => [c.name, c.source_trace_id ?? c.name]))
  const out = new Map<string, number>()
  for (const e of circuitJson as any[]) {
    if (e?.type !== "source_bus" || !e.name || !e.differential_pair) continue
    const pos = e.differential_pair.positive_source_trace_id
    const i = (srj.differentialPairs ?? []).findIndex((p) => traceOfConn.get(p.connectionNames[0]) === pos)
    if (i >= 0) out.set(e.name, i)
  }
  return out
}

/** `<trace name>` → the phase's connection for that trace, from the circuit's source_trace records. */
function traceConnections(srj: SimpleRouteJsonInput, circuitJson: readonly unknown[]): Map<string, string> {
  const connOfTrace = new Map(srj.connections.map((c) => [c.source_trace_id ?? c.name, c.name]))
  const out = new Map<string, string>()
  for (const e of circuitJson as any[]) {
    if (e?.type !== "source_trace") continue
    const conn = connOfTrace.get(e.source_trace_id)
    if (conn === undefined) continue
    for (const n of [e.name, e.display_name]) if (typeof n === "string" && n && !out.has(n)) out.set(n, conn)
  }
  return out
}

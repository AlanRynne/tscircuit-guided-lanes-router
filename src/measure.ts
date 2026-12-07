import type { BundleReport, SimpleRouteJsonInput, SrjTrace } from "./types"

/**
 * Lengths as tscircuit's DRC measures them for length rules: planar, wires only, summed over every trace of a
 * connection. The one place the phase-wide checks (lengthMatchTo, match groups) sum lengths.
 */

/** Planar length of one trace's wires (vias add nothing). */
export function traceLength(t: SrjTrace): number {
  const w = t.route.filter((r) => r.route_type === "wire") as { x: number; y: number }[]
  let len = 0
  for (let i = 1; i < w.length; i++) len += Math.hypot(w[i]!.x - w[i - 1]!.x, w[i]!.y - w[i - 1]!.y)
  return len
}

/** Length of every connection earlier phases routed, by connection name (a trace without one goes by its id). */
export function earlierLengths(srj: SimpleRouteJsonInput): Map<string, number> {
  const lengths = new Map<string, number>()
  for (const t of srj.traces ?? []) {
    const name = t.connection_name ?? t.pcb_trace_id
    lengths.set(name, (lengths.get(name) ?? 0) + traceLength(t))
  }
  return lengths
}

/** Lengths of every connection routed so far: earlier phases' traces, then this phase's lanes (which win). */
export function routedLengths(srj: SimpleRouteJsonInput, bundles: Pick<BundleReport, "lanes">[]): Map<string, number> {
  const lengths = earlierLengths(srj)
  for (const b of bundles) for (const l of b.lanes) lengths.set(l.connection, l.length)
  return lengths
}

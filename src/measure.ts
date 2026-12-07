import type { BundleReport, SimpleRouteJsonInput, SrjTrace } from "./types"

/**
 * Lengths as tscircuit's DRC measures them for length rules: planar wire length summed over every trace of a
 * connection, and with `vias`, DRC_VIA_LENGTH per via (@tscircuit/checks getPcbTraceLength). The one place the
 * phase-wide checks (lengthMatchTo, match groups) sum lengths.
 */

/** What tscircuit's DRC adds to a trace's length for each via it passes through (mm). */
export const DRC_VIA_LENGTH = 1.6

/** One trace's length: its wires, planar; with `vias`, DRC_VIA_LENGTH per via. */
export function traceLength(t: SrjTrace, vias = false): number {
  const w = t.route.filter((r) => r.route_type === "wire") as { x: number; y: number }[]
  let len = vias ? t.route.filter((r) => r.route_type === "via").length * DRC_VIA_LENGTH : 0
  for (let i = 1; i < w.length; i++) len += Math.hypot(w[i]!.x - w[i - 1]!.x, w[i]!.y - w[i - 1]!.y)
  return len
}

/** Length of every connection earlier phases routed, by connection name (a trace without one goes by its id). */
export function earlierLengths(srj: SimpleRouteJsonInput, vias = false): Map<string, number> {
  const lengths = new Map<string, number>()
  for (const t of srj.traces ?? []) {
    const name = t.connection_name ?? t.pcb_trace_id
    lengths.set(name, (lengths.get(name) ?? 0) + traceLength(t, vias))
  }
  return lengths
}

/** Lengths of every connection routed so far: earlier phases' traces, then this phase's lanes (which win). */
export function routedLengths(srj: SimpleRouteJsonInput, bundles: Pick<BundleReport, "lanes">[], vias = false): Map<string, number> {
  const lengths = earlierLengths(srj, vias)
  for (const b of bundles) for (const l of b.lanes) lengths.set(l.connection, l.length + (vias ? (l.vias?.length ?? 0) * DRC_VIA_LENGTH : 0))
  return lengths
}

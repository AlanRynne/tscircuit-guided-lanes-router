import type { SimpleRouteJsonInput, SrjObstacle, SrjTrace } from "./types"

/**
 * What a later phase sees of tscircuit's fanout regions (`<fanout>`/`<breakout>` groups), and how this
 * package reads it. Core routes the region first, then hands the phase each connection with its start
 * moved to the region's exit (a `pcb_breakout_point_*` on the region's edge), the fanout's traces as
 * earlier-phase copper, and one `fanout-source-keepout:*` obstacle over the region.
 *
 * - The keepout's edge is where the exits sit, so a lane must start on it. The keepout is shrunk by a
 *   trace's (or via's) half width plus clearance: lanes can start on its edge, but no centreline enters it.
 *   The region's pads and fanout traces are obstacles of their own and keep their full clearance.
 * - A fanout trace is named after its region (`breakout:pcb_breakout_point_2`), not the connection it
 *   continues; its `connectsTo` names the exit point. It is renamed to that connection, so the lane may
 *   touch it as copper of its own net.
 */
export function withFanoutExits(srj: SimpleRouteJsonInput): SimpleRouteJsonInput {
  const keepouts = srj.obstacles.filter((o) => o.isFanoutSourceKeepout)
  const ownerOf = new Map<string, string>()
  for (const c of srj.connections) for (const p of c.pointsToConnect) for (const id of [p.pointId, p.pcb_port_id]) if (id) ownerOf.set(id, c.name)
  const names = new Set(srj.connections.map((c) => c.name))
  const renamed = (srj.traces ?? []).map((t): SrjTrace => {
    if (!t.connectsTo?.length || (t.connection_name && names.has(t.connection_name))) return t
    const owners = new Set(t.connectsTo.flatMap((id) => (ownerOf.has(id) ? [ownerOf.get(id)!] : [])))
    return owners.size === 1 ? { ...t, connection_name: [...owners][0]! } : t
  })
  const changed = renamed.some((t, i) => t !== srj.traces![i])
  if (!keepouts.length && !changed) return srj
  const widest = Math.max(srj.minTraceWidth ?? 0, srj.nominalTraceWidth ?? 0, ...(srj.buses ?? []).map((b) => b.traceWidth ?? 0), srj.minViaPadDiameter ?? srj.minViaDiameter ?? 0.6)
  const clearance = Math.max(srj.minTraceToPadEdgeClearance ?? 0, srj.minViaEdgeToPadEdgeClearance ?? 0, srj.defaultObstacleMargin ?? 0, 0.15)
  const shrink = widest / 2 + clearance + 1e-3
  const obstacles = srj.obstacles.flatMap((o): SrjObstacle[] => {
    if (!o.isFanoutSourceKeepout) return [o]
    const width = o.width - 2 * shrink
    const height = o.height - 2 * shrink
    return width > 0 && height > 0 ? [{ ...o, width, height }] : []
  })
  return { ...srj, obstacles, traces: srj.traces && renamed }
}

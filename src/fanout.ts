import type { SimpleRouteJsonInput, SrjObstacle, SrjTrace } from "./types"
import type { Pt } from "./geometry"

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

/** An exit's place along a fanout keepout's edge: counter-clockwise round the rectangle, from the point behind it (centre − u). */
function edgeParam(o: SrjObstacle, q: Pt, u: Pt): number {
  const x0 = o.center.x - o.width / 2
  const x1 = o.center.x + o.width / 2
  const y0 = o.center.y - o.height / 2
  const y1 = o.center.y + o.height / 2
  const W = x1 - x0
  const H = y1 - y0
  const P = 2 * (W + H)
  const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))
  const param = (p: Pt) => {
    const d = [Math.abs(p.y - y0), Math.abs(x1 - p.x), Math.abs(y1 - p.y), Math.abs(p.x - x0)]
    const side = d.indexOf(Math.min(...d))
    const x = clamp(p.x, x0, x1)
    const y = clamp(p.y, y0, y1)
    return side === 0 ? x - x0 : side === 1 ? W + (y - y0) : side === 2 ? W + H + (x1 - x) : 2 * W + H + (y1 - y)
  }
  // The point behind the rectangle: where a ray from its centre along −u leaves it.
  const t = Math.min(Math.abs(u.x) > 1e-9 ? W / 2 / Math.abs(u.x) : Infinity, Math.abs(u.y) > 1e-9 ? H / 2 / Math.abs(u.y) : Infinity)
  const back = param({ x: o.center.x - u.x * t, y: o.center.y - u.y * t })
  return (((param(q) - back) % P) + P) % P
}

/**
 * Whether a group of fanout exits would cross on the way into their bundle. The lanes leave in the order
 * the exits sit along the fanout's edge (counter-clockwise from behind the region, which is right to left
 * looking along u); each exit's stub is a straight exit and one jog, so the order across the bundle is the
 * exits' order across u. Where the two differ, exits lie on both sides of the bundle's start in an order
 * a stub can't keep: the pair that crosses is returned. Exits with no keepout nearby aren't checked.
 */
export function crossingExits(obstacles: SrjObstacle[], exits: { key: string; pos: Pt }[], u: Pt): [string, string] | undefined {
  const keepouts = obstacles.filter((o) => o.isFanoutSourceKeepout)
  if (exits.length < 2 || !keepouts.length) return undefined
  const boxDist = (o: SrjObstacle, q: Pt) => Math.hypot(Math.max(0, Math.abs(q.x - o.center.x) - o.width / 2), Math.max(0, Math.abs(q.y - o.center.y) - o.height / 2))
  const region = keepouts.reduce((m, o) => (boxDist(o, exits[0]!.pos) < boxDist(m, exits[0]!.pos) ? o : m))
  // One region per group; exits far from it (another region, or none) leave the check alone.
  const reach = Math.max(region.width, region.height)
  if (exits.some((x) => boxDist(region, x.pos) > Math.min(1, reach / 2))) return undefined
  const n = { x: -u.y, y: u.x }
  const items = exits.map((x) => ({ key: x.key, t: edgeParam(region, x.pos, u), lat: x.pos.x * n.x + x.pos.y * n.y }))
  const byEdge = [...items].sort((a, b) => a.t - b.t)
  const across = [...items].sort((a, b) => (Math.abs(a.lat - b.lat) > 1e-6 ? a.lat - b.lat : a.t - b.t))
  const i = byEdge.findIndex((x, k) => x !== across[k])
  return i < 0 ? undefined : [byEdge[i]!.key, across[i]!.key]
}

/** Where the via of an exit on another layer goes: "exit" (on the exit itself) or "lane" (where its stub joins the lane). */
export type ExitViaPlace = "exit" | "lane"

/**
 * Exits spread out enough for a via each, side by side, take the via on the exit; the whole lane then
 * runs on the bundle's layer. Tighter exits keep their stubs on the exit's layer and change layer where
 * each joins its lane, at the bundle's pitch (stage 1 staggers those vias along the lane where the pitch
 * is under a via and its clearance).
 */
export function exitViaPlace(exits: Pt[], v: { pad: number; viaToVia: number; viaToTrace: number; traceWidth: number }): ExitViaPlace {
  let gap = Infinity
  for (let i = 0; i < exits.length; i++)
    for (let k = i + 1; k < exits.length; k++) gap = Math.min(gap, Math.hypot(exits[i]!.x - exits[k]!.x, exits[i]!.y - exits[k]!.y))
  const need = Math.max(v.pad + v.viaToVia, v.pad / 2 + v.traceWidth / 2 + v.viaToTrace)
  return gap >= need - 1e-9 ? "exit" : "lane"
}

/** The connections whose fanout traces already change layer inside the region (tscircuit placed a via there). */
export function fanoutLayerChanges(srj: SimpleRouteJsonInput, connections: string[]): string[] {
  const names = new Set(connections)
  const out = new Set<string>()
  for (const t of srj.traces ?? [])
    if (t.connection_name && names.has(t.connection_name) && t.connectsTo?.some((id) => id.startsWith("pcb_breakout_point")) && t.route.some((r) => r.route_type === "via"))
      out.add(t.connection_name)
  return [...out]
}

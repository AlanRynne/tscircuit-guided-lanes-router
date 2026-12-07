import { add, dist, dot, mul, perpLeft, type Pt } from "./geometry"
import { boardRules } from "./rules"
import type { SimpleRouteJsonInput, SrjObstacle, SrjTrace } from "./types"

/**
 * PROTOTYPE (two-row pad entry). A connector with two rows of pads at a pitch too tight for a trace between
 * pads: the near row is reached on its own layer, and each far-row lane runs on the other layer under the
 * near row, then comes back up through a via next to its pad:
 *  - "inside":  the vias sit between the two rows (staggered in columns when one column doesn't fit), and a
 *               short stub enters the far pad from its inner end.
 *  - "outside": the lanes pass under both rows and the vias sit behind the far row, where there's room;
 *               the stub enters the far pad from its outer end.
 * `escapeFarRow` rewrites the routing data so the far-row lanes end on their vias (on `under`), and
 * `joinEscapes` adds each via and stub to the routed lane.
 */
export interface DualRowOptions {
  /** The connections that end on the two-row part (a bus's lanes). */
  connections: string[]
  /** Unit vector the lanes travel in as they reach the part. */
  approach: Pt
  strategy: "inside" | "outside"
  /** The layer the pads are on, and the layer the far row's lanes run under the near row. */
  layer: string
  under: string
  width: number
  viaDiameter?: number
  viaHoleDiameter?: number
}

export interface Escape {
  connection: string
  pad: Pt
  via: Pt
  /** Top-layer stub from the via to the pad. */
  stub: Pt[]
}

export interface DualRowPlan {
  srj: SimpleRouteJsonInput
  escapes: Escape[]
  near: string[]
  far: string[]
  columns: number
  via: { pad: number; hole: number }
}

const padHalfAlong = (o: SrjObstacle, u: Pt) => {
  const r = (((o.ccwRotationDegrees ?? 0) % 180) + 180) % 180
  const [w, h] = r === 90 ? [o.height, o.width] : [o.width, o.height]
  return Math.abs(u.x) * (w / 2) + Math.abs(u.y) * (h / 2)
}

export function escapeFarRow(srj: SimpleRouteJsonInput, o: DualRowOptions): DualRowPlan {
  const rules = boardRules(srj)
  const via = { pad: o.viaDiameter ?? rules.viaPadDiameter, hole: o.viaHoleDiameter ?? rules.viaHoleDiameter }
  const u = o.approach
  const n = perpLeft(u)
  // Each lane's end: its pad farthest along the approach.
  const ends = o.connections.map((name) => {
    const conn = srj.connections.find((c) => c.name === name)
    if (!conn) throw new Error(`dual-row: no connection ${name}`)
    const pt = conn.pointsToConnect.reduce((m, q) => (dot(q, u) > dot(m, u) ? q : m))
    const ob = srj.obstacles.find((x) => x.connectedTo.includes(name) && Math.abs(x.center.x - pt.x) < 1e-6 && Math.abs(x.center.y - pt.y) < 1e-6)
    if (!ob) throw new Error(`dual-row: no pad under the end of ${name}`)
    return { name, pt, ob, s: dot(pt, u), t: dot(pt, n), hl: padHalfAlong(ob, u) }
  })
  // Two rows along the approach.
  const sorted = [...ends].sort((a, b) => a.s - b.s)
  let cut = -1
  for (let i = 1; i < sorted.length; i++) if (sorted[i]!.s - sorted[i - 1]!.s > 0.3) cut = i
  if (cut < 0) throw new Error("dual-row: the lanes end on one row")
  const nearRow = sorted.slice(0, cut)
  const farRow = sorted.slice(cut)
  const sNearOuter = Math.max(...nearRow.map((e) => e.s + e.hl))
  const sFarInner = Math.min(...farRow.map((e) => e.s - e.hl))
  const sFarOuter = Math.max(...farRow.map((e) => e.s + e.hl))
  const pitch = Math.min(...farRow.slice(1).map((e, i) => Math.abs(e.t - farRow[i]!.t)).filter((d) => d > 1e-6), Infinity)

  // A lane passes its neighbours' vias at one pitch.
  const pass = pitch - via.pad / 2 - o.width / 2
  if (pass < rules.viaToTrace - 1e-9)
    throw new Error(`dual-row: a ${via.pad} mm via beside a lane at ${pitch} mm pitch leaves ${pass.toFixed(3)} mm, under the ${rules.viaToTrace} mm via clearance`)
  // Columns: vias in one column sit `columns` pitches apart.
  const needVV = Math.max(via.pad + rules.viaToVia, via.hole + rules.viaHoleToViaHole)
  const columns = Math.max(1, Math.ceil(needVV / pitch - 1e-9))
  // Adjacent columns hold neighbouring lanes, one pitch apart laterally.
  const du = columns > 1 ? Math.sqrt(Math.max(0, needVV ** 2 - pitch ** 2)) + 1e-3 : 0
  const first =
    o.strategy === "inside" ? sFarInner - rules.viaToPad - via.pad / 2 : sFarOuter + rules.viaToPad + via.pad / 2
  const step = o.strategy === "inside" ? -du : du
  if (o.strategy === "inside") {
    const last = first + step * (columns - 1)
    const room = last - (sNearOuter + rules.viaToPad + via.pad / 2)
    if (room < -1e-9)
      throw new Error(`dual-row: ${columns} column(s) of ${via.pad} mm vias need ${(first - last + via.pad + 2 * rules.viaToPad).toFixed(2)} mm between the rows; they have ${(sFarInner - sNearOuter).toFixed(2)} mm. Try "outside"`)
  }
  const byT = [...farRow].sort((a, b) => a.t - b.t)
  const escapes: Escape[] = byT.map((e, i) => {
    const sV = first + step * (i % columns)
    const v = add(mul(u, sV), mul(n, e.t))
    return { connection: e.name, pad: { x: e.pt.x, y: e.pt.y }, via: v, stub: [v, { x: e.pt.x, y: e.pt.y }] }
  })
  // The far-row lanes now end on their vias, on the layer under the near row.
  const out: SimpleRouteJsonInput = {
    ...srj,
    connections: srj.connections.map((c) => {
      const esc = escapes.find((x) => x.connection === c.name)
      if (!esc) return c
      return {
        ...c,
        pointsToConnect: c.pointsToConnect.map((q) =>
          dist(q, esc.pad) < 1e-6 ? { x: esc.via.x, y: esc.via.y, layer: o.under, pointId: `${c.name}_escape_via`, exitDirection: mul(u, -1) } : q,
        ),
      }
    }),
  }
  return { srj: out, escapes, near: nearRow.map((e) => e.name), far: farRow.map((e) => e.name), columns, via }
}

/** Append each escape's via and stub to its lane's trace (the trace that ends on the via). */
export function joinEscapes(traces: SrjTrace[], plan: DualRowPlan, o: DualRowOptions): SrjTrace[] {
  return traces.map((t) => {
    const esc = plan.escapes.find((e) => e.connection === t.connection_name)
    if (!esc) return t
    const r = t.route as any[]
    const atStart = dist(r[0], esc.via) < 1e-6
    const atEnd = dist(r[r.length - 1], esc.via) < 1e-6
    if (!atStart && !atEnd) return t
    const tail = [
      { route_type: "via", x: esc.via.x, y: esc.via.y, from_layer: o.under, to_layer: o.layer, via_diameter: plan.via.pad, via_hole_diameter: plan.via.hole },
      ...esc.stub.map((q) => ({ route_type: "wire", x: q.x, y: q.y, width: o.width, layer: o.layer })),
    ]
    if (atEnd) return { ...t, route: [...r, ...tail] }
    const head = [...tail].reverse().map((q) => (q.route_type === "via" ? { ...q, from_layer: o.layer, to_layer: o.under } : q))
    return { ...t, route: [...head, ...r] }
  })
}

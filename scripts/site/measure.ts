import { dir, dist, pointSegDist, turnDeg } from "../../src/geometry"

/** Route-quality numbers measured from circuit JSON, the same way for every router. */
export function measureTraces(traces: any[]) {
  let length = 0
  let top = 0
  let vias = 0
  let bends = 0
  for (const t of traces) {
    const r = t.route as any[]
    for (let i = 0; i < r.length - 1; i++) {
      if (r[i].route_type === "via") vias++
      if (r[i].route_type !== "wire" || r[i + 1].route_type !== "wire" || r[i].layer !== r[i + 1].layer) continue
      const d = dist(r[i], r[i + 1])
      length += d
      if (r[i].layer === "top") top += d
    }
    if (r[r.length - 1]?.route_type === "via") vias++
    const w = r.filter((q) => q.route_type === "wire")
    for (let i = 1; i < w.length - 1; i++) {
      if (dist(w[i - 1], w[i]) < 1e-6 || dist(w[i], w[i + 1]) < 1e-6) continue
      if (Math.abs(turnDeg(dir(w[i - 1], w[i]), dir(w[i], w[i + 1]))) > 1) bends++
    }
  }
  // Grouped: share of length within 1 mm of another of these lines on the same layer.
  const segs = traces.flatMap((t) =>
    (t.route as any[]).flatMap((a, i, r) => {
      const b = r[i + 1]
      return a.route_type === "wire" && b?.route_type === "wire" && a.layer === b.layer ? [{ id: t.source_trace_id, a, b, layer: a.layer }] : []
    }),
  )
  let grouped = 0
  for (const s0 of segs) {
    const L = dist(s0.a, s0.b)
    const n = Math.max(1, Math.ceil(L / 0.5))
    for (let k = 0; k < n; k++) {
      const t = (k + 0.5) / n
      const q = { x: s0.a.x + (s0.b.x - s0.a.x) * t, y: s0.a.y + (s0.b.y - s0.a.y) * t }
      if (segs.some((o) => o.id !== s0.id && o.layer === s0.layer && pointSegDist(q, o.a, o.b) <= 1.0)) grouped += L / n
    }
  }
  return { length, top, vias, bends, grouped }
}

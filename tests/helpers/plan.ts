import { expect } from "bun:test"
import { GuidedLanesError, planBundle, solveGuidedLanes, type BundleConfig, type SimpleRouteJsonInput } from "../../src"
import type { TreePlan } from "../../src"
import { pointSegDist, segSegDist } from "../../src/geometry"

export type P = [number, number]
type Pt = { x: number; y: number }

/** A small board: start pads, one end row per bus at x = 30 (top first), and rectangular obstacles. */
export interface Spec {
  starts: { name: string; at: P; bus?: string }[]
  /** End order (top first), per bus. Default: the order of `starts`. */
  endOrder?: Record<string, string[]>
  /** Where each bus's end row is centred, in y. Default 0. */
  endY?: Record<string, number>
  obstacles?: { at: P; w: number; h: number }[]
}
/** A rigid change of the board's frame: points move by `pt`; `swap` turns pads a quarter turn. */
export interface Frame {
  pt: (p: P) => P
  swap?: boolean
}
export const same: Frame = { pt: (p) => p }
export const mirrorY: Frame = { pt: ([x, y]) => [x, -y] }
export const move = (dx: number, dy: number): Frame => ({ pt: ([x, y]) => [x + dx, y + dy] })
export const rotate90: Frame = { pt: ([x, y]) => [-y, x], swap: true }
export const toPt = (p: P): Pt => ({ x: p[0], y: p[1] })
export const framePath = (path: Pt[], f: Frame): Pt[] => path.map((q) => toPt(f.pt([q.x, q.y])))

export const renderBoard = (s: Spec, f: Frame = same): SimpleRouteJsonInput => {
  const pad = (at: P, name: string | undefined, w = 1.5, h = 0.6, id?: string) => ({
    type: "rect", layers: ["top"], center: toPt(f.pt(at)), width: f.swap ? h : w, height: f.swap ? w : h,
    connectedTo: name ? [name] : [], ...(id ? { circuitJsonMetadata: { pcb_port_id: id } } : {}),
  })
  const obstacles: any[] = (s.obstacles ?? []).map((o) => pad(o.at, undefined, o.w, o.h))
  const buses = [...new Set(s.starts.map((x) => x.bus ?? "BUS"))]
  const connections = s.starts.map((st) => {
    const bus = st.bus ?? "BUS"
    const order = s.endOrder?.[bus] ?? s.starts.filter((x) => (x.bus ?? "BUS") === bus).map((x) => x.name)
    const end: P = [30, (s.endY?.[bus] ?? 0) + ((order.length - 1) / 2 - order.indexOf(st.name)) * 1.27]
    obstacles.push(pad(st.at, st.name, 1.5, 0.6, `${st.name}_a`), pad(end, st.name, 1.5, 0.6, `${st.name}_b`))
    const [a, b] = [toPt(f.pt(st.at)), toPt(f.pt(end))]
    return { name: st.name, pointsToConnect: [{ ...a, layer: "top", pcb_port_id: `${st.name}_a` }, { ...b, layer: "top", pcb_port_id: `${st.name}_b` }] }
  })
  const corners = ([[-40, -30], [40, 30]] as P[]).map((c) => f.pt(c))
  return {
    layerCount: 2, minTraceWidth: 0.15, minTraceToPadEdgeClearance: 0.15, obstacles, connections,
    bounds: { minX: Math.min(...corners.map((c) => c[0])), maxX: Math.max(...corners.map((c) => c[0])), minY: Math.min(...corners.map((c) => c[1])), maxY: Math.max(...corners.map((c) => c[1])) },
    buses: buses.map((id) => ({ busId: id, name: id, connectionNames: s.starts.filter((x) => (x.bus ?? "BUS") === id).map((x) => x.name), traceWidth: 0.2 })),
  } as SimpleRouteJsonInput
}

export const codeOf = (fn: () => unknown) => {
  try {
    fn()
  } catch (e) {
    if (!(e instanceof GuidedLanesError)) throw e
    return e.code
  }
  return "no error"
}

/** The closest two different lines' copper comes on one layer, edge to edge (lane swaps cross on another layer). */
export const minGap = (traces: any[]) => {
  let best = Infinity
  const segs = traces.flatMap((t) =>
    (t.route as any[]).slice(1).flatMap((b, i) => {
      const a = t.route[i]
      if (a.route_type === "via" || b.route_type === "via" || (a.layer ?? "top") !== (b.layer ?? "top")) return []
      return [{ n: t.connection_name, a, b, w: b.width ?? 0.2, layer: b.layer ?? "top" }]
    }),
  )
  for (const s of segs) for (const o of segs) if (s.n < o.n && s.layer === o.layer) best = Math.min(best, segSegDist(s.a, s.b, o.a, o.b) - (s.w + o.w) / 2)
  return best
}

/** The closest any trace's copper comes to a rectangular obstacle, edge to edge (negative: inside it). */
export const gapToRect = (traces: any[], at: P, w: number, h: number) => {
  const [x0, x1, y0, y1] = [at[0] - w / 2, at[0] + w / 2, at[1] - h / 2, at[1] + h / 2]
  const edges = [[x0, y0, x1, y0], [x1, y0, x1, y1], [x1, y1, x0, y1], [x0, y1, x0, y0]].map(([a, b, c, d]) => [{ x: a!, y: b! }, { x: c!, y: d! }] as const)
  let best = Infinity
  for (const t of traces)
    for (const [i, b] of (t.route as any[]).entries()) {
      if (i === 0) continue
      const a = t.route[i - 1]
      const inside = [a, b].some((q) => q.x > x0 && q.x < x1 && q.y > y0 && q.y < y1)
      for (const [p, q] of edges) best = Math.min(best, (inside ? -1 : 1) * (segSegDist(a, b, p, q) - (b.width ?? 0.2) / 2))
    }
  return best
}

/** Every branch ends on the tree, reaching the trunk through its parents with no cycle; every tap is on it. */
export const checkTree = (plan: Pick<TreePlan, "path" | "branches" | "tapPoints">) => {
  const lines = [plan.path, ...plan.branches]
  const on = (q: Pt, l: Pt[]) => l.some((a, i) => i > 0 && pointSegDist(q, l[i - 1]!, a) < 1e-6)
  const parentOf = (i: number) => lines.findIndex((l, j) => j !== i && on(lines[i]!.at(-1)!, l))
  for (let i = 1; i < lines.length; i++) {
    let at = i
    for (let hops = 0; at !== 0; hops++) {
      expect(hops).toBeLessThan(lines.length) // no cycle
      at = parentOf(at)
      expect(at).toBeGreaterThanOrEqual(0) // a branch ends on the tree
    }
  }
  for (const tap of Object.values(plan.tapPoints)) expect(lines.some((l) => on(tap, l))).toBe(true)
}

/**
 * Plan with the pins as wired and route: the tree is a tree, the predicted order is the pads' order,
 * stage 1 succeeds with every line routed, and no two lines' copper come closer than the clearance.
 */
export const checkPlan = (srj: SimpleRouteJsonInput, cfg: BundleConfig) => {
  const plan = planBundle(srj, cfg)
  checkTree(plan)
  expect(plan.order).toEqual(plan.slots!)
  const { traces } = solveGuidedLanes(srj, { bundles: [cfg] })
  expect(traces.length).toBe(srj.connections.length)
  expect(minGap(traces)).toBeGreaterThan(0.15 - 1e-6)
  return { plan, traces }
}

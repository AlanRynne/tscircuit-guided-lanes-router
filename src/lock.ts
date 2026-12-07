import { GuidedLanesError } from "./errors"
import { segShapeDist, type Pt } from "./geometry"
import { netMatcher, resolveBundle, type CopperSeg, type RoutedBundle } from "./bundle"
import { clearanceViolations, type RouteContext } from "./router"
import { obstacleShapeOf } from "./spatial"
import type { BundleConfig, BundleReport, LockedBundle, LockedPad, SimpleRouteJsonInput, SrjObstacle } from "./types"

/**
 * Locked routes (Phase 4 S). A routed bundle's result is stored in its report (`report.bundles[i].locked`), a
 * plain JSON object; passed back as the bundle's `lock`, it is replayed unchanged: the same traces, byte for
 * byte, with no planning, relaxing or tuning. A lock only replays on the pads it was routed between: a pad the
 * route ends on or touches that has moved, changed size or gone is LOCK_PAD_MOVED, naming the pad. Everything
 * else on the board may change, so the replayed copper is checked against the board as stage 1 checks its own
 * (pads, holes, the board edge, earlier phases' traces and earlier bundles); a clash fails as stage 1 would.
 */

export const LOCK_VERSION = 1

/** Pads and points move by less than this and still count as where they were (mm). */
const SAME = 1e-6

/** Deep copy through JSON: what is stored is exactly what a JSON round trip gives back. */
const json = <T>(v: T): T => JSON.parse(JSON.stringify(v))

const fmt = (p: Pt) => `(${p.x.toFixed(3)}, ${p.y.toFixed(3)})`

/** The id an obstacle (a pad) is stored and found by. */
const padId = (o: SrjObstacle) => {
  const m = o.circuitJsonMetadata
  return m?.pcb_port_id ?? m?.pcb_smtpad_id ?? m?.pcb_plated_hole_id ?? o.obstacleId
}

/** How a pad is named in an error: its part and port when tscircuit sends them, else its id. */
const padName = (o: SrjObstacle | LockedPad) => {
  const m = "circuitJsonMetadata" in o ? o.circuitJsonMetadata : undefined
  const id = "id" in o ? o.id : padId(o as SrjObstacle)
  const part = m?.source_component_name ?? ("part" in o ? o.part : undefined)
  const port = m?.source_port_name ?? ("port" in o ? o.port : undefined)
  return part && port ? `${part}.${port} (${id})` : String(id)
}

/** The pads a bundle's copper touches on its own nets: what a lock depends on. */
function touchedPads(srj: SimpleRouteJsonInput, routed: RoutedBundle): LockedPad[] {
  const sameNet = netMatcher(srj)
  const conns = [...new Set(routed.copper.map((c) => c.connection))]
  const out: LockedPad[] = []
  for (const o of srj.obstacles) {
    if (o.isCopperPour) continue
    const id = padId(o)
    if (id === undefined) continue
    if (!o.connectedTo.some((n) => conns.some((c) => sameNet(n, c)))) continue
    const shape = obstacleShapeOf(o)
    const touches = routed.copper.some((c) => (o.layers.includes(c.layer) || c.role === "via") && segShapeDist(c.a, c.b, shape) <= c.width / 2 + SAME)
    if (!touches) continue
    const m = o.circuitJsonMetadata
    out.push({
      id,
      center: { x: o.center.x, y: o.center.y },
      width: o.width,
      height: o.height,
      ...(o.ccwRotationDegrees ? { rotation: o.ccwRotationDegrees } : {}),
      layers: [...o.layers],
      ...(m?.source_component_name ? { part: m.source_component_name } : {}),
      ...(m?.source_port_name ? { port: m.source_port_name } : {}),
    })
  }
  return out
}

/** The lock blob for a routed bundle (stored as `report.locked`). */
export function lockOf(srj: SimpleRouteJsonInput, cfg: BundleConfig, index: number, routed: RoutedBundle): LockedBundle {
  const rb = resolveBundle(srj, cfg, index)
  const { locked: _l, relax: _r, fit: _f, fromLock: _k, ...report } = routed.report
  return json({
    version: LOCK_VERSION,
    bundle: rb.label,
    connections: rb.connections.map((c) => ({ name: c.name, points: c.pointsToConnect.map((p) => ({ x: p.x, y: p.y, layer: p.layer })) })),
    pads: touchedPads(srj, routed),
    traces: routed.traces,
    copper: routed.copper,
    centerline: routed.centerline,
    report,
  } satisfies LockedBundle)
}

/** Read a `lock` (the object, or its JSON text) and check its shape. */
export function readLock(lock: unknown, label: string): LockedBundle {
  const stale = (why: string): never => {
    throw new GuidedLanesError("LOCK_STALE", label, why)
  }
  let v = lock
  if (typeof v === "string") {
    try {
      v = JSON.parse(v)
    } catch (e) {
      stale(`the lock isn't valid JSON (${(e as Error).message})`)
    }
  }
  const l = v as Partial<LockedBundle> | null
  if (!l || typeof l !== "object") return stale("the lock must be the object a report gave as `locked`, or its JSON text")
  if (l.version !== LOCK_VERSION) stale(`the lock is version ${String(l.version)}; this router reads version ${LOCK_VERSION}`)
  for (const k of ["connections", "pads", "traces", "copper", "centerline"] as const) if (!Array.isArray(l[k])) stale(`the lock has no ${k} list`)
  if (!l.report || typeof l.report !== "object") stale("the lock has no report")
  return l as LockedBundle
}

/**
 * Replay a locked bundle: the stored route, unchanged, once its pads are where they were and its copper is
 * still clear of everything else on the board.
 */
export function replayLock(ctx: RouteContext, cfg: BundleConfig, index: number): RoutedBundle {
  const { srj } = ctx
  const rb = resolveBundle(srj, cfg, index)
  const lock = readLock(cfg.lock, rb.label)
  const moved = (detail: string, at?: string): never => {
    throw new GuidedLanesError("LOCK_PAD_MOVED", rb.label, detail, at)
  }
  if (lock.bundle !== rb.label) throw new GuidedLanesError("LOCK_STALE", rb.label, `the lock was stored for bundle "${lock.bundle}"`)
  // The same connections, in any order.
  const have = new Map(rb.connections.map((c) => [c.name, c]))
  const want = lock.connections.map((c) => c.name)
  const gone = want.filter((n) => !have.has(n))
  const added = rb.connections.map((c) => c.name).filter((n) => !want.includes(n))
  if (gone.length || added.length)
    throw new GuidedLanesError(
      "LOCK_STALE",
      rb.label,
      `the bundle's connections changed since the lock was stored${gone.length ? `; gone: ${gone.join(", ")}` : ""}${added.length ? `; new: ${added.join(", ")}` : ""}`,
    )
  // Every point each connection joins, where it was.
  for (const c of lock.connections) {
    const now = have.get(c.name)!.pointsToConnect
    if (now.length !== c.points.length) moved(`connection ${c.name} joins ${now.length} point(s) now, ${c.points.length} when locked`, c.name)
    c.points.forEach((p, i) => {
      const q = now[i]!
      if (Math.hypot(q.x - p.x, q.y - p.y) > SAME || q.layer !== p.layer)
        moved(`a pad of ${c.name} moved from ${fmt(p)} on ${p.layer} to ${fmt(q)} on ${q.layer}${q.port_selector ? ` (${q.port_selector})` : ""}`, fmt(q))
    })
  }
  // Every pad the route touches, where it was and as large.
  const byId = new Map<string, SrjObstacle>()
  for (const o of srj.obstacles) {
    const id = padId(o)
    if (id !== undefined && !byId.has(id)) byId.set(id, o)
  }
  for (const p of lock.pads) {
    const o = byId.get(p.id)
    if (!o) moved(`pad ${padName(p)} at ${fmt(p.center)} is gone`, fmt(p.center))
    const d = Math.hypot(o!.center.x - p.center.x, o!.center.y - p.center.y)
    if (d > SAME) moved(`pad ${padName(o!)} moved ${d.toFixed(3)} mm, from ${fmt(p.center)} to ${fmt(o!.center)}`, fmt(o!.center))
    if (Math.abs(o!.width - p.width) > SAME || Math.abs(o!.height - p.height) > SAME || Math.abs((o!.ccwRotationDegrees ?? 0) - (p.rotation ?? 0)) > SAME)
      moved(`pad ${padName(o!)} changed size or rotation (${p.width}×${p.height} mm when locked, ${o!.width}×${o!.height} mm now)`, fmt(o!.center))
    if (p.layers.join() !== o!.layers.join()) moved(`pad ${padName(o!)} moved to ${o!.layers.join("/")} from ${p.layers.join("/")}`, fmt(o!.center))
  }
  // Rechecked against the board: what changed around the route may now clash with it.
  const copper = json(lock.copper) as CopperSeg[]
  const found = clearanceViolations(ctx, rb, copper, [])
  if (found.length) {
    const first = found[0]!
    throw Object.assign(new GuidedLanesError(first.code, rb.label, `the locked route no longer fits the board: ${first.message.replace(/^[A-Z_]+ in bundle "[^"]*"(?: at [^:]*)?: /, "").replace(/\. Fix: .*$/, "")}`, first.at), { also: found })
  }
  const report: BundleReport = { ...json(lock.report), locked: lock, fromLock: true }
  return { traces: json(lock.traces), copper, report, centerline: json(lock.centerline) }
}

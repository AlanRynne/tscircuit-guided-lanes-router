/**
 * The guided render's report fields for the bench (via rows, match groups, impedance), read from the router's
 * report. Kept apart from worker.tsx so that only the guided render's cache key hashes it: editing these doesn't
 * re-run tscircuit's default router (scripts/site/jobs.ts).
 */
import type { BundleConfig, GuidedLanesReport } from "../../src"

type LayerPt = { layer?: string }
/** Layer changes along a guide: vertices that name a layer other than the one in force (Phase 3 contract). */
const changesAlong = (pts: LayerPt[] | undefined, start: string) => {
  let cur = pts?.[0]?.layer ?? start
  let n = 0
  for (const p of pts?.slice(1) ?? []) if (p.layer && p.layer !== cur) (n++, (cur = p.layer))
  return n
}
/**
 * Gate 3's Vias measure, per bundle: the layer changes on its guide (the planner's tree when it found one,
 * else the drawn path and branches) and the via rows the router reported for it (Phase 3 H's `viaRows`).
 */
export function viaRowsOf(b: GuidedLanesReport["bundles"][number], bundles: BundleConfig[]) {
  const cfg = bundles.find((c) => (c.bus ?? c.pair) === b.bundle || `pair ${c.pair}` === b.bundle) ?? (bundles.length === 1 ? bundles[0] : undefined)
  const guide: { path?: LayerPt[]; branches?: LayerPt[][] } = b.tree ?? cfg ?? {}
  const start = (guide.path?.[0] as LayerPt | undefined)?.layer ?? b.layer
  const layerChanges = changesAlong(guide.path, b.layer) + (guide.branches ?? []).reduce((a, br) => a + changesAlong(br, start), 0)
  const rows = (b as { viaRows?: unknown[] }).viaRows
  return { bundle: b.bundle, layerChanges, viaRows: Array.isArray(rows) ? rows.length : 0 }
}
/**
 * Gate 4's match-group status: Phase 4 N's `report.matchGroups` (members, target, spread, tolerance, pass), read
 * from the report or from each bundle's. Undefined while the report has none (before N merges).
 */
export function matchGroupsOf(r: GuidedLanesReport) {
  // Phase 4 N's report.matchGroups, as bench rows: member names, and a single target length when both bounds are set.
  return r.matchGroups?.map((g) => ({
    name: g.bundle,
    members: g.members.map((m) => m.connection),
    ...(g.target?.min !== undefined && g.target?.max !== undefined ? { target: (g.target.min + g.target.max) / 2 } : {}),
    spread: g.spread,
    tolerance: g.tolerance ?? 0,
    pass: g.pass,
    ...(g.unmeasured?.length ? { unmeasured: g.unmeasured.length } : {}),
  }))
}

/** Length-weighted width of a connection's copper on each layer, from the routed traces (mm). */
function copperWidths(cj: any[], connection: string): Record<string, number> {
  const by: Record<string, Map<number, number>> = {}
  for (const t of cj) {
    if (t.type !== "pcb_trace" || (t.source_trace_id !== connection && t.connection_name !== connection)) continue
    const pts = t.route ?? []
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]
      const b = pts[i]
      if (a.route_type !== "wire" || b.route_type !== "wire" || a.layer !== b.layer) continue
      const m = (by[a.layer] ??= new Map())
      const w = Math.round(a.width * 1e4) / 1e4
      m.set(w, (m.get(w) ?? 0) + Math.hypot(b.x - a.x, b.y - a.y))
    }
  }
  return Object.fromEntries(Object.entries(by).map(([layer, m]) => [layer, [...m].sort((x, y) => y[1] - x[1])[0]![0]]))
}

/**
 * Gate 4's impedance check, per lane with a target: the target as declared, the width on each layer it runs
 * on (measured from the copper) and the gap (pairs), O's per-lane report where it gives one, and O's solve
 * for that layer (`solveImpedance` from src/impedance.ts, loaded only once it exists; until then `solved` is absent).
 */
export async function impedanceOf(r: GuidedLanesReport, cj: any[], s: any) {
  const targeted = r.bundles.filter((b) => b.rules.targetImpedance !== undefined)
  if (!targeted.length) return undefined
  let solve: ((input: any, rules: any) => any) | undefined
  try {
    const mod = "../../src/impedance"
    solve = (await import(mod)).solveImpedance
  } catch {}
  const { boardRules } = await import("../../src")
  const rules = s ? boardRules(s) : undefined
  return targeted.flatMap((b) =>
    b.lanes.map((l: any) => {
      const kind = b.kind === "pair" ? "differential" : "single"
      const widths = copperWidths(cj, l.connection)
      const target = parseImpedance(b.rules.targetImpedance!)
      const layers = Object.entries(widths).map(([layer, width]) => {
        let solved: any
        if (solve && target && r.stackup && rules) {
          try {
            let x = solve({ target: target.nominal, kind, layer, stackup: r.stackup }, rules)
            // The board's minimum trace width binds the solve too: a pair whose width at gap = width comes out
            // under it takes the minimum width and the gap that gives the target there (as src/router.ts does).
            const minW = s?.minTraceWidth
            if (kind === "differential" && minW !== undefined && x.width < minW - 1e-9) x = solve({ target: target.nominal, kind, layer, stackup: r.stackup, width: minW }, rules)
            solved = { width: x.width, gap: x.gap, z0: x.z0, zdiff: x.zdiff, model: x.model, accuracy: x.accuracy }
          } catch (e: any) {
            solved = { error: String(e?.message ?? e).slice(0, 200) }
          }
        }
        return { layer, width, gap: kind === "differential" ? (l.gap ?? b.pitch - width) : undefined, solved }
      })
      const st = cj.find((e) => e.type === "source_trace" && e.source_trace_id === l.connection)
      return {
        bundle: b.bundle,
        connection: l.connection,
        name: st?.display_name ?? st?.name ?? l.connection,
        kind,
        target: b.rules.targetImpedance,
        parsed: target,
        reported: l.z0 !== undefined || l.zdiff !== undefined ? { width: l.width, gap: l.gap, z0: l.z0, zdiff: l.zdiff, model: l.model } : undefined,
        layers,
      }
    }),
  )
}

/** An impedance target as tscircuit takes it: 50, "50ohm", "90±9ohm", "100Ω" (nominal, min and max in ohms). */
function parseImpedance(v: number | string): { nominal: number; min: number; max: number } | undefined {
  if (typeof v === "number") return { nominal: v, min: v, max: v }
  const m = /^\s*([\d.]+)\s*(?:(?:±|\+-|\+\/-)\s*([\d.]+)\s*(%)?)?\s*(?:ohms?|Ω)?\s*$/i.exec(v)
  if (!m) return undefined
  const nominal = Number(m[1])
  const tol = m[2] === undefined ? 0 : m[3] ? (nominal * Number(m[2])) / 100 : Number(m[2])
  return { nominal, min: nominal - tol, max: nominal + tol }
}

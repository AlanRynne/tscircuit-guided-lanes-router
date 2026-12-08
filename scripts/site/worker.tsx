/**
 * One render for the site: a fixture or mixer board, routed one way. Run in its own process so the
 * build can kill it on a timeout (tscircuit's default router has no way to cancel).
 *
 *   bun scripts/site/worker.tsx <fixture|mixer> <id> <unrouted|guided|default> <out prefix> [lines.json]
 *
 * Writes <prefix>.svg and <prefix>.json. `unrouted` renders the board with the lane phase left
 * empty, draws the drawn guides (the reference tree) on top, and records which connections the
 * phase carries; the other two take that list.
 */
import React from "react"
import { RootCircuit } from "@tscircuit/core"
import { runAllRoutingChecks } from "@tscircuit/checks"
import { allFixtures } from "../../examples/fixtures"
import { extraFixtures } from "./extra"
import { noRouting } from "../../examples/lib"
import { guidedLanes } from "../../src"
import type { BundleConfig, GuidedLanesAlgorithm, GuidedLanesConfig, GuidedLanesReport } from "../../src"
import { writePcbSnapshot } from "../../tests/fixtures/snapshot"
import { measureTraces } from "./measure"
import { readFileSync, writeFileSync } from "node:fs"

const [kind, id, variant, prefix, linesFile] = process.argv.slice(2) as [string, string, string, string, string?]

process.on("uncaughtException", (e: any) => {
  writeFileSync(`${prefix}.json`, JSON.stringify({ id, variant, fatal: String(e?.message ?? e).slice(0, 600) }))
  process.exit(1)
})

let bundles: BundleConfig[] = []
let options: Omit<GuidedLanesConfig, "bundles"> = {}
/** The guided phase, once made: a fixture's <GuidedBus>/<GuidedPair> declare to it. */
let guided: GuidedLanesAlgorithm | undefined
let makeBoard: (phases: any) => any
let phasesFor: (algo: (i: number, bundles: BundleConfig[]) => any) => any

if (kind === "fixture") {
  const f = [...allFixtures, ...extraFixtures].find((x) => x.id === id)!
  bundles = f.bundles
  options = f.options ?? {}
  makeBoard = (phases) => f.board(phases, guided)
  phasesFor = (algo) => algo(1, f.bundles)
} else {
  const { problems } = await import("../../mixer/problems")
  const P = problems[id]!
  makeBoard = P.board
  phasesFor = (algo) => P.phases((i, b) => algo(i, b))
}

let report: GuidedLanesReport | undefined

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
function viaRowsOf(b: GuidedLanesReport["bundles"][number]) {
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
function matchGroupsOf(r: GuidedLanesReport) {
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
async function impedanceOf(r: GuidedLanesReport, cj: any[], s: any) {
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

let srj: any
/** Time inside our routing phases alone (start to complete), apart from the rest of tscircuit's render. */
let routerMs = 0
const capture = (fn: (s: any) => Promise<any>) => async (s: any) => {
  srj ??= s
  const r: any = await fn(s)
  if (r && typeof r.start === "function" && typeof r.on === "function") {
    let t0 = 0
    const start = r.start.bind(r)
    r.start = () => ((t0 = performance.now()), start())
    const stop = () => (routerMs += performance.now() - t0)
    r.on("complete", stop)
    r.on("error", stop)
  }
  return r
}
const phase = (i: number, b: BundleConfig[]) => {
  if (kind === "mixer") bundles = b
  const props: any = { name: `lanes${i}`, phaseIndex: i }
  if (variant === "unrouted") props.algorithmFn = capture(noRouting)
  else if (variant === "guided") props.algorithmFn = capture((guided = guidedLanes({ ...options, bundles: b, onReport: (r) => (report = r), circuit: c })))
  return <autoroutingphase key={i} {...props} />
}

const t0 = performance.now()
const c = new RootCircuit()
// The schematic has no effect on the PCB and is most of the render on some boards (CROSS-2L: 26 of 27 s).
c.schematicDisabled = true
c.add(makeBoard(phasesFor(phase)))
let crashed = ""
await c.renderUntilSettled().catch((e: any) => (crashed = String(e?.message ?? e)))
const ms = Math.round(performance.now() - t0)
const cj = c.getCircuitJson() as any[]

const out: any = { id, variant, ms, ...(variant === "guided" ? { routerMs: Math.round(routerMs) } : {}) }
if (variant === "unrouted") {
  out.lines = (srj?.connections ?? []).map((x: any) => x.source_trace_id ?? x.name)
  // The reference tree: the drawn path (trunk) and branches, as the designer gave them.
  const notes: any[] = []
  let k = 0
  const poly = (pts: any[], w: number) =>
    pts.slice(1).forEach((b, i) =>
      notes.push({ type: "pcb_note_line", pcb_note_line_id: `ref_${k++}`, x1: pts[i].x, y1: pts[i].y, x2: b.x, y2: b.y, stroke_width: w, color: "#ffd400" }),
    )
  const guides: any[] = []
  for (const b of bundles) {
    if (b.path) {
      poly(b.path, 0.5)
      guides.push({ path: b.path, branches: b.branches ?? [] })
    }
    for (const br of b.branches ?? []) poly(br, 0.35)
  }
  out.guides = guides
  out.bundles = JSON.parse(JSON.stringify(bundles))
  writePcbSnapshot([...cj, ...notes], `${prefix}.svg`)
} else {
  const wanted: string[] = JSON.parse(readFileSync(linesFile!, "utf8")).lines
  const traces = cj.filter((e) => e.type === "pcb_trace" && wanted.includes(e.source_trace_id))
  const m = measureTraces(traces)
  const errors = cj.filter((e) => String(e.type).endsWith("_error"))
  const checks = ((await runAllRoutingChecks(cj as any)) as any[]).filter((e) => !/not connected/i.test(String(e.message)))
  // tscircuit's style warning for runs over 5 mm off the 45° grid is a warning, not a DRC error: any-angle
  // routes (geometry: "any-angle") raise it by design. Counted on its own.
  const drc = checks.filter((e) => e.type !== "pcb_trace_style_warning")
  const styleWarnings = checks.length - drc.length
  const routed = new Set(traces.map((t) => t.source_trace_id)).size
  Object.assign(out, {
    routed,
    total: wanted.length,
    length: m.length,
    top: m.top,
    vias: m.vias,
    bends: m.bends,
    grouped: m.length ? m.grouped / m.length : 0,
    drc: drc.length,
    styleWarnings,
    drcSample: drc.slice(0, 2).map((e) => String(e.message).slice(0, 160)),
    errors: errors.length + (crashed ? 1 : 0),
    errorMessages: [...(crashed ? [crashed] : []), ...errors.map((e) => String(e.message))].slice(0, 3).map((s) => s.slice(0, 600)),
  })
  if (report) {
    const bs = report.bundles
    const lanes = bs.flatMap((b) => b.lanes)
    out.report = {
      totalLength: bs.reduce((a, b) => a + b.totalLength, 0),
      bends: bs.reduce((a, b) => a + b.bends, 0),
      detourMax: Math.max(...lanes.map((l) => l.detour)),
      detourMean: lanes.reduce((a, l) => a + l.detour, 0) / Math.max(1, lanes.length),
      groupedMean: lanes.reduce((a, l) => a + l.grouped, 0) / Math.max(1, lanes.length),
      skew: Math.max(...bs.map((b) => b.skew)),
      pathSkew: Math.max(...bs.map((b) => b.pathSkew)),
      localSkew: Math.max(...bs.map((b) => b.localSkew)),
      bumps: bs.reduce((a, b) => a + b.bumps, 0),
      pitch: bs[0]?.pitch,
      layer: bs[0]?.layer,
      warnings: bs.flatMap((b) => b.warnings).slice(0, 3),
      hasTree: bs.some((b) => !!b.tree),
      viaRows: bs.map((b) => viaRowsOf(b)),
      matchGroups: matchGroupsOf(report),
      // Phase 4 N: any tuning zone.
      zones: bs.flatMap((b) => (b.tuning?.zone ? [{ bundle: b.bundle, length: b.tuning.zone.length, width: b.tuning.zone.width, lanes: b.tuning.zone.lanes.length }] : [])),
      impedance: await impedanceOf(report, cj, srj),
    }
  }
  writePcbSnapshot(cj, `${prefix}.svg`)
}
writeFileSync(`${prefix}.json`, JSON.stringify(out))
process.exit(0)

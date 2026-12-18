/**
 * One render for the designer benchmark, in its own process so the runner can kill it on a timeout (tscircuit's
 * default router can't be cancelled).
 *
 *   bun bench/designer/worker.tsx <case id> <variant> <out prefix> [bundles.json]
 *
 * Variants:
 *   guided         our phase on the staged buses, every other net left unrouted
 *   default        the default autorouter on the same buses (a phase with no algorithmFn), the rest unrouted
 *   buslanes       tscircuit's own bus-lanes solver on the same buses (a phase with autorouter="bus-lanes"), the rest unrouted
 *   whole-default  the default autorouter on the whole board (hand-off baseline)
 *   whole-guided   our phase first, then the default autorouter on the rest (hand-off)
 *
 * Writes <prefix>.json (measurements) and <prefix>.cj.json (circuit JSON, for pictures).
 */
import { RootCircuit } from "@tscircuit/core"
import { runAllRoutingChecks } from "@tscircuit/checks"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { cloneElement, type ReactElement } from "react"
import { allFixtures as fixtureList } from "../../examples/fixtures"
import { crossHoleFixture } from "../../examples/cross"

const allFixtures = [...fixtureList, crossHoleFixture]
import { GuidedBus, guidedLanes, lanesFileOf, type BundleInput, type GuidedLanesAlgorithm, type GuidedLanesReport } from "../../src"
import { REPORT, type ReportHook } from "../../src/capture"
import type { PhaseReport } from "../../src/lanes-file"
import { measureTraces } from "../../scripts/site/measure"
import { CASES, type BoardCase } from "./cases"
import { DATA } from "./fetch"
import { srj13Board } from "./srj13"
import { stageBoard, tracesOf } from "./stage"

const [caseId, variant, prefix, bundlesFile] = process.argv.slice(2) as [string, string, string, string?]
process.on("uncaughtException", (e: any) => {
  writeFileSync(`${prefix}.json`, JSON.stringify({ id: caseId, variant, fatal: String(e?.message ?? e).slice(0, 600) }))
  process.exit(1)
})

const bc = CASES.find((c) => c.id === caseId)
if (!bc) throw new Error(`no case ${caseId}`)
const guidesAll = JSON.parse(readFileSync(join(import.meta.dir, "guides.json"), "utf8")) as Record<string, BundleInput[]>
const fixture = bc.source.kind === "fixture" ? allFixtures.find((f) => f.id === (bc.source as any).id) : undefined
const extra = bc.source.kind === "fixture" ? (bc.source.extraBuses ?? []) : []
// Buses without written guides (fixture extras, srj13 cases not in guides.json) start from path "auto".
const autoBuses: { name: string }[] = bc.source.kind === "srj13" ? bc.source.buses : extra
const bundles: BundleInput[] = bundlesFile
  ? JSON.parse(readFileSync(bundlesFile, "utf8"))
  : (guidesAll[bc.id] ?? [...(fixture?.bundles ?? []), ...autoBuses.map((b) => ({ bus: b.name, path: "auto" as const, maxUncoupled: "15mm" }))])

let report: GuidedLanesReport | undefined
// Every phase report, also from a phase that failed as a whole (onReport isn't called then): the lanes file.
const reports: PhaseReport[] = []
;(globalThis as { [REPORT]?: ReportHook })[REPORT] = (r, config) => void reports.push({ ...(config.name ? { phase: config.name } : {}), report: r })
let routerMs = 0
const timed = (fn: (s: any) => Promise<any>) => async (s: any) => {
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

const c = new RootCircuit()
c.schematicDisabled = true
// The datasets' placements break core's placement checks in places (srj12: the HDMI connector overhangs the board
// edge by design), and a placement error stops all routing. Routing DRC stays on.
if (bc.source.kind !== "fixture") (c as any).setPlatform?.({ placementDrcChecksDisabled: true })
const ours = variant === "guided" || variant === "whole-guided"
let guided: GuidedLanesAlgorithm | undefined
if (ours) // GL_OPTIONS: extra guidedLanes options as JSON, e.g. {"unguided":"pass"} to time one bus alone on a board.
  guided = guidedLanes({
    ...(fixture?.options ?? {}),
    ...JSON.parse(process.env.GL_OPTIONS ?? "{}"),
    // GL_SAVED=<file>: saved routes by bus (a lanes file's `buses`), so locked buses replay their copper.
    ...(process.env.GL_SAVED ? { saved: JSON.parse(readFileSync(process.env.GL_SAVED, "utf8")) } : {}),
    bundles, onReport: (r) => (report = r), ...(fixture?.withCircuit ? { circuit: c } : {}) })
const phase: ReactElement | undefined =
  variant === "whole-default" ? undefined : ours ? <autoroutingphase name="lanes" phaseIndex={1} algorithmFn={timed(guided!)} {...(process.env.FREEZE ? { autorouter: "bus-lanes" } : {})} /> : variant === "buslanes" ? <autoroutingphase name="lanes" phaseIndex={1} autorouter="bus-lanes" /> : <autoroutingphase name="lanes" phaseIndex={1} />
const routeRest = variant.startsWith("whole")

async function boardOf(b: BoardCase): Promise<ReactElement> {
  const s = b.source
  if (s.kind === "fixture") {
    const el = fixture!.board(phase ?? <></>, guided)
    if (!extra.length) return el
    // Extra buses on a fixture board: tscircuit <bus>es over traces the board already names (GuidedBus when ours).
    const B: any = guided ? GuidedBus : "bus"
    const add = extra.map((b) => <B key={`x-${b.name}`} {...(guided ? { phase: guided } : {})} name={b.name} routingPhaseIndex={1} connections={b.connections} />)
    return cloneElement(el, {}, (el.props as any).children, ...add)
  }
  // NEAR_BUS=<bus>: the hand-off on one bus's neighbourhood (that bus staged, the rest of its two parts' traces
  // for the default router), so a whole-* run takes minutes, not hours.
  const near = process.env.NEAR_BUS
  // BUSES=A,B: stage only these buses (e.g. one bus per bus-lanes run, which is slow on many).
  const only = process.env.BUSES?.split(",")
  if (s.kind === "srj13")
    return srj13Board(s.id, s.buses.filter((b) => (!near || b.name === near) && (!only || only.includes(b.name))), phase, routeRest && near ? "near" : routeRest, guided)
  const mod = await import(join(DATA, "srj12/circuits", s.sample, `${s.sample}.circuit.tsx`))
  const el = mod.default() as ReactElement
  return stageBoard(el, [{ name: "BUS", lines: tracesOf(el), pcbTraceSpacing: s.pcbTraceSpacing }], phase, routeRest, guided)
}

const t0 = performance.now()
c.add(await boardOf(bc))
let crashed = ""
await c.renderUntilSettled().catch((e: any) => (crashed = String(e?.message ?? e)))
const ms = Math.round(performance.now() - t0)
const cj = c.getCircuitJson() as any[]
writeFileSync(`${prefix}.cj.json`, JSON.stringify(cj))

const traces = cj.filter((e) => e.type === "pcb_trace")
const checks = ((await runAllRoutingChecks(cj as any)) as any[]).filter((e) => !/not connected/i.test(String(e.message)))
const drcAll = checks.filter((e) => e.type !== "pcb_trace_style_warning")
const errors = cj.filter((e) => String(e.type).endsWith("_error"))

/** The staged groups: tscircuit's own <bus> and pair records, with their source traces. */
const groups: { name: string; ids: string[] }[] = [
  ...cj.filter((e) => e.type === "source_bus").map((e) => ({ name: e.name, ids: e.source_trace_ids ?? [] })),
  ...cj
    .filter((e) => e.type === "source_differential_pair" || e.type === "source_trace_pair")
    .map((e) => ({ name: e.name ?? e.source_differential_pair_id, ids: e.source_trace_ids ?? [] })),
].filter((g) => g.ids.length)

/** Pairs of copper segments of different lines, on one layer, that cross. */
function crossings(ts: any[]): number {
  const segs = ts.flatMap((t) =>
    (t.route as any[]).flatMap((a, i, r) => {
      const b = r[i + 1]
      return a.route_type === "wire" && b?.route_type === "wire" && a.layer === b.layer ? [{ id: t.source_trace_id, a, b, layer: a.layer }] : []
    }),
  )
  const cr = (p: any, q: any, r: any) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x)
  let n = 0
  for (let i = 0; i < segs.length; i++)
    for (let j = i + 1; j < segs.length; j++) {
      const s = segs[i]!
      const o = segs[j]!
      if (s.id === o.id || s.layer !== o.layer) continue
      const d1 = cr(s.a, s.b, o.a)
      const d2 = cr(s.a, s.b, o.b)
      const d3 = cr(o.a, o.b, s.a)
      const d4 = cr(o.a, o.b, s.b)
      if (d1 * d2 < -1e-9 && d3 * d4 < -1e-9) n++
    }
  return n
}

const drcOf = (ids: Set<string>) =>
  drcAll.filter((e) => {
    const s = JSON.stringify(e)
    const pcbIds = traces.filter((t) => ids.has(t.source_trace_id)).map((t) => t.pcb_trace_id)
    return pcbIds.some((p) => s.includes(`"${p}"`))
  }).length

const buses: Record<string, any> = {}
for (const g of groups) {
  const ids = new Set(g.ids)
  const ts = traces.filter((t) => ids.has(t.source_trace_id))
  const m = measureTraces(ts)
  buses[g.name] = {
    lines: g.ids.length,
    routed: new Set(ts.map((t) => t.source_trace_id)).size,
    length: m.length,
    vias: m.vias,
    bends: m.bends,
    grouped: m.length ? m.grouped / m.length : 0,
    crossings: crossings(ts),
    drc: drcOf(ids),
  }
}

const sourceTraces = cj.filter((e) => e.type === "source_trace")
const routedIds = new Set(traces.map((t) => t.source_trace_id))
const whole = measureTraces(traces)
const out: any = {
  id: bc.id,
  variant,
  ms,
  routerMs: Math.round(routerMs),
  crashed: crashed || undefined,
  board: { connections: sourceTraces.length, routed: sourceTraces.filter((s) => routedIds.has(s.source_trace_id)).length, vias: whole.vias, length: whole.length, drc: drcAll.length, errors: errors.length },
  errorMessages: errors.map((e) => String(e.message)).slice(0, 5).map((s) => s.slice(0, 500)),
  buses,
  bundles,
}
if (reports.length) out.lanes = lanesFileOf(reports)
if (report) {
  out.report = {
    issues: report.issues,
    guides: report.guides,
    failed: report.failed,
    bundles: report.bundles.map((b: any) => ({ bundle: b.bundle, kind: b.kind, layer: b.layer, pitch: b.pitch, skew: b.skew, totalLength: b.totalLength, bends: b.bends, lanes: b.lanes?.length, grouped: b.lanes?.length ? b.lanes.reduce((a: number, l: any) => a + (l.grouped ?? 0), 0) / b.lanes.length : undefined, quality: b.quality })),
    matchGroups: (report as any).matchGroups,
  }
}
writeFileSync(`${prefix}.json`, JSON.stringify(out, null, 1))
process.exit(0)

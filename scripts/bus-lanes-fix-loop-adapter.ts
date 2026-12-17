/**
 * Fix-loop adapter for tscircuit's bus-lanes-solver benchmark (github.com/tscircuit/bus-lanes-solver, `./benchmark.sh`).
 *
 *   ./benchmark.sh --solver /path/to/tscircuit-guided-lanes-router/scripts/bus-lanes-fix-loop-adapter.ts --output guided.json
 *
 * Runs the agent fix loop of brief/flow.md on each bus, as an agent would, with no hand edits:
 *
 * 1. Start with the planner's guide (`path: "auto"`).
 * 2. Route the bus alone. On an error, swap in the error's first mechanical fix (a whole replacement guide) and
 *    route again. Stop when the bus routes, when an error has no mechanical fix (only design questions, which an
 *    agent puts to the user), or after 5 runs.
 * 3. Route the buses that routed alone together, on the guides they routed on.
 *
 * Connections in no declared bus (the DDR address/control/clock lines) go in one extra bus, UNDECLARED.
 * Every run is kept on `attempts` (guide in, status, error, fixes offered, guide routed on), and written to
 * `$FIX_LOOP_OUT/<case>.json` when that is set, so the sequence of guides can be drawn.
 */
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { REPORT, type ReportHook } from "../src/capture"
import { solveGuidedLanes } from "../src/index"
import { lanesFileOf, type LanesEntry } from "../src/lanes-file"

type Srj = any
type Trace = any

const MAX_RUNS = 5

export interface FixLoopAttempt {
  bus: string
  run: number
  /** The guide passed in. */
  guide: any
  status: "routed" | "failed" | "skipped"
  /** The guide routed on (routed), or the entry as the lanes file keeps it (failed). */
  routedGuide?: any
  errors: { code: string; at?: string; what: string }[]
  warnings: { code: string; what: string }[]
  /** The first mechanical fix of the first error, which the loop takes next. */
  mechanical?: { why: string; guide: any }
  /** Design questions an agent would put to the user. */
  design: { question: string; options: string[] }[]
  /** Set when the loop took this attempt's mechanical fix. */
  next?: "mechanical"
  ms: number
  routed?: number
  vias?: number
}

/** Our router can emit several pcb_traces per connection (joins, via rows); the harness wants one per signal. */
function oneTracePerConnection(traces: Trace[], order: string[]): Trace[] {
  const by = new Map<string, Trace[]>()
  for (const t of traces) {
    const k = t.connection_name
    if (!by.has(k)) by.set(k, [])
    by.get(k)!.push(t)
  }
  const out: Trace[] = []
  const key = (p: any) => `${p.x.toFixed(4)},${p.y.toFixed(4)}`
  for (const name of order) {
    const parts = by.get(name)
    if (!parts?.length) continue
    const left = parts.map((t) => t.route.slice())
    let route = left.shift()!
    while (left.length) {
      const tail = key(route.at(-1)), head = key(route[0])
      let i = left.findIndex((r: any[]) => key(r[0]) === tail)
      if (i >= 0) { route = route.concat(left.splice(i, 1)[0]!.slice(1)); continue }
      i = left.findIndex((r: any[]) => key(r.at(-1)) === tail)
      if (i >= 0) { route = route.concat(left.splice(i, 1)[0]!.reverse().slice(1)); continue }
      i = left.findIndex((r: any[]) => key(r.at(-1)) === head)
      if (i >= 0) { route = left.splice(i, 1)[0]!.concat(route.slice(1)); continue }
      i = left.findIndex((r: any[]) => key(r[0]) === head)
      if (i >= 0) { route = left.splice(i, 1)[0]!.reverse().concat(route.slice(1)); continue }
      route = route.concat(left.shift()!)
    }
    out.push({ type: "pcb_trace", pcb_trace_id: `guided_lanes_${name}`, connection_name: name, source_trace_id: name, route })
  }
  return out
}

/** One run of the phase, as `guided-lanes check` sees it: the lanes file, whether the phase threw or not. */
function check(srj: Srj, bundles: any[]) {
  const g = globalThis as { [REPORT]?: ReportHook }
  const before = g[REPORT]
  let captured: any
  g[REPORT] = (report) => void (captured = report)
  let traces: Trace[] = []
  let report: any
  try {
    ;({ traces, report } = solveGuidedLanes(srj, { bundles } as any))
  } catch {
    report = captured
  } finally {
    g[REPORT] = before
  }
  return { traces, report, file: report ? lanesFileOf([{ report }]) : undefined }
}

function attemptOf(bus: string, run: number, guide: any, entry: LanesEntry | undefined, report: any, ms: number): FixLoopAttempt {
  const issues = entry?.issues ?? (report?.issues ?? []).filter((i: any) => i.bus === bus || i.bus === "(phase)")
  const errors = issues.filter((i: any) => i.severity === "error")
  const mech = errors.flatMap((i: any) => i.fixes).find((f: any) => f.kind === "mechanical")
  const b = (report?.bundles ?? []).filter((x: any) => x.bundle === bus || x.bundle.startsWith(`${bus}/`) || x.bundle.startsWith(`${bus}~`) || x.around?.of === bus)
  return {
    bus,
    run,
    guide,
    status: entry?.status ?? "failed",
    routedGuide: entry?.guide,
    errors: errors.map((i: any) => ({ code: i.code, at: i.at, what: i.what })),
    warnings: issues.filter((i: any) => i.severity !== "error").map((i: any) => ({ code: i.code, what: i.what })),
    mechanical: mech ? { why: mech.why, guide: mech.guide } : undefined,
    design: errors.flatMap((i: any) => i.fixes).filter((f: any) => f.kind === "design").map((f: any) => ({ question: f.question, options: (f.options ?? []).map((o: any) => o.label) })),
    ms,
    ...(b.length ? { routed: b.reduce((a: number, x: any) => a + (x.routed ?? x.lines ?? 0), 0), vias: b.reduce((a: number, x: any) => a + (x.vias ?? 0), 0) } : {}),
  }
}

export class BusLanesPipelineSolver {
  input: Srj
  options: unknown
  solved = false
  failed = false
  error: string | null = null
  failureCode: string | null = null
  iterations = 0
  traces: Trace[] = []
  stats: Record<string, any> = {}
  attempts: FixLoopAttempt[] = []
  together?: { ok: boolean; error?: string; ms: number }

  constructor(input: Srj, options?: unknown) {
    this.input = input
    this.options = options
  }

  step() {
    if (this.solved || this.failed) return
    this.iterations++
    const srj: Srj = structuredClone(this.input)
    const inBus = new Set((srj.buses ?? []).flatMap((b: any) => b.connectionNames))
    const rest = srj.connections.filter((c: any) => !inBus.has(c.name)).map((c: any) => c.name)
    srj.buses = [...(srj.buses ?? [])]
    if (rest.length) srj.buses.push({ busId: "UNDECLARED", name: "UNDECLARED", connectionNames: rest })

    const routedGuides: any[] = []
    for (const bus of srj.buses) {
      const names: string[] = bus.connectionNames
      const one = { ...srj, connections: srj.connections.filter((c: any) => names.includes(c.name)), buses: [bus] }
      let guide: any = { bus: bus.busId, path: "auto" }
      for (let run = 1; run <= MAX_RUNS; run++) {
        const t0 = performance.now()
        const { report, file } = check(one, [guide])
        const a = attemptOf(bus.busId, run, guide, file?.buses[bus.busId], report, Math.round(performance.now() - t0))
        this.attempts.push(a)
        this.log(a)
        if (a.status === "routed") { routedGuides.push(a.routedGuide ?? guide); break }
        if (a.mechanical) { a.next = "mechanical"; guide = a.mechanical.guide; continue }
        // Only design questions left: an agent stops here and asks the user (they're on `design`).
        break
      }
    }

    this.stats.attempts = this.attempts
    const failedBuses = srj.buses.map((b: any) => b.busId).filter((n: string) => !this.attempts.some((a) => a.bus === n && a.status === "routed"))
    if (routedGuides.length) {
      const t0 = performance.now()
      const { traces, file } = check(srj, routedGuides)
      const ok = Object.values(file?.buses ?? {}).filter((e) => e.status === "routed").length
      this.together = { ok: ok === routedGuides.length, ms: Math.round(performance.now() - t0), ...(ok === routedGuides.length ? {} : { error: JSON.stringify(Object.fromEntries(Object.entries(file?.buses ?? {}).map(([k, e]) => [k, e.issues.filter((i) => i.severity === "error").map((i) => i.code)]))) }) }
      this.traces = oneTracePerConnection(traces, this.input.connections.map((c: any) => c.name))
    }
    this.stats.together = this.together
    this.write()
    if (failedBuses.length || !this.together?.ok) {
      const first = this.attempts.filter((a) => failedBuses.includes(a.bus)).at(-1)
      this.fail(first?.errors[0]?.code ?? "TOGETHER", failedBuses.length ? `${failedBuses.join(", ")} not routed: ${failedBuses.map((b: string) => { const l = this.attempts.filter((a) => a.bus === b).at(-1)!; return `${b} run ${l.run} ${l.errors.map((e) => e.code).join("+")}` }).join("; ")}` : `together: ${this.together?.error}`)
      return
    }
    this.solved = true
  }

  solve() {
    while (!this.solved && !this.failed) this.step()
  }

  private log(a: FixLoopAttempt) {
    console.error(`[fix-loop] ${a.bus} run ${a.run}: ${a.status} ${a.errors.map((e) => e.code).join("+")} ${a.ms} ms${a.mechanical ? ` -> mechanical: ${a.mechanical.why}` : a.design.length ? ` -> design only: ${a.design.map((d) => d.question).join(" | ")}` : ""}`)
  }

  private write() {
    const dir = process.env.FIX_LOOP_OUT
    if (!dir) return
    mkdirSync(dir, { recursive: true })
    const name = process.env.FIX_LOOP_CASE ?? `case-${Date.now()}`
    writeFileSync(join(dir, `${name}.json`), JSON.stringify({ attempts: this.attempts, together: this.together, traces: this.traces }, null, 1))
  }

  private fail(code: string, message: string) {
    this.failed = true
    this.failureCode = code
    this.error = message
  }

  getOutput(): Srj {
    return { ...this.input, traces: [...(this.input.traces ?? []), ...this.traces] }
  }
}

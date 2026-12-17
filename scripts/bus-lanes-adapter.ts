/**
 * Adapter for tscircuit's bus-lanes-solver benchmark (github.com/tscircuit/bus-lanes-solver, `./benchmark.sh`).
 *
 *   cd bus-lanes-solver && bun install
 *   ./benchmark.sh --output baseline.json
 *   ./benchmark.sh --solver /path/to/tscircuit-guided-lanes-router/scripts/bus-lanes-adapter.ts --output guided.json
 *
 * The harness builds `new BusLanesPipelineSolver(input, options)`, calls `step()` until `solved` or `failed`,
 * then reads `traces` (one pad-to-pad trace per signal), `getOutput()` (the input with the fixed copper
 * first and the signals after it), `iterations`, `failureCode`, `error` and `stats`.
 *
 * Guides are planned, not drawn: every bus gets `path: "auto"`, and when that refuses, a tree on a straight
 * guide between the bus's two chips (`tree.runs: "45"`, then the default runs), as in our earlier benchmark
 * runs. Connections in no declared bus (the DDR address/control/clock lines) go in one extra bus. No bus is
 * split into sub-buses. The planned guides are kept on `guides` so pictures can draw them.
 */
import { solveGuidedLanes } from "../src/index"

type Pt = { x: number; y: number }
type Srj = any
type Trace = any

export interface AdapterGuide {
  bus: string
  mode: "auto" | "tree45" | "tree"
  path: (Pt & { layer?: string })[]
}

export interface AdapterTry {
  bus: string
  mode: string
  ok: boolean
  code?: string
  error?: string
  ms: number
}

/** Pads of one end of a bus: each connection's point that sits on this chip. */
function componentOf(srj: Srj, p: Pt): string | undefined {
  return srj.obstacles.find((o: any) => Math.hypot(o.center.x - p.x, o.center.y - p.y) < 1e-6)?.componentId
}

/** A straight guide (with one 45° leg where the ends are offset) between the bus's two chips, 2 mm off each. */
function straightGuide(srj: Srj, names: string[]): Pt[] {
  const conns = srj.connections.filter((c: any) => names.includes(c.name))
  const byComp = new Map<string, Pt[]>()
  for (const c of conns) for (const p of c.pointsToConnect) {
    const k = componentOf(srj, p) ?? "?"
    if (!byComp.has(k)) byComp.set(k, [])
    byComp.get(k)!.push(p)
  }
  const ends = [...byComp.values()].sort((a, b) => b.length - a.length).slice(0, 2)
  const cen = (V: Pt[]) => ({ x: V.reduce((a, p) => a + p.x, 0) / V.length, y: V.reduce((a, p) => a + p.y, 0) / V.length })
  const a0 = cen(ends[0]!), b0 = cen(ends[1] ?? ends[0]!)
  const dx = b0.x - a0.x, dy = b0.y - a0.y, horiz = Math.abs(dx) >= Math.abs(dy)
  const a = horiz ? { x: a0.x + Math.sign(dx) * 2, y: a0.y } : { x: a0.x, y: a0.y + Math.sign(dy) * 2 }
  const b = horiz ? { x: b0.x - Math.sign(dx) * 2, y: b0.y } : { x: b0.x, y: b0.y - Math.sign(dy) * 2 }
  const ex = b.x - a.x, ey = b.y - a.y, d = Math.min(Math.abs(ex), Math.abs(ey))
  const restX = Math.abs(ex) - d, restY = Math.abs(ey) - d, h1 = Math.max(restX, restY) / 2
  const pts: Pt[] = [a]
  if (h1 >= 0.5) pts.push(restX >= restY ? { x: a.x + Math.sign(ex) * h1, y: a.y } : { x: a.x, y: a.y + Math.sign(ey) * h1 })
  if (d >= 0.5) {
    const p = pts.at(-1)!
    pts.push({ x: p.x + Math.sign(ex) * d, y: p.y + Math.sign(ey) * d })
  }
  pts.push(b)
  return pts.filter((p, i) => i === 0 || Math.hypot(p.x - pts[i - 1]!.x, p.y - pts[i - 1]!.y) > 1e-6)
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
  for (const name of order) {
    const parts = by.get(name)
    if (!parts?.length) continue
    // Chain the parts end to end, reversing a part where it joins backwards.
    const left = parts.map((t) => t.route.slice())
    let route = left.shift()!
    const key = (p: any) => `${p.x.toFixed(4)},${p.y.toFixed(4)}`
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
      route = route.concat(left.shift()!) // disjoint: keep the copper, the harness's checks will say so
    }
    out.push({ type: "pcb_trace", pcb_trace_id: `guided_lanes_${name}`, connection_name: name, source_trace_id: name, route })
  }
  return out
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
  guides: AdapterGuide[] = []
  /** The straight guide each bus's tree fallback was given, routed or not (for pictures of refusals). */
  fallbackGuides: AdapterGuide[] = []
  tries: AdapterTry[] = []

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

    // Each bus alone first (its own guide and fallback), then all together with the guides that worked.
    const chosen: { bus: string; cfg: any; guide: AdapterGuide }[] = []
    for (const bus of srj.buses) {
      const names: string[] = bus.connectionNames
      const one = { ...srj, connections: srj.connections.filter((c: any) => names.includes(c.name)), buses: [bus] }
      const path = straightGuide(srj, names)
      this.fallbackGuides.push({ bus: bus.busId, mode: "tree45", path })
      const plans: [AdapterGuide["mode"], any][] = [
        ["auto", { bus: bus.busId, path: "auto" }],
        ["tree45", { bus: bus.busId, path, entry: "taps", tree: { runs: "45" } }],
        ["tree", { bus: bus.busId, path, entry: "taps", tree: "auto" }],
      ]
      let won = false
      for (const [mode, cfg] of plans) {
        const t0 = performance.now()
        try {
          const { report } = solveGuidedLanes(one, { bundles: [cfg] } as any)
          const planned = mode === "auto" ? report.bundles[0]?.autoPath?.path : path
          chosen.push({ bus: bus.busId, cfg: mode === "auto" ? { ...cfg, path: planned } : cfg, guide: { bus: bus.busId, mode, path: planned ?? path } })
          this.tries.push({ bus: bus.busId, mode, ok: true, ms: Math.round(performance.now() - t0) })
          won = true
          break
        } catch (e: any) {
          this.tries.push({ bus: bus.busId, mode, ok: false, code: e.code ?? "ERROR", error: String(e.message).slice(0, 400), ms: Math.round(performance.now() - t0) })
        }
      }
      if (!won) {
        const first = this.tries.find((t) => t.bus === bus.busId)!
        this.fail(first.code ?? "ERROR", `${bus.busId}: ${first.error}`)
        return
      }
    }
    this.guides = chosen.map((c) => c.guide)
    try {
      const { traces, report } = solveGuidedLanes(srj, { bundles: chosen.map((c) => c.cfg) } as any)
      this.traces = oneTracePerConnection(traces, this.input.connections.map((c: any) => c.name))
      this.stats.guidedLanes = { bundles: report.bundles?.length }
      this.solved = true
    } catch (e: any) {
      this.fail(e.code ?? "ERROR", `together: ${String(e.message).slice(0, 400)}`)
    }
  }

  solve() {
    while (!this.solved && !this.failed) this.step()
  }

  private fail(code: string, message: string) {
    this.failed = true
    this.failureCode = code
    this.error = message
    this.stats.tries = this.tries
  }

  getOutput(): Srj {
    return { ...this.input, traces: [...(this.input.traces ?? []), ...this.traces] }
  }
}

import type { SimpleRouteJsonInput, SrjObstacle, SrjTrace } from "./types"

/**
 * Routes the connections a phase's bundles left over (`unguided: "pass"`). Gets the phase's routing data
 * with only those connections, and the bundles' lanes added to `traces` as fixed copper; returns their
 * traces, or throws when it can't route them all.
 */
export type UnguidedRouter = (input: SimpleRouteJsonInput) => SrjTrace[]

// Kept out of the bundler's reach: @tscircuit/core is a peer dependency, loaded only when a phase hands nets on.
const CORE = "@tscircuit/core"

/**
 * The solver tscircuit's default autorouter runs (core 0.0.2506 `getAutorouterSolverName` with no options),
 * so a handed-on net is routed as it would be with no guidedLanes() phase at all.
 */
export const DEFAULT_SOLVER = "AutoroutingPipelineSolver9_PreloadedTraceGraph"

/** tscircuit's default autorouter, loaded from @tscircuit/core. */
export async function loadDefaultAutorouter(): Promise<UnguidedRouter> {
  const { SOLVERS } = (await import(CORE)) as { SOLVERS: Record<string, new (input: any, opts?: any) => any> }
  const Solver = SOLVERS[DEFAULT_SOLVER]
  if (!Solver) throw new Error(`unguided: "pass" needs @tscircuit/core's ${DEFAULT_SOLVER}, which this version doesn't export`)
  return (input) => {
    // The lanes go in as obstacles, so the solver plans round them (D-038).
    const solver = new Solver(fixedAsObstacles(input), {})
    solver.solve()
    if (solver.failed) throw new Error(solver.error || "the default autorouter failed")
    const names = new Set(input.connections.map((c) => c.name))
    // Only the handed-on nets' traces: the fixed copper the input carried isn't ours to return.
    return (solver.getOutputSimplifiedPcbTraces() as SrjTrace[]).filter((t) => t.connection_name === undefined || names.has(rootName(t.connection_name, names)))
  }
}

/** A trace's connection name, as the autorouter may suffix it (`source_trace_3_mst0`), mapped back to the input's. */
function rootName(name: string, names: Set<string>) {
  if (names.has(name)) return name
  for (const n of names) if (name.startsWith(`${n}_`)) return n
  return name
}

/**
 * The routing data for the hand-off: the unguided connections, with buses and pairs cut down to them,
 * and the bundles' lanes after earlier phases' traces.
 */
export function handOffInput(srj: SimpleRouteJsonInput, names: string[], lanes: SrjTrace[]): SimpleRouteJsonInput {
  const keep = new Set(names)
  return {
    ...srj,
    connections: srj.connections.filter((c) => keep.has(c.name)),
    buses: srj.buses?.filter((b) => b.connectionNames.every((n) => keep.has(n))),
    differentialPairs: srj.differentialPairs?.filter((p) => p.connectionNames.every((n) => keep.has(n))),
    // The lanes are fixed copper: the default solver routes round them and never reroutes them.
    traces: [...(srj.traces ?? []), ...lanes.map((t) => ({ ...t, isFixed: true }))],
  }
}

/**
 * Fixed copper as obstacles (D-038). tscircuit's default autorouter (capacity-autorouter 0.0.1182, Pipeline9) keeps a
 * fixed trace, but plans its routes as if the space it takes were free, and on a dense board then fails as a whole.
 * Obstacles shape the room it plans in. Each straight run becomes a rect on its layer; a diagonal run, a row of
 * overlapping squares as wide as the trace; a via, a square across every layer. Each is connected to its trace's
 * connection, so copper on the same net may still join it.
 */
export function fixedAsObstacles(srj: SimpleRouteJsonInput): SimpleRouteJsonInput {
  const fixed = (srj.traces ?? []).filter((t) => t.isFixed)
  if (!fixed.length) return srj
  const layers = ["top", ...Array.from({ length: Math.max(0, srj.layerCount - 2) }, (_, i) => `inner${i + 1}`), "bottom"]
  const viaSize = srj.minViaDiameter ?? 0.6
  const obstacles: SrjObstacle[] = []
  for (const t of fixed) {
    const connectedTo = t.connection_name ? [t.connection_name] : []
    const r = t.route as Array<{ route_type: string; x: number; y: number; layer?: string; width?: number; via_diameter?: number }>
    for (let i = 0; i < r.length; i++) {
      const a = r[i]!
      const b = r[i + 1]
      if (a.route_type === "via") {
        const d = a.via_diameter ?? viaSize
        obstacles.push({ type: "rect", layers, center: { x: a.x, y: a.y }, width: d, height: d, connectedTo })
        continue
      }
      if (a.route_type !== "wire" || b?.route_type !== "wire" || a.layer !== b.layer || !a.layer) continue
      const w = a.width ?? srj.minTraceWidth
      const dx = b.x - a.x
      const dy = b.y - a.y
      const len = Math.hypot(dx, dy)
      if (len < 1e-9) continue
      if (Math.abs(dx) < 1e-6 || Math.abs(dy) < 1e-6) {
        obstacles.push({ type: "rect", layers: [a.layer], center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, width: Math.abs(dx) + w, height: Math.abs(dy) + w, connectedTo })
        continue
      }
      const n = Math.max(1, Math.ceil(len / w))
      for (let k = 0; k <= n; k++)
        obstacles.push({ type: "rect", layers: [a.layer], center: { x: a.x + (dx * k) / n, y: a.y + (dy * k) / n }, width: w, height: w, connectedTo })
    }
  }
  return { ...srj, obstacles: [...srj.obstacles, ...obstacles], traces: (srj.traces ?? []).filter((t) => !t.isFixed) }
}

type Listener = (ev: unknown) => void

/**
 * The algorithmFn for the phase after ours (D-038): tscircuit's default autorouter, with fixed copper (our frozen
 * lanes, `pcbPath` traces) handed to it as obstacles, so on a dense board it plans round them instead of failing.
 * Put it on the board for the rest: `<board autorouter={{ algorithmFn: routeAroundLanes() }}>`, or on a later
 * `<autoroutingphase algorithmFn>`. Its output holds only the connections it routed; the fixed copper stays as it was.
 */
export function routeAroundLanes() {
  return async (simpleRouteJson: unknown) => {
    const srj = simpleRouteJson as SimpleRouteJsonInput
    const { SOLVERS } = (await import(CORE)) as { SOLVERS: Record<string, new (input: any, opts?: any) => any> }
    const Solver = SOLVERS[DEFAULT_SOLVER]
    if (!Solver) throw new Error(`routeAroundLanes needs @tscircuit/core's ${DEFAULT_SOLVER}, which this version doesn't export`)
    const listeners: Record<string, Listener[]> = {}
    const emit = (event: string, payload: unknown) => (listeners[event] ?? []).forEach((cb) => cb(payload))
    const input = fixedAsObstacles(srj)
    const router = {
      input: srj,
      isRouting: false,
      solver: undefined as any,
      start() {
        router.isRouting = true
        setTimeout(() => {
          try {
            router.solver = new Solver(input, {})
            router.solver.solve()
            if (router.solver.failed) throw new Error(router.solver.error || "the default autorouter failed")
            emit("complete", { type: "complete", traces: router.solver.getOutputSimplifiedPcbTraces() })
          } catch (error) {
            emit("error", { type: "error", error })
          } finally {
            router.isRouting = false
          }
        }, 0)
      },
      stop() {},
      on(event: string, cb: Listener) {
        ;(listeners[event] ??= []).push(cb)
      },
    }
    return router
  }
}

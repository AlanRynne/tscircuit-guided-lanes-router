import type { SimpleRouteJsonInput, SrjTrace } from "./types"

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
    const solver = new Solver(input, {})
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
    traces: [...(srj.traces ?? []), ...lanes],
  }
}

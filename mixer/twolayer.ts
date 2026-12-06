// tscircuit's default autorouter (the capacity autorouter's pipeline), run on top + bottom only, returning only this
// phase's connections: it can't put copper in the inner planes or rewrite earlier phases' traces.
import { AutoroutingPipelineSolver } from "@tscircuit/capacity-autorouter"
export const twoLayerDefault = async (srj0: any) => {
  const srj = {
    ...srj0,
    layerCount: 2,
    obstacles: srj0.obstacles
      .map((o: any) => ({ ...o, layers: o.layers.filter((l: string) => l === "top" || l === "bottom") }))
      .filter((o: any) => o.layers.length && !(o.isCopperPour && o.layers.length === 0)),
  }
  const names = new Set(srj.connections.map((c: any) => c.name))
  const listeners: Record<string, ((e: any) => void)[]> = {}
  const emit = (ev: string, e: any) => (listeners[ev] ?? []).forEach((cb) => cb(e))
  const run = () => {
    const s: any = new AutoroutingPipelineSolver(srj, {})
    s.solve()
    if (s.failed) throw new Error(s.error ?? "routing failed")
    return (s.getOutputSimplifiedPcbTraces() as any[]).filter((t) => names.has(t.connection_name))
  }
  return {
    input: srj0,
    isRouting: false,
    start: () => setTimeout(() => { try { emit("complete", { type: "complete", traces: run() }) } catch (e: any) { emit("error", { type: "error", error: e }) } }, 0),
    stop: () => {},
    on: (ev: string, cb: (e: any) => void) => void (listeners[ev] ??= []).push(cb),
    solveSync: run,
  }
}

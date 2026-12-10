import { allEntries, type Entry } from "./entries"
import { defaultRouterHash, log, planOrder, pruneCache, runVariant, sourceHash, type RunResult } from "./jobs"
import { writeFileSync } from "node:fs"

export interface Result {
  entry: Entry
  /** The breakout order wired for a mixer board (planned with free pins). */
  order?: string[]
  unrouted?: RunResult
  guided?: RunResult
  default?: RunResult
  /** Why the entry couldn't be rendered at all. */
  error?: string
}

/**
 * Render every entry three ways, a few at a time. Slow boards go first so they overlap the rest. `extra`
 * entries (the bench-only boards) are rendered too and returned after the site's, but kept out of the summary.
 */
export async function collect(extra: Entry[] = []): Promise<Result[]> {
  const global = sourceHash()
  /** For the bare board, which doesn't run our router. */
  const boards = sourceHash(false)
  /** For tscircuit's default router: its code only; each board's own hash comes from the bare render. */
  const defaultCode = defaultRouterHash()
  const order = [...allEntries, ...extra].sort((a, b) => +(b.kind === "mixer") - +(a.kind === "mixer"))
  const results = new Map<string, Result>()
  const one = async (e: Entry) => {
    const r: Result = { entry: e }
    results.set(e.key, r)
    const env = { ...e.env }
    if (e.planFirst) {
      r.order = await planOrder(global, e)
      if (!r.order) return void (r.error = "planning the breakout order failed")
      // p1 names its breakout pads by signal only (no CH1_ prefix).
      env.BO_ORDER = r.order.map((n) => (e.id === "p1" ? n.replace(/^CH1_/, "") : n)).join(",")
    }
    r.unrouted = await runVariant(boards, e, "unrouted", env, undefined, 180_000)
    if (r.unrouted.status !== "ok") return void (r.error = r.unrouted.data?.fatal ?? "board did not render")
    const linesFile = r.unrouted.svg!.replace(/\.svg$/, ".json")
    ;[r.guided, r.default] = await Promise.all([
      runVariant(global, e, "guided", env, linesFile, 300_000),
      // Unlisted boards nobody compares skip tscircuit's default router, the slow render.
      e.withDefault === false ? undefined : runVariant(defaultCode, e, "default", env, linesFile, e.defaultTimeoutMs),
    ])
    const g = r.guided.data
    const d = r.default?.data
    log(
      `${e.key.padEnd(14)} guided ${String(r.guided.status).padEnd(7)} ${g?.routed ?? "-"}/${g?.total ?? "-"} ${g?.ms ?? "-"} ms | default ${String(r.default?.status ?? "skipped").padEnd(7)} ${d?.routed ?? "-"}/${d?.total ?? "-"} ${d?.ms ?? d?.fatal ?? "-"} ms${r.guided.cached && (r.default?.cached ?? true) ? " (cached)" : ""}`,
    )
  }
  await Promise.all(order.map(one))
  const list = allEntries.map((e) => results.get(e.key)!)
  writeFileSync(new URL("../../site/.cache/results-summary.json", import.meta.url).pathname, JSON.stringify(list.map((r) => ({ key: r.entry.key, g: r.guided?.data, d: r.default?.data, error: r.error })), null, 1))
  log(`cache: removed ${pruneCache()} unused entries`)
  return [...list, ...extra.map((e) => results.get(e.key)!)]
}

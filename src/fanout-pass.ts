import type { BundleConfig, SimpleRouteJsonInput, SrjTrace } from "./types"
import type { UnguidedRouter } from "./handoff"
import { GuidedLanesError } from "./errors"
import { resolveBundle } from "./bundle"
import { fanOut, fanoutChoices, fanoutEnds, withFannedEnds, type ChipEnd, type FannedEnd } from "./chip-fanout"

/** At most this many lane routes over fanout combinations, and this long fanning out and routing, per phase. */
export const FANOUT_ROUTE_TRIES = 8
export const FANOUT_BUDGET_MS = 60_000
/** At most this many fanouts made for one end (each is an autorouter run). */
const FANOUTS_PER_END = 6

interface EndState {
  end: ChipEnd
  choices: ReturnType<typeof fanoutChoices>
  next: number
  made: FannedEnd[]
}

interface Item {
  index: number
  label: string
  names: string[]
  pitch: number
  ends: EndState[]
  /** Index into each end's `made`, per end. */
  combo: number[]
  combos: Generator<number[]>
  tries: string[]
}

/** Index combinations for `n` ends, smallest sum first: (0), (1), … or (0,0), (1,0), (0,1), (1,1), (2,0), … */
function* combos(n: number): Generator<number[]> {
  if (n === 0) {
    yield []
    return
  }
  for (let s = 0; s < 64; s++)
    if (n === 1) yield [s]
    else for (let a = s; a >= 0; a--) yield [a, s - a]
}

export interface FanoutPassResult<S> {
  solver: S
  /** The fanned ends of the route that was kept, for the output and the report. */
  fanned: FannedEnd[]
  info: Map<string, NonNullable<import("./types").BundleReport["fanout"]>>
}

/**
 * Route `bundles`, first fanning out the square-chip ends of those with `fanout` (src/chip-fanout.ts; with
 * `fanout: "auto"` only once the lanes are refused without it). When the
 * lanes of a fanned bundle are refused, the next fanout combination for that bundle is tried (other exit edges,
 * a larger box, the other layer) until one routes or the tries run out; the last refusal then stands.
 */
export function routeWithFanouts<S extends { failed: boolean; routingError?: Error | null }>(
  srj: SimpleRouteJsonInput,
  bundles: BundleConfig[],
  autorouter: UnguidedRouter | undefined,
  solve: (srj: SimpleRouteJsonInput, bundles: BundleConfig[]) => S,
): FanoutPassResult<S> {
  const wanted = bundles.flatMap((cfg, index) => (cfg.fanout ? [{ cfg, index }] : []))
  if (!wanted.length) return { solver: solve(srj, bundles), fanned: [], info: new Map() }
  const t0 = performance.now()
  const items: Item[] = []
  for (const { cfg, index } of wanted) {
    const rb = resolveBundle(srj, cfg, index)
    if (!autorouter) throw new GuidedLanesError("CONFIG_INVALID", rb.label, "fanout needs tscircuit's default autorouter (guidedLanes() loads it; pass it to solveGuidedLanes as `autorouter`)")
    if (!cfg.autoPath) throw new GuidedLanesError("CONFIG_INVALID", rb.label, 'fanout plans its lanes with path: "auto"; set path: "auto"')
    const names = rb.connections.map((c) => c.name)
    const ends = fanoutEnds(srj, names, cfg.fanout!).map((end): EndState => {
      const layer = cfg.layer ?? rb.connections[0]!.pointsToConnect[end.k]!.layer
      return { end, choices: fanoutChoices(srj, names, end, layer), next: 0, made: [] }
    })
    const g = combos(ends.length)
    items.push({ index, label: rb.label, names, pitch: rb.pitch, ends, combo: [], combos: g, tries: [] })
  }
  const outOfTime = () => performance.now() - t0 > FANOUT_BUDGET_MS
  // The n-th fanout of an end that the autorouter completed, made on demand; undefined when there is none.
  const made = (e: EndState, n: number, it: Item): FannedEnd | undefined => {
    while (e.made.length <= n && e.next < e.choices.length && e.made.length < FANOUTS_PER_END && !outOfTime()) {
      try {
        e.made.push(fanOut(srj, it.names, e.end, e.choices[e.next]!, it.pitch, autorouter!))
      } catch (err) {
        // This box or edge doesn't fan out; the next choice may.
      }
      e.next++
    }
    return e.made[n]
  }
  // Each item's next combination whose fanouts all exist; ends that never fan out are routed without one.
  const advance = (it: Item): boolean => {
    for (;;) {
      const r = it.combos.next()
      if (r.done) return false
      const c = r.value
      if (it.ends.every((e, j) => made(e, c[j]!, it) !== undefined || (c[j] === 0 && e.made.length === 0))) {
        it.combo = c
        return true
      }
      if (outOfTime() || it.ends.every((e, j) => c[j]! >= Math.max(1, e.made.length) && (e.next >= e.choices.length || e.made.length >= FANOUTS_PER_END))) return false
    }
  }
  // fanout: "auto" fans out only when the lanes need it: route without fanouts first, and keep that when it routes.
  if (wanted.every((w) => w.cfg.fanout === "auto")) {
    const plain = solve(srj, bundles)
    const err = plain.routingError
    const it = err instanceof GuidedLanesError ? items.find((x) => x.label === err.bundle && x.ends.length) : undefined
    if (!plain.failed || !it) {
      const ms = Math.round(performance.now() - t0)
      return { solver: plain, fanned: [], info: new Map(items.map((x) => [x.label, { ends: [], tries: [], ms }])) }
    }
    it.tries.push(`not fanned: ${(err as GuidedLanesError).code}`)
  }
  for (const it of items) advance(it)
  const chosen = () => items.flatMap((it) => it.ends.flatMap((e, j) => (e.made[it.combo[j]!] ? [e.made[it.combo[j]!]!] : [])))
  const run = () => {
    const fanned = chosen()
    const entry = new Set(fanned.map((f) => items.find((it) => it.ends.some((e) => e.made.includes(f)))!.index))
    const bs = bundles.map((cfg, i) => (entry.has(i) ? { ...cfg, entry: "fanout" as const } : cfg))
    return { solver: solve(withFannedEnds(srj, fanned), bs), fanned }
  }
  let attempt = run()
  for (let n = 1; attempt.solver.failed && n < FANOUT_ROUTE_TRIES && !outOfTime(); n++) {
    const err = attempt.solver.routingError
    const it = err instanceof GuidedLanesError ? items.find((x) => x.label === err.bundle) : undefined
    if (!it) break
    it.tries.push(`${describe(it)}: ${(err as GuidedLanesError).code}`)
    if (!advance(it)) break
    attempt = run()
  }
  const ms = Math.round(performance.now() - t0)
  const info: FanoutPassResult<S>["info"] = new Map()
  for (const it of items)
    info.set(it.label, {
      ends: it.ends.flatMap((e, j) => {
        const f = e.made[it.combo[j]!]
        return f ? [{ end: e.end.k, direction: f.choice.direction, margin: f.choice.margin, layer: f.choice.layer, singleLayer: f.choice.singleLayer }] : []
      }),
      tries: it.tries,
      ms,
    })
  return { solver: attempt.solver, fanned: attempt.fanned, info }
}

function describe(it: Item) {
  const parts = it.ends.map((e, j) => {
    const f = e.made[it.combo[j]!]
    return f ? `${e.end.k ? "end" : "start"} ${f.choice.direction} +${f.choice.margin} mm ${f.choice.layer}${f.choice.singleLayer ? " only" : ""}` : `${e.end.k ? "end" : "start"} not fanned`
  })
  return parts.join(", ")
}

/** The fanout copper, credited to its connections' source traces. */
export function fanoutTraces(fanned: FannedEnd[], srj: SimpleRouteJsonInput): SrjTrace[] {
  const owner = new Map(srj.connections.flatMap((c) => (c.source_trace_id ? [[c.name, c.source_trace_id] as const] : [])))
  return fanned.flatMap((f) => f.traces.map((t) => (t.connection_name && owner.get(t.connection_name) ? { ...t, source_trace_id: owner.get(t.connection_name) } : t)))
}

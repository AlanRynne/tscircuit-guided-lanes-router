/**
 * Opt-in stage timers and work counters (`timing: true` on the phase): `report.timing`.
 *
 * Stage times are exclusive: a stage's time leaves out the stages it calls, so they add up to the phase's
 * time. Counters count work (searches, candidate checks…) and don't depend on the machine, so a perf check
 * can compare them exactly. With timing off every call here is one global read: nothing is recorded.
 */

/** What `report.timing` holds. */
export interface TimingReport {
  /** The phase's own time, start to finish (ms), the hand-off to the default router included. */
  totalMs: number
  /**
   * Exclusive time per stage (ms). `other` is the phase's time outside every named stage. Stages: fit, plan
   * (the search planner, with the stage-1 checks it makes), stage1 (stage 1 and the guides planner), relax,
   * recheck, tune, swaps, negotiation (its own bookkeeping), checks (length match, reference plane,
   * crosstalk), handoff (tscircuit's autorouter on unguided nets).
   */
  stages: Record<string, number>
  /** Work counters (deterministic for a given input). */
  counts: Record<string, number>
  /** The search planner's seeds, in the order they ran. */
  seeds: { seed: string; ms: number; ok: boolean }[]
}

interface Frame {
  name: string
  t0: number
  child: number
}

class Collector {
  readonly stages: Record<string, number> = {}
  readonly counts: Record<string, number> = {}
  readonly seeds: TimingReport["seeds"] = []
  readonly stack: Frame[] = []
  readonly t0 = performance.now()
}

let current: Collector | undefined

/** Run `fn` with timing on (nested calls share the outer collector); returns its result and the timing. */
export function withTiming<T>(on: boolean | undefined, fn: () => T): { result: T; timing?: TimingReport } {
  if (!on || current) return { result: fn() }
  const c = (current = new Collector())
  try {
    const result = stage("other", fn)
    return { result, timing: reportOf(c) }
  } finally {
    current = undefined
  }
}

function reportOf(c: Collector): TimingReport {
  const round = (v: number) => Math.round(v * 10) / 10
  const stages = Object.fromEntries(Object.entries(c.stages).map(([k, v]) => [k, round(v)]))
  return { totalMs: round(performance.now() - c.t0), stages, counts: { ...c.counts }, seeds: c.seeds.map((s) => ({ ...s, ms: round(s.ms) })) }
}

/** Time `fn` as `name` (exclusive of the stages it calls). */
export function stage<T>(name: string, fn: () => T): T {
  const c = current
  if (!c) return fn()
  const f: Frame = { name, t0: performance.now(), child: 0 }
  c.stack.push(f)
  try {
    return fn()
  } finally {
    const ms = performance.now() - f.t0
    c.stack.pop()
    c.stages[name] = (c.stages[name] ?? 0) + ms - f.child
    const parent = c.stack[c.stack.length - 1]
    if (parent) parent.child += ms
  }
}

/** Add n to a work counter. */
export function count(name: string, n = 1) {
  const c = current
  if (c) c.counts[name] = (c.counts[name] ?? 0) + n
}

/** Whether timing is on (to skip work done only to count). */
export const timing = () => current !== undefined

/** Record one planner seed. */
export function seedTimed(seed: string, ms: number, ok: boolean) {
  current?.seeds.push({ seed, ms, ok })
}

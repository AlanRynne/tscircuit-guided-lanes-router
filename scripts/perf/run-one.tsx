/**
 * One perf run: render one board with guided-lanes (schematic off, `timing: true`) and print one JSON line:
 * the router's time, the whole render's, report.timing per phase, and a fingerprint of the output (traces,
 * errors and reports, timing left out) so a speed change can be checked byte for byte.
 *
 *   bun scripts/perf/run-one.tsx <fixture id | mixer key>
 *
 * Run by scripts/perf/perf.ts, each board in its own process: a process that has rendered many boards runs
 * later ones slower. Mixer boards need their env (MAXU, PLANNER…) set before this starts; perf.ts does that.
 */
import React from "react"
import { RootCircuit } from "@tscircuit/core"
import { createHash } from "node:crypto"
import { allFixtures } from "../../examples/fixtures"
import { extraFixtures } from "../site/extra"
import { mixerEntries } from "../site/entries"
import { guidedLanes } from "../../src"
import type { BundleConfig, GuidedLanesReport } from "../../src"

const id = process.argv[2]!
const reports: GuidedLanesReport[] = []
let routerMs = 0

/** Time inside our phases alone (start to complete), apart from the rest of tscircuit's render. */
const timed = (fn: (s: any) => Promise<any>) => async (s: any) => {
  const r: any = await fn(s)
  let t0 = 0
  const start = r.start.bind(r)
  r.start = () => ((t0 = performance.now()), start())
  const stop = () => (routerMs += performance.now() - t0)
  r.on("complete", stop)
  r.on("error", stop)
  return r
}

const c = new RootCircuit()
// tscircuit's schematic trace solver is most of the render on some boards (CROSS-2L: 26 s of 27 s) and has no
// effect on the PCB: the perf runs, tests and site renders all leave it out.
c.schematicDisabled = true
const fixture = [...allFixtures, ...extraFixtures].find((f) => f.id === id)
const mixer = mixerEntries.find((e) => e.key === id)
if (fixture) {
  const lanes = guidedLanes({ ...(fixture.options ?? {}), circuit: c, bundles: fixture.bundles, timing: true, onReport: (r) => reports.push(r) })
  c.add(fixture.board(<autoroutingphase name="lanes" phaseIndex={1} algorithmFn={timed(lanes)} />, lanes))
} else if (mixer) {
  const { problems } = await import("../../mixer/problems")
  const P = problems[mixer.id]!
  const phase = (i: number, b: BundleConfig[]) => (
    <autoroutingphase key={i} name={`lanes${i}`} phaseIndex={i} algorithmFn={timed(guidedLanes({ bundles: b, circuit: c, timing: true, onReport: (r) => reports.push(r) }))} />
  )
  c.add(P.board(P.phases(phase)))
} else {
  console.error(`no fixture or mixer board "${id}"`)
  process.exit(2)
}

const t0 = performance.now()
await c.renderUntilSettled()
const renderMs = performance.now() - t0
const cj = c.getCircuitJson() as any[]
// Numbers to 1e-6 (a nanometre): the last bits of a float can differ between Bun versions with the same routes.
const bytes = JSON.stringify(
  {
    traces: cj.filter((e) => e.type === "pcb_trace"),
    errors: cj.filter((e) => String(e.type).endsWith("_error")).map((e) => e.message),
    reports: reports.map(({ timing: _, ...r }) => r),
  },
  (_, v) => (typeof v === "number" && !Number.isInteger(v) ? Math.round(v * 1e6) / 1e6 : v),
)
const fingerprint = createHash("sha1").update(bytes).digest("hex").slice(0, 12)

// Sum the phases' timings (a mixer board has one phase per strip).
const stages: Record<string, number> = {}
const counts: Record<string, number> = {}
const seeds: { seed: string; ms: number; ok: boolean }[] = []
for (const r of reports) {
  for (const [k, v] of Object.entries(r.timing?.stages ?? {})) stages[k] = (stages[k] ?? 0) + v
  for (const [k, v] of Object.entries(r.timing?.counts ?? {})) counts[k] = (counts[k] ?? 0) + v
  seeds.push(...(r.timing?.seeds ?? []))
}
const round = (v: number) => Math.round(v * 10) / 10
console.log(
  JSON.stringify({
    id,
    routerMs: round(routerMs),
    renderMs: round(renderMs),
    stages: Object.fromEntries(Object.entries(stages).map(([k, v]) => [k, round(v)])),
    counts,
    seeds,
    fingerprint,
  }),
)

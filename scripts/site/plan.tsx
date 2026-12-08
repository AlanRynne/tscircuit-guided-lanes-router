/**
 * Mixer boards: plan the first bundle with free pins and write the breakout order it would deliver
 * (what a designer would wire) as JSON. Same steps as mixer/plan.tsx.
 *   bun scripts/site/plan.tsx <problem id> <out.json>
 */
import React from "react"
import { RootCircuit } from "@tscircuit/core"
import { noRouting } from "../../examples/lib"
import { planBundle } from "../../src"
import { problems } from "../../mixer/problems"
import { writeFileSync } from "node:fs"

const [id, out] = process.argv.slice(2) as [string, string]
const P = problems[id]!
let bundles: any[] = []
let srj: any
const phases = P.phases((i, b) => {
  bundles = b
  return (
    <autoroutingphase
      key={i}
      name={`l${i}`}
      phaseIndex={i}
      algorithmFn={async (x: any) => {
        srj ??= x
        return noRouting(x)
      }}
    />
  )
})
const c = new RootCircuit()
// The schematic has no effect on the PCB and is most of the render on some boards (CROSS-2L: 26 of 27 s).
c.schematicDisabled = true
c.add(P.board(phases))
await c.renderUntilSettled()
const cj = c.getCircuitJson() as any[]
const tname = new Map(cj.filter((e) => e.type === "source_trace").map((e) => [e.source_trace_id, e.name]))
const b = bundles[0]
const plan: any = planBundle(srj, { ...b, tree: { ...(typeof b.tree === "object" ? b.tree : {}), pins: "free" } })
writeFileSync(out, JSON.stringify({ order: plan.order.map((t: string) => tname.get(t) ?? t) }))
process.exit(0)

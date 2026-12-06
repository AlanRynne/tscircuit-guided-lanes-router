import React from "react"
import { RootCircuit } from "@tscircuit/core"
import { noRouting } from "../examples/lib"
import { solveGuidedLanes } from "../src"
import { problems } from "./problems"
const P = problems.p3
let bundles: any[] = [], srj: any
const ph = +(process.argv[2] ?? 4)
const phases = P.phases((i, b) => { if (i === ph) bundles = b; return <autoroutingphase key={i} name={`l${i}`} phaseIndex={i} algorithmFn={i === ph ? async (x: any) => { srj ??= x; return noRouting(x) } : noRouting} /> })
const c = new RootCircuit(); c.add(P.board(phases)); await c.renderUntilSettled()
const r: any = solveGuidedLanes(srj, { bundles })
for (const t of r.traces) { const ls = new Set(t.route.map((q: any) => q.layer ?? q.route_type)); if (ls.size > 1 || !ls.has("top")) console.log(t.pcb_trace_id, [...ls]) }
console.log("traces", r.traces.length, "layerCount", srj.layerCount)

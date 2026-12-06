// Draw the planned tree for a mixer bundle: bun mixer/plan.tsx p2 0 [free]
import React from "react"
import { RootCircuit } from "@tscircuit/core"
import { noRouting } from "../examples/lib"
import { planBundle, solveGuidedLanes } from "../src"
import { problems } from "./problems"
import { shot } from "./shot"
const [id, ph, free, bi] = process.argv.slice(2)
const P = problems[id]
let bundles: any[] = []
let srj: any
const phases = P.phases((i, b) => {
  if (i === +ph) bundles = b
  return <autoroutingphase key={i} name={`l${i}`} phaseIndex={i} algorithmFn={i === +ph ? async (x: any) => { srj ??= x; return noRouting(x) } : noRouting} />
})
const c = new RootCircuit()
c.add(P.board(phases))
await c.renderUntilSettled()
const cj = c.getCircuitJson() as any[]
const tname = new Map(cj.filter((e) => e.type === "source_trace").map((e) => [e.source_trace_id, e.name]))
const nm = (t: string) => t.replace(/source_trace_\d+/g, (m) => tname.get(m) ?? m)
const b = bundles[+(bi ?? 0)]
let plan: any
if (process.env.EXACT) { const ex = JSON.parse(process.env.EXACT); try { const r: any = solveGuidedLanes(srj, { bundles: bundles.map((x: any) => x === b ? { ...b, tree: undefined, ...ex } : x) }); console.log("exact ok", JSON.stringify(r).slice(0, 200)) } catch (e: any) { console.log("exact:", e.message) } }
try { plan = planBundle(srj, free === "free" ? { ...b, tree: { ...b.tree, pins: "free" } } : b) } catch (e: any) { console.log(nm(e.message)) }
console.log(JSON.stringify(plan && { order: plan.order, path: plan.path, branches: plan.branches, taps: plan.tapPoints }))
if (plan) console.log(`ORDER ${plan.order.map(nm).join(",")}`)
const notes: any[] = []
const line = (pts: any[], color: string) => pts.slice(1).forEach((p, i) => notes.push({ type: "pcb_note_line", pcb_note_line_id: `n${notes.length}`, x1: pts[i].x, y1: pts[i].y, x2: p.x, y2: p.y, stroke_width: 0.15, color }))
line(b.path, "#ffff00"); (b.branches ?? []).forEach((br: any) => line(br, "#ffff00"))
if (plan) { line(plan.path, "#00ffff"); plan.branches.forEach((br: any) => line(br, "#00ffff")) }
const v = P.views?.[ph]
shot([...cj, ...notes], `screenshots/mixer/${id}-plan${ph}${free ? "-free" : ""}.png`, v)

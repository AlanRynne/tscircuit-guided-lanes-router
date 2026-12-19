/**
 * Mixer p7 routed by our router on two guides: the hand-drawn tree (before) and the heat-field guess (after).
 *   BO_ORDER=... bun probes/heat-field/route-p7.tsx [hand|heat|both]
 * Pictures with the guides drawn on top: out/p7-hand.png, out/p7-heat.png. Metrics on stdout.
 */
import React from "react"
import { RootCircuit } from "@tscircuit/core"
import { runAllRoutingChecks } from "@tscircuit/checks"
import { guidedLanes } from "../../src"
import { problems } from "../../mixer/problems"
import { overlayGuides } from "../../scripts/guides-snapshot"
import { shot } from "../../mixer/shot"
import { guessP7 } from "./guess-p7"

const which = process.argv[2] ?? "both"
const P = problems.p7!
const view = { minX: -76, minY: -54, maxX: 63.5, maxY: 66 }
const handBundle = (() => { let b: any; P.phases((_i: number, bs: any[]) => (b = bs[0]), null as any); return b })()
let lastError: string | undefined
const origErr = console.error
console.error = (...a: any[]) => { const s = a.map((x) => (x instanceof Error ? x.message : String(x))).join(" "); if (s.includes("GuidedLanesError")) lastError = s; if (!s.startsWith("round")) origErr(...a) }
export async function routeP7(label: string, bundle: any) {
  lastError = undefined
  let report: any
  const c = new RootCircuit()
  c.schematicDisabled = true
  const t0 = performance.now()
  c.add(P.board(<autoroutingphase name="lanes" phaseIndex={0} algorithmFn={guidedLanes({ bundles: [bundle], onReport: (r) => (report = r) })} />))
  await c.renderUntilSettled()
  const ms = performance.now() - t0
  const cj = c.getCircuitJson() as any[]
  const names = new Map(cj.filter((e) => e.type === "source_trace").map((e) => [e.source_trace_id, e.name]))
  const traces = cj.filter((e) => e.type === "pcb_trace" && P.lines.includes(names.get(e.source_trace_id)))
  const routed = new Set(traces.map((t) => t.source_trace_id)).size
  const vias = traces.reduce((s, t) => s + t.route.filter((p: any) => p.route_type === "via").length, 0)
  let len = 0
  for (const t of traces) for (let i = 1; i < t.route.length; i++) { const a = t.route[i - 1], b = t.route[i]; if (a.route_type === "wire" && b.route_type === "wire") len += Math.hypot(a.x - b.x, a.y - b.y) }
  const drc = (await runAllRoutingChecks(cj as any)).filter((e: any) => String(e.message ?? "").length)
  const guides = report?.guides ?? [bundle]
  const issues = (report?.issues ?? []).map((i: any) => `${i.code}: ${String(i.message).slice(0, 160)}`)
  shot(overlayGuides(cj, guides), `${import.meta.dir}/out/p7-${label}.png`, view, 1400)
  const r = { label, routed, of: P.lines.length, vias, lengthMm: Math.round(len), drc: drc.length, s: +(ms / 1000).toFixed(1), issues }
  console.log(JSON.stringify(r))
  return { ...r, guides, error: lastError }
}
if (import.meta.main) {
  if (which !== "heat") await routeP7("hand", handBundle)
  if (which !== "hand") {
    // the check loop: the router's refusal names the pad it could not tap and a clear exit for it; that pad gets
    // its own branch through the exit, and the field builds the tree again
    const forced: { pad: number; exit: { x: number; y: number } }[] = []
    let last: any
    for (let round = 0; round < +(process.env.LOOPS ?? 10); round++) {
      const g = await guessP7(0.5, forced)
      console.log(`loop ${round}: guess ${Math.round(g.ms)} ms, ${g.tree.branches.length} branches, forced ${forced.length}`)
      const bundle = { ...handBundle, path: g.tree.path, branches: g.tree.branches, ...(process.env.HPLANNER ? { tree: { ...handBundle.tree, planner: process.env.HPLANNER } } : {}) }
      await Bun.write(`${import.meta.dir}/out/p7-heat-guide.json`, JSON.stringify({ path: g.tree.path, branches: g.tree.branches, forced }, null, 1))
      last = await routeP7("heat", bundle)
      if (last.routed === last.of) break
      const msg = String(lastError ?? "")
      const m = /at (source_trace_\d+).*?a guide through \(([-\d.]+), ([-\d.]+)\)/.exec(msg)
      if (!m) { console.log("no exit named:", msg.slice(0, 700).replace(/\n/g, " ")); break }
      const pad = g.bus.lines.indexOf(m[1]!)
      const again = forced.find((f) => f.pad === pad)
      if (again && (again as any).tries >= 2) { console.log("same pad again", msg.slice(0, 900).replace(/\n/g, " ")); break }
      if (again) { again.exit = { x: +m[2]!, y: +m[3]! }; (again as any).tries = ((again as any).tries ?? 1) + 1 }
      else forced.push({ pad, exit: { x: +m[2]!, y: +m[3]! } })
    }
  }
}

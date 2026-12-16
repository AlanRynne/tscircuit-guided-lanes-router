import { readFileSync, writeFileSync } from "fs"
import { solveGuidedLanes } from "/home/user/tscircuit-guided-lanes-router/src/index"
import { evaluateRelaxedDrc } from "/tmp/ext/ar/lib/testing/evaluate-relaxed-drc"
const id = process.argv[2], which = process.argv[3]
const srj = JSON.parse(readFileSync(`/tmp/jobs/${id}.json`, "utf8"))
const bus = srj.buses[0]
const cs = srj.connections
const cen = (k: number) => { const P = cs.map((c: any) => c.pointsToConnect[k]); return { x: P.reduce((a: number, p: any) => a + p.x, 0) / P.length, y: P.reduce((a: number, p: any) => a + p.y, 0) / P.length } }
const guide = () => {
  const A = cen(0), B = cen(1), dx = B.x - A.x, dy = B.y - A.y, horiz = Math.abs(dx) >= Math.abs(dy), off = 2
  const a = horiz ? { x: A.x + Math.sign(dx) * off, y: A.y } : { x: A.x, y: A.y + Math.sign(dy) * off }
  const b = horiz ? { x: B.x - Math.sign(dx) * off, y: B.y } : { x: B.x, y: B.y - Math.sign(dy) * off }
  const ex = b.x - a.x, ey = b.y - a.y, sx = Math.sign(ex), sy = Math.sign(ey)
  const d = Math.min(Math.abs(ex), Math.abs(ey))
  // straight remainder along whichever axis is longer, split around one 45° run
  const restX = Math.abs(ex) - d, restY = Math.abs(ey) - d
  const h1 = Math.max(restX, restY) / 2
  const step = (h: number) => (restX >= restY ? { x: sx * h, y: 0 } : { x: 0, y: sy * h })
  const pts = [a]
  if (h1 >= 0.5) { const s1 = step(h1); pts.push({ x: a.x + s1.x, y: a.y + s1.y }) }
  if (d >= 0.5) { const p = pts.at(-1)!; pts.push({ x: p.x + sx * d, y: p.y + sy * d }) }
  pts.push(b)
  return pts.filter((p, i) => i === 0 || Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y) > 1e-6)
}
const score = (traces: any[]) => {
  const routed = new Set(traces.map((t: any) => t.connection_name))
  const n = cs.filter((c: any) => [...routed].some((r: any) => r === c.name || r?.startsWith(`${c.name}_`))).length
  let drc = -1; try { drc = evaluateRelaxedDrc({ inputSrj: srj, srjWithPointPairs: srj, routedTraces: traces }).errors.length } catch {}
  const vias = traces.reduce((k: number, t: any) => k + t.route.filter((p: any) => p.route_type === "via").length, 0)
  const len = traces.reduce((k: number, t: any) => { let L = 0; for (let i = 1; i < t.route.length; i++) L += Math.hypot(t.route[i].x - t.route[i - 1].x, t.route[i].y - t.route[i - 1].y); return k + L }, 0)
  return { routed: n, drc, vias, len: Math.round(len * 10) / 10 }
}
const r: any = { id, lines: cs.length, which }
const t0 = performance.now()
if (which === "ours" || which === "ours45") {
  const path = guide()
  // Two tries with features we ship: the guide as a direct bundle, then the tree planner finding its own way from that guide.
  const tries: [string, any][] = which === "ours45" ? [["tree", { bus: bus.busId, path, entry: "taps", tree: { runs: "45" }, maxUncoupled: "15mm" }]] : [["direct", { bus: bus.busId, path, maxUncoupled: "15mm" }], ["tree", { bus: bus.busId, path, entry: "taps", tree: "auto", maxUncoupled: "15mm" }]]
  r.tries = []
  for (const [name, cfg] of tries) {
    try {
      const { traces } = solveGuidedLanes(srj, { bundles: [cfg] } as any)
      const sc = score(traces); const ok = sc.routed === cs.length && sc.drc === 0
      r.tries.push({ name, ok, drc: sc.drc })
      if (ok || name === "tree") { Object.assign(r, sc); r.ok = ok; r.mode = name; if (!ok) r.code = "DRC"; writeFileSync(`/tmp/routes/${id}.${which}.json`, JSON.stringify({ traces, guide: path })) }
      if (ok) break
    } catch (e: any) { r.tries.push({ name, code: e.code ?? "ERROR", err: String(e.message).slice(0, 160) }); if (name === "tree") { r.ok = false; r.code = r.tries[0].code ?? "DRC"; r.err = r.tries[0].err; r.code2 = e.code } }
  }
  r.ms = Math.round(performance.now() - t0)
} else {
  const { SOLVERS } = (await import("/home/user/tscircuit-guided-lanes-router/node_modules/@tscircuit/core")) as any
  const S = new SOLVERS.AutoroutingPipelineSolver9_PreloadedTraceGraph(srj, {})
  try { S.solve() } catch (e: any) { r.err = String(e.message).slice(0, 160) }
  r.ms = Math.round(performance.now() - t0)
  const traces = S.solved && !S.failed ? S.getOutputSimplifiedPcbTraces() : []
  if (!traces.length) { r.ok = false; r.code = "FAILED"; r.err = r.err ?? String(S.error).slice(0, 160) }
  else { Object.assign(r, score(traces)); r.ok = r.routed === cs.length && r.drc === 0; writeFileSync(`/tmp/routes/${id}.def.json`, JSON.stringify({ traces })) }
}
writeFileSync(`/tmp/res/${id}.${which}.json`, JSON.stringify(r)); console.log(JSON.stringify(r))

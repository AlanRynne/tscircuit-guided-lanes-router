import { readFileSync, writeFileSync } from "fs"
import { solveGuidedLanes } from "/tmp/wt-auto/src/index"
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
// Run 5 (16 Dec night): what ships on dev, no hand guides: path "auto", then the tree fallback at 45°, then the tree with default runs.
const r: any = { id, lines: cs.length, which: "ours5" }
const t0 = performance.now()
const path = guide()
const tries: [string, any][] = [
  ["auto", { bus: bus.busId, path: "auto", maxUncoupled: "15mm", tee: true }],
  ["tree45", { bus: bus.busId, path, entry: "taps", tree: { runs: "45" }, maxUncoupled: "15mm", tee: true }],
  ["tree", { bus: bus.busId, path, entry: "taps", tree: "auto", maxUncoupled: "15mm", tee: true }],
]
r.tries = []
for (const [name, cfg] of tries) {
  const t1 = performance.now()
  try {
    const { traces, report } = solveGuidedLanes(srj, { bundles: [cfg] } as any)
    const sc = score(traces); const ok = sc.routed === cs.length && sc.drc === 0
    r.tries.push({ name, ok, drc: sc.drc, ms: Math.round(performance.now() - t1) })
    if (ok) { Object.assign(r, sc); r.ok = true; r.mode = name; writeFileSync(`/tmp/routes5/${id}.json`, JSON.stringify({ traces, guide: name === "auto" ? report.bundles[0]?.autoPath?.path : path })); break }
  } catch (e: any) { r.tries.push({ name, code: e.code ?? "ERROR", err: String(e.message).slice(0, 400), ms: Math.round(performance.now() - t1) }) }
}
if (!r.ok) { r.ok = false; r.code = r.tries[0]?.code ?? "DRC" }
r.ms = Math.round(performance.now() - t0)
writeFileSync(`/tmp/res5/${id}.json`, JSON.stringify(r))

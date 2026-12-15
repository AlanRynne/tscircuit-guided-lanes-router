import { readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from "fs"
import { join } from "path"
const OUT = "/tmp/jobs"; mkdirSync(OUT, { recursive: true })
const roots = process.argv.slice(2)
const summary: any[] = []
for (const root of roots) {
  const ds = root.split("/").pop()!.replace(/^d_/, "")
  const files: string[] = []
  const walk = (d: string) => { for (const n of readdirSync(d).sort()) { if (n === "node_modules" || n.startsWith(".")) continue; const p = join(d, n); const s = statSync(p); if (s.isDirectory()) walk(p); else if (n.endsWith(".json") && s.size < 60e6) files.push(p) } }
  walk(root)
  const seen = new Set<string>()
  let samples = 0, busSamples = 0, buses = 0, applicable = 0, bga = 0
  for (const f of files) {
    let j: any; try { j = JSON.parse(readFileSync(f, "utf8")) } catch { continue }
    const s = j.simpleRouteJson ?? j.srj ?? j
    if (!s || !Array.isArray(s.connections) || !Array.isArray(s.obstacles) || !s.bounds) continue
    const key = String(Bun.hash(JSON.stringify([s.connections.map((c: any) => c.pointsToConnect), s.obstacles.map((o: any) => o.center), s.layerCount])))
    if (seen.has(key)) continue; seen.add(key); samples++
    const sample = f.slice(root.length + 1).replace(/\.json$/, "").replace(/[\/]/g, "~")
    let groups: { id: string, names: string[] }[] = []
    if (Array.isArray(s.buses) && s.buses.length) groups = s.buses.map((b: any) => ({ id: b.busId, names: b.connectionNames }))
    else {
      const pts: any[] = [], ci: number[][] = []
      for (const c of s.connections) ci.push(c.pointsToConnect.map((p: any) => (pts.push(p), pts.length - 1)))
      const par = pts.map((_, i) => i); const find = (i: number): number => (par[i] === i ? i : (par[i] = find(par[i])))
      const order = pts.map((_, i) => i).sort((a, b) => pts[a].x - pts[b].x)
      for (let a = 0; a < order.length; a++) for (let b = a + 1; b < order.length && pts[order[b]].x - pts[order[a]].x <= 2.6; b++) { const p = pts[order[a]], q = pts[order[b]]; if (Math.hypot(p.x - q.x, p.y - q.y) <= 2.6) par[find(order[a])] = find(order[b]) }
      const g = new Map<string, string[]>()
      s.connections.forEach((c: any, i: number) => { if (ci[i].length !== 2) return; const a = find(ci[i][0]), b = find(ci[i][1]); if (a === b) return; const k = [a, b].sort().join(":"); g.set(k, [...(g.get(k) ?? []), c.name]) })
      groups = [...g.values()].filter((v) => v.length >= 4).map((v, i) => ({ id: `B${i}`, names: v }))
    }
    if (!groups.length) continue
    busSamples++
    const obs = s.obstacles.map((o: any) => o.center).filter(Boolean)
    const interior = (p: any) => { const dirs = [0, 0, 0, 0]; for (const c of obs) { const dx = c.x - p.x, dy = c.y - p.y; if (Math.abs(dx) < 0.05 && Math.abs(dy) < 0.05) continue; if (Math.abs(dy) < 0.3 && dx > 0 && dx < 1.6) dirs[0] = 1; if (Math.abs(dy) < 0.3 && dx < 0 && dx > -1.6) dirs[1] = 1; if (Math.abs(dx) < 0.3 && dy > 0 && dy < 1.6) dirs[2] = 1; if (Math.abs(dx) < 0.3 && dy < 0 && dy > -1.6) dirs[3] = 1 } return dirs.every(Boolean) }
    for (const g of groups) {
      buses++
      const conns = s.connections.filter((c: any) => g.names.includes(c.name))
      const inBga = conns.some((c: any) => c.pointsToConnect.some(interior))
      const multi = conns.some((c: any) => c.pointsToConnect.length !== 2)
      const reason = inBga ? "bga" : multi ? "multipoint" : conns.length < 2 ? "tiny" : ""
      if (reason) { if (inBga) bga++; summary.push({ ds, sample, bus: g.id, lines: conns.length, skip: reason }); continue }
      applicable++
      const id = `${ds}__${sample}__${g.id}`
      writeFileSync(join(OUT, id + ".json"), JSON.stringify({ ...s, connections: conns, buses: [{ busId: g.id, connectionNames: conns.map((c: any) => c.name) }], differentialPairs: undefined }))
      summary.push({ ds, sample, bus: g.id, lines: conns.length, job: id })
    }
  }
  console.log(JSON.stringify({ ds, samples, busSamples, buses, bga, applicable }))
}
writeFileSync("/tmp/jobs-summary.json", JSON.stringify(summary))

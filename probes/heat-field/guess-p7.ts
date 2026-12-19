import { makeGrid, rasterize, edt, cellAt } from "./field"
import { shapesOf, LAYERS, busEnds } from "./board"
import { buildTapTreeRounds } from "./tree"
export async function guessP7(h = 0.5, forced: { pad: number; exit: { x: number; y: number } }[] = []) {
  const { srj } = await Bun.file(`${import.meta.dir}/out/p7.srj.json`).json()
  const layers = LAYERS(srj.layerCount)
  const bus0 = busEnds(srj, "STRIPS")[0]!
  // grid anchored so the row's centre is a cell centre: the trunk's last straight lands square on it
  const rcx = bus0.a.reduce((s: number, p: any) => s + p.x, 0) / bus0.a.length
  const off = (((rcx - h / 2 - srj.bounds.minX) % h) + h) % h
  const g = makeGrid({ ...srj.bounds, minX: srj.bounds.minX + off - h }, h, 1)
  const trace = 0.2, clearance = Math.max(srj.minTraceToPadEdgeClearance ?? 0.1, 0.15)
  const blocked = rasterize(g, shapesOf(srj, layers), trace / 2 + clearance, srj.outline, srj.minBoardEdgeClearance + trace / 2)
  const D = edt(g, blocked)
  const pass = new Uint8Array(g.n); for (let k = 0; k < g.n; k++) pass[k] = blocked[k] ? 0 : 1
  const bus = busEnds(srj, "STRIPS")[0]!
  // a halo round every pad of the bus: a guide passing closer than a tap's exit and jog blocks that pad's tap
  const halo = new Float32Array(g.n)
  const R = +(process.env.HALO ?? 2.2)
  for (const p of [...bus0.b]) {
    const r = Math.ceil(R / h), k0 = cellAt(g, p), i0 = k0 % g.nx, j0 = Math.floor(k0 / g.nx)
    for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) {
      const i = i0 + di, j = j0 + dj
      if (i < 0 || j < 0 || i >= g.nx || j >= g.ny) continue
      if (Math.hypot(di, dj) * h <= R) halo[j * g.nx + i] = Math.max(halo[j * g.nx + i]!, +(process.env.HALOC ?? 3))
    }
  }
  const t0 = performance.now()
  const tree = buildTapTreeRounds({ g, pass, D, row: bus.a, taps: bus.b, pitch: 0.4, maxUncoupled: 14, bendCost: 5, forced, extra: halo }, +(process.env.ROUNDS ?? 4), (r, o) => console.error(`round ${r}: overflow ${o.overflow.length} cells, ${o.overflow.reduce((s, x) => s + x.need - x.have, 0).toFixed(1)} mm`))
  return { srj, g, blocked, D, tree, ms: performance.now() - t0, bus }
}
if (import.meta.main) {
  const r = await guessP7()
  console.log("ms", Math.round(r.ms), r.tree.stats, "overflow", r.tree.overflow.length)
  console.log(JSON.stringify({ path: r.tree.path, branches: r.tree.branches }))
}

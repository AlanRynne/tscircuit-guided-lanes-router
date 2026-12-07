// Probe (Phase 2 E): plan auto fixtures with variants of tree options; print metrics and time.
import { allFixtures } from "../examples/fixtures"
import { renderWithLanes } from "../tests/fixtures/harness"

const ids = (process.argv[2] ?? "DIRECT-AUTO,MATRIX-AUTO").split(",")
const variant = JSON.parse(process.argv[3] ?? "{}")
for (const id of ids) {
  const f = allFixtures.find((x) => x.id === id)!
  const bundles = f.bundles.map((b) => (b.tree ? { ...b, tree: { ...(b.tree === "auto" ? {} : b.tree), ...variant } } : b))
  const t0 = performance.now()
  const r = await renderWithLanes(f.board, bundles as any)
  const ms = performance.now() - t0
  for (const b of r.report?.bundles ?? []) {
    const det = b.lanes.map((l: any) => l.detour)
    console.log("setup ms", Math.round((globalThis as any).ST)); (globalThis as any).ST = 0
    console.log("validate ms", Math.round((globalThis as any).VT ?? 0), (globalThis as any).VN); (globalThis as any).VT = 0; (globalThis as any).VN = 0
    console.log(JSON.stringify({ id, variant, ms: Math.round(ms), total: +b.totalLength.toFixed(1), bends: b.bends, maxDetour: +Math.max(...det).toFixed(3), cost: b.tree?.cost?.toFixed(1), drc: r.drc.length, errors: r.errors.length }))
  }
  if (!r.report?.bundles?.length) console.log(id, "no report", r.errors.map((e: any) => e.message).slice(0, 2))
}

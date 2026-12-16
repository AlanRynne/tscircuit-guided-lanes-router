import { allFixtures } from "../../examples/fixtures"
import { renderWithLanes } from "../../tests/fixtures/harness"
import { writeFileSync } from "node:fs"
for (const id of ["TAPER-OFF", "TAPER-3", "TAPER-1"]) {
  const f = allFixtures.find((x) => x.id === id)!
  const r = await renderWithLanes(f.board, f.bundles, f.options)
  const t = r.traces.find((t: any) => t.connection_name === "source_trace_0")
  console.log(id, r.report!.bundles[0]!.totalLength.toFixed(1), JSON.stringify(t.route.slice(0, 4).map((p: any) => [+p.x.toFixed(2), +p.y.toFixed(2)])), "drc", r.drc.length)
  writeFileSync(import.meta.dir + `/out/${id}.json`, JSON.stringify(r.circuitJson))
}

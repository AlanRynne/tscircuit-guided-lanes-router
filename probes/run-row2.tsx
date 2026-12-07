import { dualRowFixtures } from "../examples/dualrow"
import { renderWithLanes } from "../tests/fixtures/harness"
import { writePcbSnapshot } from "../tests/fixtures/snapshot"
for (const f of dualRowFixtures) {
  if (process.argv[2] && !process.argv[2].split(",").includes(f.id)) continue
  const r = await renderWithLanes(f.board, f.bundles, f.options)
  const err = r.errors.find((e) => /^[A-Z_]+ in bundle/.test(e.message ?? ""))
  console.log(f.id, err ? err.message.slice(0, 300) : "routed", "| traces", r.traces.length, "vias", r.circuitJson.filter((e) => e.type === "pcb_via").length, "drc", r.drc.length, r.drc.slice(0, 2).map((e: any) => e.message).join(" / "))
  if (r.report) for (const b of r.report.bundles) console.log("   ", b.bundle, "skew", b.skew.toFixed(3), b.lanes.map((l) => l.length.toFixed(2)).join(" "))
  writePcbSnapshot(r.circuitJson, `/tmp/${f.id}.svg`)
}

import { allFixtures } from "../examples/fixtures"
import { renderWithLanes } from "../tests/fixtures/harness"
import { writePcbSnapshot } from "../tests/fixtures/snapshot"
const only = process.argv[2]
for (const f of allFixtures) {
  if (only && !only.split(",").includes(f.id)) continue
  const r = await renderWithLanes(f.board, f.bundles, f.options, f.withCircuit)
  const lane = r.errors.find((e) => /^[A-Z_]+ in bundle/.test(e.message ?? ""))
  const drc = r.drc.filter((e: any) => !/not connected/.test(e.message))
  const rep = r.report?.bundles.map((b) => `skew=${b.skew.toFixed(3)} path=${b.pathSkew.toFixed(3)} local=${b.localSkew.toFixed(3)} bumps=${b.bumps} unc=${Math.max(...b.lanes.map((l) => Math.max(l.uncoupledStart, l.uncoupledEnd))).toFixed(2)}`).join("; ")
  console.log(`${f.id.padEnd(5)} ${lane ? lane.message.slice(0, 150) : "routed " + rep} | other errors: ${r.errors.length - (lane ? 1 : 0)} | drc: ${drc.map((e: any) => e.message).slice(0, 2).join(" / ")}`)
  writePcbSnapshot(r.circuitJson, `snapshots/${f.id}.svg`, { path: `screenshots/fixtures/${f.id}.png`, width: 1200 })
}

import { renderWithLanes } from "../../tests/fixtures/harness"
import { writePcbSnapshot } from "../../tests/fixtures/snapshot"
import { fixtures } from "./fixtures"
const tag = process.argv[2] ?? "after"
const pins = { LA1: [1, 2, 3, 4, 5, 6], LA2: [1, 2, 3, 4, 5, 6], ...JSON.parse(process.argv[3] ?? "{}") }
for (const f of fixtures(pins)) {
  const r = await renderWithLanes(f.board, f.bundles, f.options)
  const lane = r.errors.find((e: any) => /in bundle/.test(e.message ?? ""))
  const drc = r.drc.filter((e: any) => !/not connected/.test(e.message))
  const b = r.report?.bundles[0]
  console.log(`${f.id}: ${lane ? lane.message.slice(0, 400) : `routed, vias ${b?.viaRows?.length ?? 0} rows, skew ${b?.skew.toFixed(3)}`} | drc ${drc.length}: ${drc.map((e: any) => e.message).slice(0, 3).join(" / ")}`)
  writePcbSnapshot(r.circuitJson, `/tmp/la/${f.id}-${tag}.svg`, { path: `/tmp/la/${f.id}-${tag}.png`, width: 1400 })
}

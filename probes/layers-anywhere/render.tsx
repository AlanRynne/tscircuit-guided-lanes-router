/** Render the LA fixtures and crop each to its bus: bun probes/layers-anywhere/render.tsx [tag] */
import { renderWithLanes } from "../../tests/fixtures/harness"
import { writePcbSnapshot } from "../../tests/fixtures/snapshot"
import { layerTreeFixtures } from "../../examples/layers-anywhere"
import { crop } from "./crop"
const tag = process.argv[2] ?? "after"
for (const f of layerTreeFixtures) {
  const r = await renderWithLanes(f.board, f.bundles, f.options)
  const lane = r.errors.find((e: any) => /in bundle/.test(e.message ?? ""))
  const drc = r.drc.filter((e: any) => !/not connected/.test(e.message))
  const b = r.report?.bundles[0]
  console.log(`${f.id}: ${lane ? lane.message.slice(0, 300) : `routed, ${b?.viaRows?.length ?? 0} via rows, warnings: ${b?.warnings?.join(" / ") ?? ""}`} | drc ${drc.length}`)
  writePcbSnapshot(r.circuitJson, `/tmp/la/${f.id}-${tag}.svg`)
  await crop(`/tmp/la/${f.id}-${tag}.svg`, `/tmp/la/${f.id}-${tag}.png`, 80, 45, f.id === "LA1" ? { x0: -36, x1: 32, y0: -10, y1: 9 } : { x0: -38, x1: 32, y0: -9, y1: 19 })
}

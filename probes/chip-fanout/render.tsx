/**
 * Render the CHIP-FANOUT fixtures before (path: "auto" alone, as on dev) and after (fanout: "auto"):
 * bun probes/chip-fanout/render.tsx [outdir]. Writes <id>-before.png and <id>-after.png, cropped round the board.
 */
import { mkdirSync } from "node:fs"
import { chipFanoutFixtures } from "../../examples/chip-fanout"
import { renderWithLanes } from "../../tests/fixtures/harness"
import { writePcbSnapshot } from "../../tests/fixtures/snapshot"
import { crop } from "../crop"
const out = process.argv[2] ?? "/tmp/chip-fanout"
mkdirSync(out, { recursive: true })
for (const f of chipFanoutFixtures) {
  for (const [tag, bundles] of [
    ["before", f.bundles.map(({ fanout, ...b }: any) => b)],
    ["after", f.bundles],
  ] as const) {
    const t0 = performance.now()
    const r = await renderWithLanes(f.board, bundles as any, f.options)
    const ms = performance.now() - t0
    const err = r.errors.find((e: any) => /in bundle/.test(e.message ?? ""))
    const drc = r.drc.length
    const vias = r.circuitJson.filter((e: any) => e.type === "pcb_via").length
    const what = tag === "before" ? 'path: "auto"' : 'path: "auto", fanout: "auto"'
    const title = `${f.id} ${tag} (${what}): ${err ? `refused, ${err.message.split(" in bundle")[0]}` : `routed, ${drc ? `${drc} DRC errors` : "DRC clean"}, ${vias} vias, ${(ms / 1000).toFixed(1)} s`}`
    console.log(title)
    writePcbSnapshot(r.circuitJson, `${out}/${f.id}-${tag}.svg`)
    await crop(`${out}/${f.id}-${tag}.svg`, `${out}/${f.id}-${tag}.png`, 44, 30, { x0: -16, x1: 16, y0: -12, y1: 12 }, 1200, title)
  }
}

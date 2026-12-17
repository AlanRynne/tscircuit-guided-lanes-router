/**
 * A PCB picture of a fixture with its guides drawn on top (yellow), as every routing image from this router must
 * have (project rule). Renders the fixture through tscircuit and writes a PNG (and the SVG beside it).
 *
 *   bun scripts/guides-snapshot.tsx <FIXTURE-ID> <out.png> [--written] [--width 1000]
 *
 * By default the guides drawn are the ones each bus was routed on (report.guides); --written draws the fixture's
 * guides as written. `overlayGuides` is exported for scripts that render their own boards.
 */
import { allFixtures } from "../examples/fixtures"
import { renderWithLanes } from "../tests/fixtures/harness"
import { writePcbSnapshot } from "../tests/fixtures/snapshot"
import type { BundleInput } from "../src"

/** Circuit JSON with each guide (its path, and each part's path) added as a yellow pcb_note_path. */
export function overlayGuides(circuitJson: any[], guides: BundleInput[], color = "#ffee00"): any[] {
  const lines = guides.flatMap((g, i) =>
    [Array.isArray(g.path) ? g.path : undefined, ...(g.parts ?? []).map((p) => p.path), ...(g.branches ?? [])]
      .filter((l): l is { x: number; y: number }[] => Array.isArray(l) && l.length > 1)
      .map((l, k) => ({ type: "pcb_note_path", pcb_note_path_id: `guide_${i}_${k}`, route: l.map((p) => ({ x: p.x, y: p.y })), stroke_width: 0.45, color })),
  )
  return [...circuitJson, ...lines]
}

if (import.meta.main) {
  const [id, out, ...rest] = process.argv.slice(2)
  const f = allFixtures.find((x) => x.id === id)
  if (!f || !out) {
    console.error(`usage: bun scripts/guides-snapshot.tsx <FIXTURE-ID> <out.png> [--written] [--width N]${id && !f ? `\nno fixture ${id}` : ""}`)
    process.exit(2)
  }
  const at = rest.indexOf("--width")
  const width = at >= 0 ? Number(rest[at + 1]) : 1000
  const r = await renderWithLanes(f.board, f.bundles, f.options, f.withCircuit)
  const guides = rest.includes("--written") || !r.report?.guides ? f.bundles : r.report.guides
  writePcbSnapshot(overlayGuides(r.circuitJson, guides), out.replace(/\.png$/, ".svg"), { path: out, width })
  console.log(`wrote ${out}${r.report?.issues?.length ? ` (${r.report.issues.map((i) => `${i.id} ${i.code}`).join(", ")})` : ""}`)
}

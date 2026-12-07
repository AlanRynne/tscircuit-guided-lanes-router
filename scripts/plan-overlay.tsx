import { allFixtures } from "../examples/fixtures"
import { renderWithLanes } from "../tests/fixtures/harness"
import { writePcbSnapshot } from "../tests/fixtures/snapshot"
import type { Pt } from "../src/geometry"

/**
 * Render a fixture with the lines behind its routing drawn on top: the guides it was given (dashed
 * yellow), the trunk and branches the planner chose (cyan), and where each line taps the tree (white
 * dots). Usage: bun scripts/plan-overlay.tsx <fixture id> <out.png>
 */
const [id, out] = process.argv.slice(2)
const f = allFixtures.find((x) => x.id === id)
if (!f || !out) {
  console.error("usage: bun scripts/plan-overlay.tsx <fixture id> <out.png>")
  process.exit(1)
}
const r = await renderWithLanes(f.board, f.bundles, f.options, f.withCircuit)
let k = 0
const notes: any[] = []
const line = (a: Pt, b: Pt, color: string, width: number, dashed = false) =>
  notes.push({ type: "pcb_note_line", pcb_note_line_id: `ov_${k++}`, x1: a.x, y1: a.y, x2: b.x, y2: b.y, stroke_width: width, color, is_dashed: dashed })
const poly = (pts: Pt[], color: string, width: number, dashed = false) => pts.slice(1).forEach((b, i) => line(pts[i]!, b, color, width, dashed))
const dot = (c: Pt, color: string, r = 0.45) => line(c, { x: c.x + 1e-3, y: c.y }, color, 2 * r)
const text = (at: Pt, s: string, color: string) =>
  notes.push({ type: "pcb_note_text", pcb_note_text_id: `ov_${k++}`, anchor_position: at, text: s, font_size: 2, color, anchor_alignment: "bottom_left" })

const GUIDE = "#ffd400"
const TREE = "#00e5ff"
const TAP = "#ffffff"
f.bundles.forEach((b, i) => {
  const tree = r.report?.bundles[i]?.tree
  if (tree) {
    for (const br of tree.branches) poly(br, TREE, 0.35)
    poly(tree.path, TREE, 0.5)
  }
  // The drawn guides on top, dashed, so both show where they coincide.
  if (b.path) poly(b.path, GUIDE, 0.3, !!tree)
  for (const br of b.branches ?? []) poly(br, GUIDE, 0.3, !!tree)
  for (const t of Object.values(tree?.tapPoints ?? b.tapPoints ?? {})) dot(t, TAP)
})

const xs = r.circuitJson.find((e) => e.type === "pcb_board")
const left = { x: xs.center.x - xs.width / 2 + 3, y: xs.center.y + xs.height / 2 - 4 }
const planned = r.report?.bundles.some((x) => x.tree) ?? false
const legend: [string, string][] = planned
  ? [["- - guide drawn", GUIDE], ["— tree planned (trunk thick)", TREE], ["•  tap points", TAP]]
  : [["— path and branches, used as drawn", GUIDE]]
legend.forEach(([s, color], i) => text({ x: left.x, y: left.y - 3.5 * i }, s, color))
writePcbSnapshot([...r.circuitJson, ...notes], out.replace(/\.png$/, ".svg"), { path: out, width: 2400 })
console.log(id, "errors", r.errors.length, "drc", r.drc.length, "tree", !!r.report?.bundles[0]?.tree)

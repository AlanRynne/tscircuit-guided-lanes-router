/**
 * Contact sheet of the staged buses: one panel per board, our copper with the guides the router used drawn on top
 * (orange). `bun --no-install bench/designer/contact.ts [runDir] [out.png]`, after a run.
 */
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { DATA } from "./fetch"
import { CASES } from "./cases"
import { boxOf, guidePoints, pcbPng, sheet } from "./picture"

const dir = process.argv[2] ?? join(DATA, "designer-run")
const out = process.argv[3] ?? join(dir, "contact-sheet.png")
const panels: { title: string; png: Buffer }[] = []
for (const c of CASES) {
  const prefix = join(dir, "runs", c.id, "guided")
  if (!existsSync(`${prefix}.cj.json`)) continue
  const cj = JSON.parse(readFileSync(`${prefix}.cj.json`, "utf8"))
  const run = JSON.parse(readFileSync(`${prefix}.json`, "utf8"))
  // A guide split into parts (sub-buses) draws each part's path.
  const guides = (run.report?.guides ?? []).flatMap((g: any) => (Array.isArray(g.path) ? [g] : (g.parts ?? []).filter((p: any) => Array.isArray(p.path)).map((p: any) => ({ ...g, parts: undefined, path: p.path }))))
  const refused = Object.entries(run.lanes?.buses ?? {})
    .filter(([, b]: any) => (b.issues ?? []).some((i: any) => i.severity === "error"))
    .map(([n, b]: any) => `${n} ${b.issues.find((i: any) => i.severity === "error").code}`)
  const pts = guides.flatMap(guidePoints)
  const box = pts.length ? boxOf(pts, 6) : undefined
  const title = `${c.id}: ${(run.report?.guides ?? []).length - refused.length} routed${refused.length ? `; refused: ${refused.join(", ")}` : ""}`
  panels.push({ title, png: pcbPng(cj, { box, routed: guides, width: 900 }) })
}
for (let i = 0; i < panels.length; i += 3) sheet(out.replace(/\.png$/, `-${i / 3 + 1}.png`), panels.slice(i, i + 3), "Designer benchmark: our copper, guides used in orange")
console.log(`wrote ${Math.ceil(panels.length / 3)} sheet(s) next to ${out}`)

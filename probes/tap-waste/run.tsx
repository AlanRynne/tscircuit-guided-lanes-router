import { cases } from "./boards"
import { renderWithLanes } from "../../tests/fixtures/harness"
import { writePcbSnapshot } from "../../tests/fixtures/snapshot"
import { writeFileSync, mkdirSync } from "node:fs"
const only = process.argv[2]
const O = import.meta.dir + "/out"; mkdirSync(O, { recursive: true })
for (const c of cases) {
  if (only && !only.split(",").includes(c.id)) continue
  const t = performance.now()
  const r = await renderWithLanes(c.board, c.bundles)
  const lane = r.errors.find((e) => /bundle/.test(e.message ?? ""))
  const drc = r.drc.filter((e: any) => !/not connected/.test(e.message))
  console.log(c.id, ((performance.now() - t) / 1000).toFixed(1) + "s", lane ? lane.message.slice(0, 300) : "routed", "drc", drc.length, drc.slice(0,2).map((d:any)=>d.message))
  writeFileSync(`${O}/${c.id}.json`, JSON.stringify(r.circuitJson))
  writePcbSnapshot(r.circuitJson, `${O}/${c.id}.svg`, { path: `${O}/${c.id}.png`, width: 1000 })
}

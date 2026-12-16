// Route probe boards with `tee`; print the tee report, DRC and copper length.
import { cases } from "./boards"
import { renderWithLanes } from "../../tests/fixtures/harness"
import { writePcbSnapshot } from "../../tests/fixtures/snapshot"
import { writeFileSync, mkdirSync } from "node:fs"
const O = import.meta.dir + "/out"
mkdirSync(O, { recursive: true })
const [ids, modes] = [process.argv[2]!.split(","), (process.argv[3] ?? "start").split(",")]
for (const id of ids)
  for (const m of modes) {
    const c = cases.find((x) => x.id === id)!
    const tee = m === "off" ? false : m === "both" ? true : (m as "start" | "end")
    const r = await renderWithLanes(c.board, c.bundles.map((b) => ({ ...b, tee })))
    const lane = r.errors.find((e) => /bundle/.test(e.message ?? ""))
    const out = `${id}__tee-${m}`
    const b = r.report?.bundles[0]
    console.log(out, lane ? lane.message.slice(0, 250) : "routed", "drc", r.drc.length, r.drc.slice(0, 2).map((d: any) => d.message), JSON.stringify(b?.tee)?.slice(0, 300), "len", b?.length)
    writeFileSync(`${O}/${out}.json`, JSON.stringify(r.circuitJson))
    writePcbSnapshot(r.circuitJson, `${O}/${out}.svg`, { path: `${O}/${out}.png`, width: 1000 })
  }

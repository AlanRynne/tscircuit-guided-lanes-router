// Route the probe boards through the router with taper settings; print the taper report and DRC.
import { cases } from "./boards"
import { renderWithLanes } from "../../tests/fixtures/harness"
import { writePcbSnapshot } from "../../tests/fixtures/snapshot"
import { writeFileSync, mkdirSync } from "node:fs"
const O = import.meta.dir + "/out"
mkdirSync(O, { recursive: true })
const [ids, tapers] = [process.argv[2]!.split(","), (process.argv[3] ?? "3").split(",")]
for (const id of ids)
  for (const tp of tapers) {
    const c = cases.find((x) => x.id === id)!
    const taper = tp === "off" ? false : Number(tp)
    const r = await renderWithLanes(c.board, c.bundles.map((b) => ({ ...b, taper })))
    const lane = r.errors.find((e) => /bundle/.test(e.message ?? ""))
    const out = `${id}__t${tp}`
    const t = r.report?.bundles[0]?.taper
    console.log(out, lane ? lane.message.slice(0, 250) : "routed", "drc", r.drc.length, r.drc.slice(0, 2).map((d: any) => d.message), JSON.stringify(t)?.slice(0, 400))
    writeFileSync(`${O}/${out}.json`, JSON.stringify(r.circuitJson))
    writePcbSnapshot(r.circuitJson, `${O}/${out}.svg`, { path: `${O}/${out}.png`, width: 1000 })
  }

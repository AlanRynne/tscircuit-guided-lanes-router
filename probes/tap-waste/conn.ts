import { runAllRoutingChecks } from "@tscircuit/checks"
import { readFileSync } from "node:fs"
for (const id of process.argv.slice(2)) {
  const cj = JSON.parse(readFileSync(`probes/tap-waste/out/${id}.json`, "utf8"))
  const d = await runAllRoutingChecks(cj)
  console.log(id, d.length, d.slice(0,2).map((e:any)=>e.message))
}

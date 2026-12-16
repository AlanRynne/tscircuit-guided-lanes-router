import { readFileSync } from "node:fs"
import { writePcbSnapshot } from "../../tests/fixtures/snapshot"
const O = import.meta.dir + "/out"
for (const id of process.argv.slice(2)) writePcbSnapshot(JSON.parse(readFileSync(`${O}/${id}.json`, "utf8")), `${O}/hi/${id}.svg`, { path: `${O}/hi/${id}.png`, width: 2000 })

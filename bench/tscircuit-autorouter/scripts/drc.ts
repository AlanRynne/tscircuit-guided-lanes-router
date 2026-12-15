import { readFileSync } from "fs"
import { evaluateRelaxedDrc } from "/tmp/ext/ar/lib/testing/evaluate-relaxed-drc"
const [inFile, routedFile] = process.argv.slice(2)
const input = JSON.parse(readFileSync(inFile, "utf8"))
const routed = JSON.parse(readFileSync(routedFile, "utf8"))
const { errors } = evaluateRelaxedDrc({ inputSrj: input, srjWithPointPairs: input, routedTraces: routed.traces })
const types: Record<string, number> = {}
for (const e of errors as any[]) types[e.type ?? e.error_type ?? "?"] = (types[e.type ?? e.error_type ?? "?"] ?? 0) + 1
console.log(JSON.stringify({ drcErrors: errors.length, types, first: (errors as any[]).slice(0, 3).map((e) => e.message) }))

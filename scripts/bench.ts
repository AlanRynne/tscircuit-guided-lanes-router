/**
 * The benchmark: bun run bench [--baseline] [--gate <phase>]
 *
 * Renders every board the site shows (cached in site/.cache, so unchanged boards are free), computes the
 * plan's measures on the benchmark boards, prints them with each phase's gate, and writes bench/latest.json.
 *   --baseline     also write bench/baseline.json (commit it: it is the published baseline)
 *   --gate <n>     exit 1 unless phase n's gate passes (the nightly run uses --gate 1)
 */
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { collect } from "./site/collect"
import { benchmark, benchText } from "./site/bench"
import { ROOT } from "./site/jobs"

const args = process.argv.slice(2)
const gateAt = args.indexOf("--gate")
const gate = gateAt >= 0 ? Number(args[gateAt + 1]) : undefined

const b = benchmark(await collect())
console.log(`\n${benchText(b)}`)
mkdirSync(join(ROOT, "bench"), { recursive: true })
const json = `${JSON.stringify(b, null, 1)}\n`
writeFileSync(join(ROOT, "bench/latest.json"), json)
if (args.includes("--baseline")) writeFileSync(join(ROOT, "bench/baseline.json"), json)
if (gate !== undefined) {
  const g = b.gates.find((x) => x.phase === gate)
  if (!g) throw new Error(`no gate for phase ${gate}`)
  process.exit(g.pass ? 0 : 1)
}
process.exit(0)

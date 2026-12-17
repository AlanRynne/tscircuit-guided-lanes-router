/**
 * The benchmark: bun run bench [--baseline] [--gate <phase>]
 *
 * Renders every board the site shows (cached in site/.cache, so unchanged boards are free), computes the
 * plan's measures on the benchmark boards, prints them with each phase's gate, and writes bench/latest.json.
 *   --baseline     also write bench/baseline.json (commit it: it is the published baseline)
 *   --gate <n>     exit 1 unless phase n's gate passes; repeat for several (the nightly run uses --gate 1 --gate 5).
 *                  Gate 5 is guide quality against bench/baseline.json (D-021).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { collect } from "./site/collect"
import { benchmark, benchText } from "./site/bench"
import { ROOT } from "./site/jobs"

const args = process.argv.slice(2)
const gates = args.flatMap((a, i) => (a === "--gate" ? [Number(args[i + 1])] : []))
const basePath = join(ROOT, "bench/baseline.json")
const baseline = existsSync(basePath) ? JSON.parse(readFileSync(basePath, "utf8")) : undefined

const b = benchmark(await collect(), baseline)
console.log(`\n${benchText(b)}`)
mkdirSync(join(ROOT, "bench"), { recursive: true })
const json = `${JSON.stringify(b, null, 1)}\n`
writeFileSync(join(ROOT, "bench/latest.json"), json)
if (args.includes("--baseline")) writeFileSync(join(ROOT, "bench/baseline.json"), json)
for (const gate of gates) {
  const g = b.gates.find((x) => x.phase === gate)
  if (!g) throw new Error(`no gate for phase ${gate}`)
  if (!g.pass) process.exit(1)
}
process.exit(0)

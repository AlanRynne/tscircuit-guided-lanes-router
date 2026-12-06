/**
 * Build the static site into site/dist/: bun scripts/build-site.tsx  (bun run site)
 *
 * 1. Render every example three ways in separate processes (reference tree, guided-lanes,
 *    tscircuit's default autorouter, with a timeout) and cache the output by input hash.
 * 2. Write the pages, then check every link and image.
 * Unchanged inputs reuse the cache in site/.cache, so a rebuild after editing only the pages takes seconds.
 */
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs"
import { join } from "node:path"
import { collect } from "./site/collect"
import { checkLinks } from "./site/check-links"
import { Site } from "./site/html"
import { buildPages } from "./site/pages"
import { ROOT } from "./site/jobs"

const t0 = performance.now()
const out = join(ROOT, "site/dist")
rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })

const results = await collect()
console.log(`rendered in ${Math.round((performance.now() - t0) / 1000)} s`)

cpSync(join(ROOT, "site/static"), out, { recursive: true })
const site = new Site(out, results)
buildPages(site)
await Bun.write(join(out, ".nojekyll"), "")

const problems = checkLinks(out)
if (problems.length) {
  console.error(`\n${problems.length} broken link(s):\n${problems.slice(0, 50).join("\n")}`)
  process.exit(1)
}
const n = site.pages.size
const failed = results.filter((r) => r.error)
console.log(`site/dist: ${n} pages, ${results.length} boards${failed.length ? `, ${failed.length} could not render: ${failed.map((r) => r.entry.key).join(", ")}` : ""}, links ok, ${Math.round((performance.now() - t0) / 1000)} s`)
process.exit(existsSync(join(out, "index.html")) ? 0 : 1)

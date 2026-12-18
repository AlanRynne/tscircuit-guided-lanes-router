/**
 * Fetch the real boards the designer benchmark uses into .bench-data/ (gitignored), at pinned commits.
 *
 *   bun bench/designer/fetch.ts
 *
 * srj13 (MIT, github.com/tscircuit/dataset-srj13) holds whole tscircuit boards: a placement JSON per board and the
 * renderer that turns it into JSX. srj12 (MIT, github.com/tscircuit/dataset-srj12-bus-routing) holds ten small
 * connector-to-connector boards as .circuit.tsx files. We patch two things so they render with our core and our phase:
 *   - export renderComponent (we build the <board> ourselves: buses, phases, routing on);
 *   - drop its package.json, so bun resolves react/core from this repo instead of auto-installing other versions;
 *   - srj12's headers: gender "unpopulated" becomes "female" (core 0.0.2536 accepts only male | female).
 */
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { $ } from "bun"

const ROOT = join(import.meta.dir, "../..")
export const DATA = join(ROOT, ".bench-data")

export const SOURCES = {
  srj13: { repo: "https://github.com/tscircuit/dataset-srj13.git", commit: "56db70039aeb28a76540fe951b5a96be60f9e949" },
  srj12: { repo: "https://github.com/tscircuit/dataset-srj12-bus-routing.git", commit: "ba82f86a7d1288566b7144eb8661ad2549c5f328" },
} as const

async function fetchOne(name: keyof typeof SOURCES) {
  const { repo, commit } = SOURCES[name]
  const dir = join(DATA, name)
  const stamp = join(dir, ".commit")
  if (existsSync(stamp) && readFileSync(stamp, "utf8").trim() === commit) return dir
  rmSync(dir, { recursive: true, force: true })
  await $`git clone -q ${repo} ${dir}`
  await $`git -C ${dir} checkout -q ${commit}`
  rmSync(join(dir, ".git"), { recursive: true, force: true })
  for (const f of ["package.json", "bun.lock", "tsconfig.json"]) rmSync(join(dir, f), { force: true })
  const r = join(dir, "src/renderDatasetCircuit.tsx")
  if (existsSync(r)) writeFileSync(r, readFileSync(r, "utf8").replace("const renderComponent =", "export const renderComponent ="))
  // srj12 headers use gender="unpopulated", which core 0.0.2536 refuses (male | female only); the pads are the same.
  if (name === "srj12")
    for (const n of readdirSync(join(dir, "circuits"))) {
      const f = join(dir, "circuits", n, `${n}.circuit.tsx`)
      if (existsSync(f)) writeFileSync(f, readFileSync(f, "utf8").replaceAll('gender="unpopulated"', 'gender="female"'))
    }
  writeFileSync(stamp, `${commit}\n`)
  return dir
}

if (import.meta.main) for (const k of Object.keys(SOURCES) as (keyof typeof SOURCES)[]) console.log(await fetchOne(k))
export { fetchOne }

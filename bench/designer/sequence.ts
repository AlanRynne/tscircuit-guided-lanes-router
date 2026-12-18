/**
 * The bus-by-bus workflow on one srj13 case (Alan, 18 Dec 2026): route one bus at a time with our phase only,
 * fix its lanes with the mechanical fixes it returns until it routes, lock it (the guide it returned goes into every
 * later run), then move on to the next bus. No default autorouter anywhere.
 *
 *   bun --no-install bench/designer/sequence.ts <case> [--order A,B,...] [--max 6] [--timeout 1800] [--out dir]
 *
 * Writes <out>/seq/<case>/NN-<bus>-rR.{json,cj.json} (one per run) and <out>/seq/<case>/sequence.json (the steps).
 * A bus whose only fixes are design questions is left for the designer (never answered here) and skipped.
 */
import { spawn } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { CASES } from "./cases"
import { DATA } from "./fetch"

const args = process.argv.slice(2)
const opt = (f: string) => (args.includes(f) ? args[args.indexOf(f) + 1] : undefined)
const caseId = args.find((a, i) => !a.startsWith("--") && !(args[i - 1] ?? "").startsWith("--"))!
const c = CASES.find((x) => x.id === caseId)
if (!c || c.source.kind !== "srj13") throw new Error(`need an srj13 case, got ${caseId}`)
const MAX = Number(opt("--max") ?? 6)
const TIMEOUT = Number(opt("--timeout") ?? 1800)
const dir = join(opt("--out") ?? join(DATA, "designer-run"), "seq", c.id)
mkdirSync(dir, { recursive: true })
// The case's bus order unless --order gives one (a designer routes the widest, hardest buses first).
const order = opt("--order")?.split(",") ?? c.source.buses.map((b) => b.name)

const WORKER = join(import.meta.dir, "worker.tsx")
const ROOT = join(import.meta.dir, "../..")

function render(prefix: string, bundles: any[]): Promise<any> {
  if (existsSync(`${prefix}.json`) && args.includes("--reuse")) return Promise.resolve(JSON.parse(readFileSync(`${prefix}.json`, "utf8")))
  writeFileSync(`${prefix}.bundles.json`, JSON.stringify(bundles))
  // Locked buses go in as saved routes (the lanes-file entry they returned): replayed as they were, the lock.
  writeFileSync(`${prefix}.saved.json`, JSON.stringify(saved))
  return new Promise((done) => {
    const p = spawn("bun", ["--no-install", WORKER, c!.id, "guided", prefix, `${prefix}.bundles.json`], {
      cwd: ROOT,
      stdio: ["ignore", "ignore", "pipe"],
      // The whole board stays staged on every run: a returned guide names its lines by source_trace ids, and those
      // change when the set of staged buses changes (18 Dec finding). Buses with no bundle are just left unrouted.
      env: { ...process.env, GL_SAVED: `${prefix}.saved.json` },
    })
    let err = ""
    p.stderr.on("data", (d) => (err = (err + d).slice(-2000)))
    const t = setTimeout(() => p.kill("SIGKILL"), TIMEOUT * 1000)
    p.on("exit", () => {
      clearTimeout(t)
      done(existsSync(`${prefix}.json`) ? JSON.parse(readFileSync(`${prefix}.json`, "utf8")) : { fatal: `no result (timeout ${TIMEOUT} s or crash): ${err.slice(-400)}` })
    })
  })
}

const locked: Record<string, any> = {} // bus -> the guide it returned when it routed
const saved: Record<string, any> = {} // bus -> its lanes-file entry (guide, key, routes)
const steps: any[] = []
const save = () => writeFileSync(join(dir, "sequence.json"), JSON.stringify({ case: c.id, order, steps }, null, 1))

for (const [k, bus] of order.entries()) {
  let cfg: any = { bus, path: "auto", maxUncoupled: "15mm" }
  const tried = new Set<string>([JSON.stringify(cfg)])
  for (let r = 0; r < MAX; r++) {
    const bundles = [...Object.values(locked), cfg]
    const prefix = join(dir, `${String(k + 1).padStart(2, "0")}-${bus}-r${r}`)
    const t0 = Date.now()
    const out = await render(prefix, bundles)
    const entry = out.lanes?.buses?.[bus]
    const issues = (entry?.issues ?? []) as any[]
    const broken = Object.keys(locked).filter((b) => out.lanes?.buses?.[b]?.status !== "routed")
    const step: any = { k, bus, r, file: prefix.split("/").pop(), config: cfg, ms: Date.now() - t0, status: entry?.status ?? "fatal", stats: out.buses?.[bus], broken, issues, fatal: out.fatal }
    steps.push(step)
    save()
    console.log(`${k + 1}. ${bus} run ${r}: ${step.status}${broken.length ? ` (broke ${broken.join(",")})` : ""} ${Math.round(step.ms / 1000)} s`)
    if (entry?.status === "routed" && !broken.length) {
      locked[bus] = entry.guide
      saved[bus] = entry
      step.outcome = "locked"
      break
    }
    // The next mechanical fix this bus offers that hasn't been tried (errors first, as the fix loop does).
    const fixes = issues.filter((i) => i.severity === "error").flatMap((i) => (i.fixes ?? []).filter((f: any) => f.kind === "mechanical"))
    const next = fixes.map((f: any) => f.guide).find((g: any) => g && !tried.has(JSON.stringify(g)))
    if (!next) {
      step.outcome = broken.length ? "breaks locked buses" : fixes.length ? "fixes exhausted" : "needs the designer"
      break
    }
    tried.add(JSON.stringify(next))
    cfg = next
    if (r === MAX - 1) step.outcome = "out of runs"
  }
  save()
}
console.log(`locked ${Object.keys(locked).length} of ${order.length}: ${Object.keys(locked).join(", ")}`)

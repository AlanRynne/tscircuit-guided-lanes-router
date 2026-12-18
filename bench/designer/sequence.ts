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
// --seed <file>: start from buses locked in an earlier pass (a saved-routes file: bus -> lanes-file entry).
// --designer <file>: the designer's answers, bus -> the guide to route it with instead of path "auto".
if (opt("--seed")) for (const [b, e] of Object.entries(JSON.parse(readFileSync(opt("--seed")!, "utf8")) as Record<string, any>)) (saved[b] = e), (locked[b] = e.guide)
const designer: Record<string, any> = opt("--designer") ? JSON.parse(readFileSync(opt("--designer")!, "utf8")) : {}
const steps: any[] = []
const stepFile = opt("--steps") ?? "sequence.json"
const save = () => writeFileSync(join(dir, stepFile), JSON.stringify({ case: c.id, order, steps }, null, 1))

// An --order entry may be a group "A+B+C": those buses route together in one run (they negotiate space), each
// with its own fixes, and each locks as soon as it routes.
for (const [k, item] of order.entries()) {
  const group = item.split("+")
  for (const b of group) if (locked[b]) (delete locked[b], delete saved[b]) // a group entry re-routes a locked bus
  const cfgs: Record<string, any> = Object.fromEntries(group.map((b) => [b, designer[b] ?? { bus: b, path: "auto", maxUncoupled: "15mm" }]))
  const tried: Record<string, Set<string>> = Object.fromEntries(group.map((b) => [b, new Set([JSON.stringify(cfgs[b])])]))
  let open = [...group]
  for (let r = 0; r < MAX && open.length; r++) {
    const lockedBefore = Object.keys(locked)
    const bundles = [...Object.values(locked), ...open.map((b) => cfgs[b])]
    const prefix = join(dir, `${opt("--tag") ?? ""}${String(k + 1).padStart(2, "0")}-${group.join("+")}-r${r}`)
    const t0 = Date.now()
    const out = await render(prefix, bundles)
    const ms = Date.now() - t0
    const broken = lockedBefore.filter((b) => out.lanes?.buses?.[b]?.status !== "routed")
    const next: string[] = []
    for (const bus of open) {
      const entry = out.lanes?.buses?.[bus]
      const issues = (entry?.issues ?? []) as any[]
      const step: any = { k, bus, group: group.length > 1 ? group : undefined, r, file: prefix.split("/").pop(), config: cfgs[bus], ms, status: entry?.status ?? "fatal", stats: out.buses?.[bus], broken, issues, fatal: out.fatal }
      steps.push(step)
      console.log(`${k + 1}. ${bus} run ${r}: ${step.status}${broken.length ? ` (broke ${broken.join(",")})` : ""} ${Math.round(ms / 1000)} s`)
      if (entry?.status === "routed" && !broken.length) {
        locked[bus] = entry.guide
        saved[bus] = entry
        step.outcome = "locked"
        continue
      }
      // The next mechanical fix this bus offers that hasn't been tried (errors first, as the fix loop does).
      const fixes = issues.filter((i) => i.severity === "error").flatMap((i) => (i.fixes ?? []).filter((f: any) => f.kind === "mechanical"))
      const g = fixes.map((f: any) => f.guide).find((g: any) => g && !tried[bus]!.has(JSON.stringify(g)))
      if (!g) {
        step.outcome = broken.length ? "breaks locked buses" : fixes.length ? "fixes exhausted" : "needs the designer"
        continue
      }
      tried[bus]!.add(JSON.stringify(g))
      cfgs[bus] = g
      next.push(bus)
      if (r === MAX - 1) step.outcome = "out of runs"
    }
    open = next
    save()
  }
  save()
}
console.log(`locked ${Object.keys(locked).length} of ${order.length}: ${Object.keys(locked).join(", ")}`)

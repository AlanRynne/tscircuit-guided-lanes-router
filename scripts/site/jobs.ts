import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { createHash } from "node:crypto"
import type { Entry } from "./entries"

export const ROOT = resolve(import.meta.dir, "../..")
export const CACHE = join(ROOT, "site/.cache")

/** Cache entries (file names without extension) this build used; `pruneCache` removes the rest. */
const used = new Set<string>(["results-summary"])
const stem = (file: string) => file.replace(/^.*\//, "").replace(/\.[^.]+$/, "")

/** Remove cache entries this build didn't use, so a cache carried from commit to commit doesn't grow. */
export function pruneCache(): number {
  let n = 0
  for (const f of readdirSync(CACHE)) if (!used.has(stem(f))) (rmSync(join(CACHE, f), { recursive: true, force: true }), n++)
  return n
}

/**
 * Hash of everything a render depends on, so cached assets are reused only when nothing changed.
 * `withRouter: false` leaves out src/ and the guided-lanes measuring code: the bare board doesn't depend on them.
 */
export function sourceHash(withRouter = true): string {
  const h = createHash("sha256")
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      if (name === "out" || name === "node_modules" || name === ".cache" || name === "dist") continue
      const p = join(dir, name)
      const st = statSync(p)
      if (st.isDirectory()) walk(p)
      else if (/\.(tsx?|json|svg|kicad_mod|glb|step)$/.test(name)) h.update(p.slice(ROOT.length)).update(readFileSync(p))
    }
  }
  for (const d of [...(withRouter ? ["src"] : []), "examples", "mixer", "tests/fixtures"]) walk(join(ROOT, d))
  for (const f of ["worker.tsx", ...(withRouter ? ["plan.tsx", "guided-report.ts"] : []), "measure.ts", "extra.tsx"]) h.update(readFileSync(join(ROOT, "scripts/site", f)))
  h.update(readFileSync(join(ROOT, "bun.lock")))
  return h.digest("hex").slice(0, 12)
}

/**
 * Code hash for tscircuit's default-router render. Its board comes in through the bare render's `boardHash`
 * (the rendered board and what the lane phase was handed), so a new or edited fixture elsewhere doesn't re-run
 * the default router on every board: only this code, the lockfile (tscircuit's version) and its own board count.
 */
export function defaultRouterHash(): string {
  const h = createHash("sha256")
  for (const f of ["scripts/site/worker.tsx", "scripts/site/measure.ts", "src/geometry.ts", "tests/fixtures/snapshot.ts", "bun.lock"]) h.update(f).update(readFileSync(join(ROOT, f)))
  return h.digest("hex").slice(0, 12)
}

export type Status = "ok" | "partial" | "failed" | "timeout" | "crash"
export interface RunResult {
  /** Variant output, parsed from <prefix>.json; undefined when nothing was written. */
  data?: any
  svg?: string
  status: Status
  /** Seconds wall time of the process (for the build log). */
  wall: number
  cached: boolean
}

class Semaphore {
  private waiting: (() => void)[] = []
  constructor(private n: number) {}
  async acquire() {
    if (this.n > 0) {
      this.n--
      return
    }
    await new Promise<void>((r) => this.waiting.push(r))
  }
  release() {
    const w = this.waiting.shift()
    if (w) w()
    else this.n++
  }
}
export const slots = new Semaphore(Math.max(2, Math.min(4, (navigator as any).hardwareConcurrency ?? 4)))

export const log = (s: string) => console.log(s)

/** Spawn one worker with a timeout. Resolves true when it exited 0 before the deadline. */
async function spawn(args: string[], env: Record<string, string>, timeoutMs: number): Promise<"ok" | "timeout" | "crash"> {
  await slots.acquire()
  try {
    const proc = Bun.spawn(["bun", ...args], { cwd: ROOT, env: { ...process.env, ...env }, stdout: "ignore", stderr: "ignore" })
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      proc.kill(9)
    }, timeoutMs)
    const code = await proc.exited
    clearTimeout(timer)
    return timedOut ? "timeout" : code === 0 ? "ok" : "crash"
  } finally {
    slots.release()
  }
}

const keyFor = (global: string, parts: unknown[]) => createHash("sha256").update(global).update(JSON.stringify(parts)).digest("hex").slice(0, 10)

export async function runVariant(
  global: string,
  e: Entry,
  variant: "unrouted" | "guided" | "default",
  env: Record<string, string>,
  linesFile: string | undefined,
  timeoutMs: number,
): Promise<RunResult> {
  mkdirSync(CACHE, { recursive: true })
  // The lines file is the bare render's output; the key follows the board it describes. Its time (`ms`) is left
  // out, or every re-run of the bare render would re-run the renders after it. The default router's key takes only
  // the board's hash: what else the bare render records (guides, bundles) is for the guided render.
  let lines = ""
  if (linesFile && existsSync(linesFile)) {
    const { ms: _ms, ...u } = JSON.parse(readFileSync(linesFile, "utf8"))
    lines = variant === "default" && u.boardHash ? u.boardHash : createHash("sha256").update(JSON.stringify(u)).digest("hex")
  }
  const prefix = join(CACHE, `${e.key}-${variant}-${keyFor(global, [e.kind, e.id, variant, env, timeoutMs, lines])}`)
  used.add(stem(prefix))
  const read = (cached: boolean, wall: number): RunResult => {
    const data = existsSync(`${prefix}.json`) ? JSON.parse(readFileSync(`${prefix}.json`, "utf8")) : undefined
    const svg = existsSync(`${prefix}.svg`) ? `${prefix}.svg` : undefined
    return { data, svg, status: classify(variant, data), wall, cached }
  }
  if (existsSync(`${prefix}.json`)) {
    const cached = read(true, 0)
    // Timeouts are cached (they would only wait again); crashes are retried.
    if (!cached.data?.fatal || cached.data.timeout) return cached
  }
  const t0 = performance.now()
  const args = ["scripts/site/worker.tsx", e.kind, e.id, variant, prefix, ...(linesFile ? [linesFile] : [])]
  let r = await spawn(args, env, timeoutMs)
  // One retry for a crash (a timeout is not retried).
  if (r === "crash") r = await spawn(args, env, timeoutMs)
  const wall = (performance.now() - t0) / 1000
  if (r === "timeout") {
    // Record it so a rebuild with the same inputs doesn't wait for the timeout again.
    writeFileSync(`${prefix}.json`, JSON.stringify({ id: e.id, variant, fatal: `timed out after ${Math.round(timeoutMs / 1000)} s`, timeout: true }))
  } else if (r === "crash" && !existsSync(`${prefix}.json`)) {
    writeFileSync(`${prefix}.json`, JSON.stringify({ id: e.id, variant, fatal: "worker crashed" }))
  }
  return read(false, wall)
}

function classify(variant: string, d: any): Status {
  if (!d) return "crash"
  if (d.timeout) return "timeout"
  if (d.fatal) return "crash"
  if (variant === "unrouted") return "ok"
  if (d.routed === d.total && d.errors === 0) return "ok"
  if (d.routed === 0) return "failed"
  return d.routed === d.total ? "ok" : "partial"
}

/** Plan a mixer board with free pins; the result is the breakout order to wire. */
export async function planOrder(global: string, e: Entry): Promise<string[] | undefined> {
  mkdirSync(CACHE, { recursive: true })
  const out = join(CACHE, `${e.key}-plan-${keyFor(global, [e.id, e.env])}.json`)
  used.add(stem(out))
  if (!existsSync(out)) {
    const r = await spawn(["scripts/site/plan.tsx", e.id, out], e.env, 240_000)
    if (r !== "ok") return undefined
  }
  return JSON.parse(readFileSync(out, "utf8")).order
}

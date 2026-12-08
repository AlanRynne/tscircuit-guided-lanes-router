/**
 * The perf bench: router time per stage, work counts and an output fingerprint per board, each board rendered in
 * its own process (scripts/perf/run-one.tsx), the median of several runs.
 *
 *   bun run perf [ids...]               measure (default: PERF_BOARDS), write bench/perf-latest.json
 *   bun run perf --baseline [ids...]    measure and write bench/perf-baseline.json
 *   bun run perf --compare [ids...]     measure, compare with the baseline, exit 1 on a regression
 *   bun run perf --profile <id>         CPU profile of one board, summed by router stage (scripts/perf/agg.ts)
 *
 * Options: --runs n (default 3), --all (every fixture), --time-gate (also fail on time: over --ratio × the
 * baseline, default 1.5, and over --min-ms more, default 200), --expect-route-change (a changed fingerprint is
 * reported, not failed), --heap (with --profile: a heap profile too).
 *
 * --compare fails when a board's output changes (its fingerprint), when it starts failing, or when a work
 * counter rises. Counters are exact on any machine, so CI gates on them; time is only gated with --time-gate,
 * for runs on the machine that wrote the baseline.
 */
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { allFixtures } from "../../examples/fixtures"
import { mixerEntries } from "../site/entries"
import { summarise } from "./agg"

/** The boards the perf bench measures by default: the slowest planners, a layer tree, tuning, hand-off, the gate boards. */
export const PERF_BOARDS = [
  "STAGGER-AUTO",
  "STAGGER-SQUARE",
  "LA3",
  "MATRIX-AUTO",
  "DIRECT-AUTO",
  "DIRECT-AUTO-SUGGESTED",
  "MEM32",
  "TZ1",
  "MIXED-4L",
  "CROSS-2L",
  "USB-ETH-4L",
  "FANOUT-QFN",
  "MATRIX",
]

export interface PerfRow {
  id: string
  routerMs: number
  renderMs: number
  stages: Record<string, number>
  counts: Record<string, number>
  seeds: { seed: string; ms: number; ok: boolean }[]
  fingerprint: string
  runs: number
  error?: string
}

const args = process.argv.slice(2)
const flag = (f: string) => args.includes(f)
const opt = (f: string, d: number) => (args.includes(f) ? Number(args[args.indexOf(f) + 1]) : d)
const valued = new Set(["--runs", "--ratio", "--min-ms", "--profile"])
const ids = args.filter((a, i) => !a.startsWith("--") && !valued.has(args[i - 1] ?? ""))
const ROOT = join(import.meta.dir, "../..")
const BASELINE = join(ROOT, "bench/perf-baseline.json")
const LATEST = join(ROOT, "bench/perf-latest.json")

const envFor = (id: string) => ({ ...process.env, ...(mixerEntries.find((e) => e.key === id)?.env ?? {}) })

function runOnce(id: string): Omit<PerfRow, "runs"> {
  const r = spawnSync("bun", [join(ROOT, "scripts/perf/run-one.tsx"), id], { cwd: ROOT, env: envFor(id), encoding: "utf8", maxBuffer: 64 << 20 })
  const line = r.stdout.trim().split("\n").filter((l) => l.startsWith("{")).pop()
  if (!line) return { id, routerMs: 0, renderMs: 0, stages: {}, counts: {}, seeds: [], fingerprint: "", error: (r.stderr || r.stdout).trim().split("\n").slice(-3).join(" ").slice(0, 300) }
  return JSON.parse(line)
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b)
  return s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2
}

/** The median run (by router time); its stages and seeds come with it. Fingerprints and counts must agree across runs. */
export function measure(id: string, runs: number): PerfRow {
  const all = Array.from({ length: runs }, () => runOnce(id))
  const bad = all.find((r) => r.error)
  if (bad) return { ...bad, runs }
  const prints = new Set(all.map((r) => r.fingerprint))
  const mid = median(all.map((r) => r.routerMs))
  const pick = all.reduce((m, r) => (Math.abs(r.routerMs - mid) < Math.abs(m.routerMs - mid) ? r : m))
  return {
    ...pick,
    routerMs: Math.round(mid * 10) / 10,
    renderMs: Math.round(median(all.map((r) => r.renderMs)) * 10) / 10,
    runs,
    ...(prints.size > 1 ? { error: `output differs between runs (${[...prints].join(", ")})` } : {}),
  }
}

const fmt = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${Math.round(ms)} ms`)
const topStages = (s: Record<string, number>) =>
  Object.entries(s)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([k, v]) => `${k} ${fmt(v)}`)
    .join(", ")

function table(rows: PerfRow[], base?: Map<string, PerfRow>) {
  const out = ["| Board | Router | Before | Change | Render | Top stages | Output |", "| --- | ---: | ---: | ---: | ---: | --- | --- |"]
  for (const r of rows) {
    const b = base?.get(r.id)
    const change = b && b.routerMs > 0 ? `${(((r.routerMs - b.routerMs) / b.routerMs) * 100).toFixed(0)}%` : ""
    const output = r.error ? `error: ${r.error}` : !b ? r.fingerprint : b.fingerprint === r.fingerprint ? "same" : `changed (${b.fingerprint} → ${r.fingerprint})`
    out.push(`| ${r.id} | ${fmt(r.routerMs)} | ${b ? fmt(b.routerMs) : ""} | ${change} | ${fmt(r.renderMs)} | ${topStages(r.stages)} | ${output} |`)
  }
  return out.join("\n")
}

/** Regressions against the baseline: changed output, new failures, more work, and (with timeGate) slower. */
export function regressions(rows: PerfRow[], base: Map<string, PerfRow>, o: { timeGate: boolean; ratio: number; minMs: number; expectRouteChange: boolean }) {
  const found: string[] = []
  for (const r of rows) {
    const b = base.get(r.id)
    if (r.error) {
      if (!b?.error) found.push(`${r.id}: ${r.error}`)
      continue
    }
    if (!b) continue
    if (b.fingerprint !== r.fingerprint && !o.expectRouteChange) found.push(`${r.id}: output changed (${b.fingerprint} → ${r.fingerprint}); pass --expect-route-change if that is the point`)
    for (const [k, v] of Object.entries(r.counts)) if (b.counts[k] !== undefined && v > b.counts[k]!) found.push(`${r.id}: ${k} rose ${b.counts[k]} → ${v}`)
    if (o.timeGate && r.routerMs > b.routerMs * o.ratio && r.routerMs - b.routerMs > o.minMs) found.push(`${r.id}: router time ${fmt(b.routerMs)} → ${fmt(r.routerMs)}`)
  }
  return found
}

function boardIds(): string[] {
  if (ids.length) return ids
  if (!flag("--all")) return PERF_BOARDS
  return allFixtures.map((f) => f.id)
}

if (import.meta.main) {
  const profileId = args.includes("--profile") ? args[args.indexOf("--profile") + 1] : undefined
  if (profileId) {
    const dir = join(ROOT, "bench/profiles")
    mkdirSync(dir, { recursive: true })
    const name = `${profileId}.cpuprofile`
    const prof = ["--cpu-prof", `--cpu-prof-dir=${dir}`, `--cpu-prof-name=${name}`, "--cpu-prof-md", "--cpu-prof-interval=250"]
    const heap = flag("--heap") ? ["--heap-prof", `--heap-prof-dir=${dir}`, `--heap-prof-name=${profileId}.heapprofile`] : []
    const r = spawnSync("bun", [...prof, ...heap, join(ROOT, "scripts/perf/run-one.tsx"), profileId], { cwd: ROOT, env: envFor(profileId), encoding: "utf8", maxBuffer: 64 << 20 })
    const line = r.stdout.trim().split("\n").filter((l) => l.startsWith("{")).pop()
    if (line) console.log(line)
    // Bun may add its own extension to the name (with --cpu-prof-md it writes name.cpuprofile and name.md).
    const file = [join(dir, name), join(dir, `${name}.cpuprofile`)].find((f) => existsSync(f))
    if (!file) {
      console.error(r.stderr.split("\n").slice(-5).join("\n"))
      process.exit(1)
    }
    console.log(summarise(JSON.parse(readFileSync(file, "utf8")), 25))
    const md = [join(dir, `${name}.md`), join(dir, `${profileId}.md`)].find((f) => existsSync(f))
    console.log(`\nprofile: ${file}${md ? `, text summary: ${md}` : ""} (open in Chrome DevTools → Performance → Load profile, or https://www.speedscope.app)`)
    process.exit(0)
  }

  const runs = opt("--runs", 3)
  const list = boardIds()
  const rows: PerfRow[] = []
  for (const id of list) {
    const row = measure(id, runs)
    rows.push(row)
    console.log(`${id.padEnd(24)} ${fmt(row.routerMs).padStart(9)}  render ${fmt(row.renderMs).padStart(9)}  ${row.error ? `error: ${row.error}` : row.fingerprint}  ${topStages(row.stages)}`)
  }
  const out = { measuredAt: new Date().toISOString(), runs, bun: Bun.version, boards: rows }
  writeFileSync(flag("--baseline") ? BASELINE : LATEST, JSON.stringify(out, null, 1) + "\n")
  if (flag("--compare")) {
    if (!existsSync(BASELINE)) {
      console.error("no bench/perf-baseline.json: run bun run perf --baseline first")
      process.exit(1)
    }
    const baseline = JSON.parse(readFileSync(BASELINE, "utf8"))
    const base = new Map((baseline.boards as PerfRow[]).map((b) => [b.id, b]))
    // Another Bun can round floats differently: a changed fingerprint then can't tell a route change from that.
    const sameBun = baseline.bun === Bun.version
    if (!sameBun) console.warn(`\nwarning: the baseline was measured on Bun ${baseline.bun}, this is ${Bun.version}: output changes are reported, not failed`)
    const md = table(rows, base)
    console.log("\n" + md)
    if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, `## Perf bench\n\n${md}\n`, { flag: "a" })
    const found = regressions(rows, base, { timeGate: flag("--time-gate"), ratio: opt("--ratio", 1.5), minMs: opt("--min-ms", 200), expectRouteChange: flag("--expect-route-change") || !sameBun })
    if (found.length) {
      console.error("\nRegressions:\n" + found.map((f) => `- ${f}`).join("\n"))
      process.exit(1)
    }
    console.log("\nNo regressions.")
  }
}

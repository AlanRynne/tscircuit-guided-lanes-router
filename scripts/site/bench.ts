import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { ROOT } from "./jobs"
import type { Result } from "./collect"

/**
 * The benchmark from the plan's Benchmarks section: the boards, the measures and each phase's gate,
 * computed from the same renders the site shows (scripts/site/collect.ts). `bun run bench` prints it and
 * writes bench/latest.json; the site's benchmark page shows it; bench/baseline.json is the committed
 * baseline, with the tscircuit versions it was measured on.
 */

/** Benchmark boards: the mixer boards, the keyboards, the fanout boards and the hand-off board. Later phases add theirs. */
export const BENCH_BOARDS = [
  "p1",
  "p5",
  "p6",
  "p7",
  "p7-two-gaps",
  "DIRECT-GAP",
  "DIRECT-TREE",
  "DIRECT-AUTO",
  "DIRECT-AUTO-SUGGESTED",
  "DIRECT-SKETCH",
  "MATRIX",
  "MATRIX-TR",
  "MATRIX-GAP",
  "MATRIX-SKETCH",
  "MATRIX-AUTO",
  "F1",
  "F2",
  "FANOUT-QFN",
  "HANDOFF",
  "STAGGER-AUTO",
]

/**
 * Boards gate 3 needs on top of BENCH_BOARDS: the crossing-buses board. Phase 3 M moves it into
 * BENCH_BOARDS (and the site) once via rows land; until then gate 3 reports it as "no result".
 */
export const PHASE3_BOARDS = ["CROSS-2L"]

/** Targets from the plan's Measures table. */
export const TARGETS = {
  /** Total length at most this times the default router's, where the default router routes every line. */
  lengthRatio: 1.1,
  /** Routed length over the shortest obstacle-free path, worst line. */
  detour: 1.3,
  /** Runtime: 32 lines under 10 s, 90 lines under 60 s (linear in between, our router's own render). */
  runtimeMs: (lines: number) => (lines <= 32 ? 10_000 : lines >= 90 ? 60_000 : 10_000 + ((lines - 32) / 58) * 50_000),
}

export interface BenchRow {
  board: string
  lines: number
  routed: number
  drc: number
  errors: number
  length: number
  bends: number
  vias: number
  /** Layer changes on the bundles' guides and the via rows the router placed for them, summed over bundles (Phase 3). */
  layerChanges: number
  viaRows: number
  /** Per bundle, where any bundle changes layer or placed a via row. */
  viaRowsByBundle?: { bundle: string; layerChanges: number; viaRows: number }[]
  ms: number
  detourMax?: number
  detourMean?: number
  /** The default router on the same lines; `finished` is false when it timed out or left lines unrouted. */
  default: { finished: boolean; routed?: number; length?: number; bends?: number; vias?: number; drc?: number; ms?: number; outcome?: string }
  lengthRatio?: number
  /** Measure → target met. Absent when the measure doesn't apply (the default router didn't finish). */
  checks: Record<"completion" | "drc" | "lengthRatio" | "detour" | "bends" | "runtime", boolean | undefined>
}

export interface Gate {
  phase: number
  name: string
  pass: boolean
  failures: string[]
}

export interface Bench {
  measuredAt: string
  commit: string
  versions: Record<string, string>
  boards: BenchRow[]
  gates: Gate[]
}

const r2 = (x: number | undefined) => (x === undefined ? undefined : Math.round(x * 100) / 100)

const version = (pkg: string) => {
  try {
    return JSON.parse(readFileSync(join(ROOT, "node_modules", pkg, "package.json"), "utf8")).version as string
  } catch {
    return "?"
  }
}

export function versions(): Record<string, string> {
  return Object.fromEntries(
    ["@tscircuit/core", "@tscircuit/props", "@tscircuit/capacity-autorouter", "@tscircuit/checks", "circuit-json"].map((p) => [p, version(p)]),
  )
}

const commit = () => {
  try {
    return process.env.GITHUB_SHA?.slice(0, 7) ?? execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT }).toString().trim()
  } catch {
    return "?"
  }
}

function row(r: Result): BenchRow | undefined {
  const g = r.guided?.data
  if (!g || g.routed === undefined) return undefined
  const d = r.default?.data
  const dFinished = !!d && d.routed !== undefined && d.routed === d.total
  const ratio = dFinished && g.routed === g.total && d.length > 0 ? g.length / d.length : undefined
  const complete = g.routed === g.total && g.errors === 0
  const perBundle: { bundle: string; layerChanges: number; viaRows: number }[] = g.report?.viaRows ?? []
  return {
    board: r.entry.key,
    lines: g.total,
    routed: g.routed,
    drc: g.drc,
    errors: g.errors,
    length: r2(g.length)!,
    bends: g.bends,
    vias: g.vias,
    layerChanges: perBundle.reduce((a, x) => a + x.layerChanges, 0),
    viaRows: perBundle.reduce((a, x) => a + x.viaRows, 0),
    viaRowsByBundle: perBundle.some((x) => x.layerChanges || x.viaRows) ? perBundle : undefined,
    ms: g.ms,
    detourMax: r2(g.report?.detourMax),
    detourMean: r2(g.report?.detourMean),
    default: dFinished
      ? { finished: true, routed: d.routed, length: r2(d.length), bends: d.bends, vias: d.vias, drc: d.drc, ms: d.ms }
      : { finished: false, routed: d?.routed, outcome: d?.fatal ?? (d ? `${d.routed}/${d.total} routed` : "no result") },
    lengthRatio: r2(ratio),
    checks: {
      completion: complete,
      drc: g.drc === 0,
      lengthRatio: ratio === undefined ? undefined : ratio <= TARGETS.lengthRatio,
      detour: g.report ? g.report.detourMax <= TARGETS.detour : undefined,
      bends: dFinished ? g.bends <= d.bends : undefined,
      runtime: g.ms <= TARGETS.runtimeMs(g.total),
    },
  }
}

/** The benchmark, from the site's renders. */
export function benchmark(results: Result[]): Bench {
  const byKey = new Map(results.map((r) => [r.entry.key, r]))
  const boards = BENCH_BOARDS.flatMap((k) => {
    const r = byKey.get(k)
    const x = r && row(r)
    return x ? [x] : []
  })
  const missing = BENCH_BOARDS.filter((k) => !boards.some((b) => b.board === k))

  // Gate 1: every fixture passes under the rule model (complete with DRC 0, or the named error it is built
  // for), and every benchmark board has a result. "Benchmark baseline published" is bench/baseline.json.
  const g1: string[] = missing.map((k) => `${k}: no result`)
  for (const r of results) {
    const g = r.guided?.data
    const key = r.entry.key
    if (r.error) g1.push(`${key}: ${r.error}`)
    else if (r.entry.expect) {
      if (!(g?.errorMessages ?? []).some((m: string) => m.startsWith(`${r.entry.expect} in bundle`))) g1.push(`${key}: expected ${r.entry.expect}, got ${(g?.errorMessages ?? [g?.fatal ?? "no error"])[0]?.slice(0, 80)}`)
    } else if (!g || g.routed !== g.total || g.errors > 0) g1.push(`${key}: ${g ? `${g.routed}/${g.total} routed, ${g.errors} errors` : "no result"}`)
    else if (g.drc > 0) g1.push(`${key}: ${g.drc} DRC errors`)
  }

  // Gate 2 (Quality): length within 10% of the default router where it finishes, detour at most 1.3 per line.
  const g2: string[] = []
  for (const b of boards) {
    if (b.checks.lengthRatio === false) g2.push(`${b.board}: length ${b.lengthRatio}× the default router`)
    if (b.checks.detour === false) g2.push(`${b.board}: detour ${b.detourMax}`)
  }

  // Gate 3 (Layers): every board on the bench, the Phase 3 boards included, completes with DRC 0, and no
  // bundle uses more than one via row per layer change on its guide.
  const g3: string[] = []
  for (const k of [...BENCH_BOARDS, ...PHASE3_BOARDS.filter((x) => !BENCH_BOARDS.includes(x))]) {
    const r = byKey.get(k)
    const x = r && row(r)
    if (!x) {
      g3.push(`${k}: no result`)
      continue
    }
    if (!x.checks.completion) g3.push(`${k}: ${x.routed}/${x.lines} routed, ${x.errors} errors`)
    if (x.drc > 0) g3.push(`${k}: ${x.drc} DRC errors`)
    for (const v of x.viaRowsByBundle ?? [])
      if (v.viaRows > v.layerChanges) g3.push(`${k}: bundle ${v.bundle} uses ${v.viaRows} via rows for ${v.layerChanges} layer change${v.layerChanges === 1 ? "" : "s"}`)
  }

  return {
    measuredAt: new Date().toISOString(),
    commit: commit(),
    versions: versions(),
    boards,
    gates: [
      { phase: 1, name: "Every fixture passes under the rule model; benchmark baseline published", pass: g1.length === 0, failures: g1 },
      { phase: 2, name: "Length within 10% of the default router; detour at most 1.3 per line", pass: g2.length === 0, failures: g2 },
      { phase: 3, name: "Every bench board, crossing buses included, completes with DRC 0; at most one via row per layer change", pass: g3.length === 0, failures: g3 },
    ],
  }
}

/** A plain-text table for the terminal. */
export function benchText(b: Bench): string {
  const yes = (v: boolean | undefined) => (v === undefined ? "–" : v ? "ok" : "MISS")
  const head = ["board", "lines", "routed", "drc", "len", "def len", "ratio", "detour", "bends", "def bends", "vias", "rows", "ms", "len≤1.1", "det≤1.3", "bends", "time"]
  const rows = b.boards.map((r) => [
    r.board,
    r.lines,
    r.routed,
    r.drc,
    Math.round(r.length),
    r.default.finished ? Math.round(r.default.length!) : r.default.outcome?.slice(0, 18) ?? "–",
    r.lengthRatio ?? "–",
    r.detourMax ?? "–",
    r.bends,
    r.default.bends ?? "–",
    r.vias,
    r.layerChanges || r.viaRows ? `${r.viaRows}/${r.layerChanges}` : "–",
    r.ms,
    yes(r.checks.lengthRatio),
    yes(r.checks.detour),
    yes(r.checks.bends),
    yes(r.checks.runtime),
  ].map(String))
  const w = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)))
  const line = (cells: string[]) => cells.map((c, i) => (i === 0 ? c.padEnd(w[i]!) : c.padStart(w[i]!))).join("  ")
  const gates = b.gates.map((g) => `Gate ${g.phase} (${g.name}): ${g.pass ? "PASS" : `FAIL\n${g.failures.map((f) => `  - ${f}`).join("\n")}`}`)
  return [`commit ${b.commit}, ${Object.entries(b.versions).map(([k, v]) => `${k} ${v}`).join(", ")}`, "", line(head), ...rows.map(line), "", ...gates].join("\n")
}

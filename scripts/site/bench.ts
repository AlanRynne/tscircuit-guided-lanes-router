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

/** Benchmark boards: the mixer boards, the keyboards, the fanout boards, the hand-off board, the crossing-buses board and the Phase 4 gate boards. Later phases add theirs. */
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
  "CROSS-2L",
  "MEM32",
  "USB-ETH-4L",
]

/** Phase 3 boards. They are in BENCH_BOARDS too (Phase 3 M); gate 3 still names them so it fails loudly if one is dropped. */
export const PHASE3_BOARDS = ["CROSS-2L", "FANOUT-QFN"]

/** Phase 4 gate boards (examples/mem32.tsx, examples/usb-eth.tsx). In BENCH_BOARDS and on the site since Phase 4 U; gate 4 still names them. */
export const PHASE4_BOARDS = ["MEM32", "USB-ETH-4L"]

/**
 * Gate 4's impedance check. Width and gap must be the solve's to this much (mm): the solve's own value, allowing
 * only float rounding. The impedance the solve gives must land in the target's band, widened by the formula's
 * stated accuracy (a relative error, `ImpedanceResult.accuracy`).
 */
export const GEOMETRY_TOLERANCE = 0.0005

/** Targets from the plan's Measures table. */
export const TARGETS = {
  /** Total length at most this times the default router's, where the default router routes every line. */
  lengthRatio: 1.1,
  /** Routed length over the shortest obstacle-free path, worst line. */
  detour: 1.3,
  /** Runtime: 32 lines under 10 s, 90 lines under 60 s (linear in between), timed inside our routing phases (routerMs), not the rest of tscircuit's render. */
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
  /** The whole render (tscircuit's own steps, schematic layout and traces included). */
  ms: number
  /** Our routing phases alone; the runtime target is checked against this (falls back to ms on old renders). */
  routerMs?: number
  detourMax?: number
  detourMean?: number
  /** The default router on the same lines; `finished` is false when it timed out or left lines unrouted. */
  default: { finished: boolean; routed?: number; length?: number; bends?: number; vias?: number; drc?: number; ms?: number; outcome?: string }
  lengthRatio?: number
  /** Phase 4 N: each match group's status, as the router reports it. Absent while the report has none. */
  matchGroups?: MatchGroupRow[]
  /** Phase 4 O: every lane with an impedance target, its copper per layer and O's solve. Absent without targets. */
  impedance?: ImpedanceRow[]
  /** D-021: each bundle's guide grade and score, and its copper (mm). Absent on renders from before grades. */
  quality?: QualityRow[]
  /** Measure → target met. Absent when the measure doesn't apply (the default router didn't finish). */
  checks: Record<"completion" | "drc" | "lengthRatio" | "detour" | "bends" | "runtime", boolean | undefined>
}

export interface QualityRow {
  bundle: string
  grade: "A" | "B" | "C"
  score: number
  length: number
  /** D-033, the routed copper: most layer changes on a line within 15 mm, lines with a hairpin, vias per line. Absent on renders from before copper grades. */
  hops?: number
  hairpins?: number
  viasPerLine?: number
  /** Terms past their gate, as the grade lists them. */
  flags?: string[]
}

export interface MatchGroupRow {
  name?: string
  members: string[]
  target?: number
  spread: number
  tolerance: number
  pass: boolean
}

export interface ImpedanceRow {
  bundle: string
  connection: string
  name: string
  kind: "single" | "differential"
  /** As declared ("90±9ohm"), and parsed (ohms). */
  target: string | number
  parsed?: { nominal: number; min: number; max: number }
  /** O's per-lane report, where it gives one. */
  reported?: { width?: number; gap?: number; z0?: number; zdiff?: number; model?: string }
  /** Per layer the lane runs on: its copper width (measured), its gap (pairs) and O's solve for that layer. */
  layers: { layer: string; width: number; gap?: number; solved?: { width?: number; gap?: number; z0?: number; zdiff?: number; model?: string; accuracy?: number; error?: string } }[]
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
    routerMs: g.routerMs,
    matchGroups: g.report?.matchGroups,
    impedance: g.report?.impedance,
    detourMax: r2(g.report?.detourMax),
    detourMean: r2(g.report?.detourMean),
    quality: g.report?.quality?.map((q: QualityRow) => ({ ...q, length: r2(q.length)! })),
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
      runtime: (g.routerMs ?? g.ms) <= TARGETS.runtimeMs(g.total),
    },
  }
}

const near = (a: number | undefined, b: number | undefined) => a !== undefined && b !== undefined && Math.abs(a - b) <= GEOMETRY_TOLERANCE

/** Why a Phase 4 board misses gate 4 (empty when it passes). */
export function gate4Failures(x: BenchRow, g: any): string[] {
  const k = x.board
  const out: string[] = []
  if (!x.checks.completion) out.push(`${k}: ${x.routed}/${x.lines} routed, ${x.errors} errors${g?.errorMessages?.[0] ? ` (${String(g.errorMessages[0]).slice(0, 160)})` : ""}`)
  if (x.drc > 0) out.push(`${k}: ${x.drc} DRC errors`)
  if (x.checks.completion) {
    // Match groups: the board declares length rules, so the report must carry their status (Phase 4 N).
    if (!x.matchGroups) out.push(`${k}: the report has no match-group status (report.matchGroups, Phase 4 N)`)
    for (const m of x.matchGroups ?? [])
      if (!m.pass) out.push(`${k}: match group ${m.name ?? m.members.slice(0, 3).join(", ")} spreads ${m.spread.toFixed(3)} mm, over its ${m.tolerance} mm`)
  }
  for (const l of x.impedance ?? []) {
    const what = `${k}: ${l.bundle} ${l.name}`
    if (!l.parsed) {
      out.push(`${what}: can't read the impedance target ${JSON.stringify(l.target)}`)
      continue
    }
    for (const at of l.layers) {
      const s = at.solved
      if (!s) {
        out.push(`${what} on ${at.layer}: no impedance solve (src/impedance.ts solveImpedance, Phase 4 O)`)
        continue
      }
      if (s.error) {
        out.push(`${what} on ${at.layer}: the solve failed: ${s.error}`)
        continue
      }
      if (!near(at.width, s.width)) out.push(`${what} on ${at.layer}: width ${at.width} mm, the solve gives ${s.width?.toFixed(4)} mm`)
      if (l.kind === "differential" && !near(at.gap, s.gap)) out.push(`${what} on ${at.layer}: gap ${at.gap?.toFixed(4)} mm, the solve gives ${s.gap?.toFixed(4)} mm`)
      const z = l.kind === "differential" ? s.zdiff : s.z0
      const slack = (s.accuracy ?? 0) * l.parsed.nominal
      if (z === undefined || z < l.parsed.min - slack || z > l.parsed.max + slack)
        out.push(`${what} on ${at.layer}: the solve gives ${z?.toFixed(1) ?? "no"} Ω, outside ${l.target} (± the formula's ${((s.accuracy ?? 0) * 100).toFixed(0)}%)`)
    }
  }
  return out
}

/** The benchmark, from the site's renders. */
/**
 * Guide and copper quality against a baseline (D-021, D-033): a bundle that loses a grade or gets more than 10%
 * longer, or whose copper gains a hairpin line, a run of more than 2 layer changes in 15 mm beyond what it had, or
 * half a via per line. Bundles the baseline has no grade for are skipped, so a baseline from before grades gates
 * nothing; a baseline from before copper grades gates only grade and length.
 */
export function qualityRegressions(boards: BenchRow[], baseline?: Pick<Bench, "boards">): string[] {
  const out: string[] = []
  for (const b of boards) {
    const was = baseline?.boards.find((x) => x.board === b.board)?.quality
    for (const q of b.quality ?? []) {
      const w = was?.find((x) => x.bundle === q.bundle)
      if (!w) continue
      if (q.grade > w.grade) out.push(`${b.board} ${q.bundle}: grade ${w.grade} -> ${q.grade} (score ${w.score} -> ${q.score})${q.flags?.length ? `: ${q.flags.join(", ")}` : ""}`)
      // D-033: copper that weaves or doubles back more than it did, even within a grade it already had.
      if (w.hairpins !== undefined && (q.hairpins ?? 0) > w.hairpins) out.push(`${b.board} ${q.bundle}: hairpin lines ${w.hairpins} -> ${q.hairpins}`)
      if (w.hops !== undefined && (q.hops ?? 0) > Math.max(w.hops, 2)) out.push(`${b.board} ${q.bundle}: layer changes in 15 mm ${w.hops} -> ${q.hops}`)
      if (w.viasPerLine !== undefined && (q.viasPerLine ?? 0) > w.viasPerLine + 0.5) out.push(`${b.board} ${q.bundle}: vias per line ${w.viasPerLine} -> ${q.viasPerLine}`)
      if (q.length > w.length * 1.1) out.push(`${b.board} ${q.bundle}: ${Math.round(w.length)} -> ${Math.round(q.length)} mm (+${Math.round((q.length / w.length - 1) * 100)}%)`)
    }
  }
  return out
}

export function benchmark(results: Result[], baseline?: Pick<Bench, "boards">): Bench {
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

  // Gate 4 (SI and coexistence): the memory-bus and USB/Ethernet boards route every line with DRC 0, every
  // match group on them passes, and every lane with an impedance target has the width and gap O's solve gives.
  const phase4 = PHASE4_BOARDS.flatMap((k) => {
    const x = boards.find((b) => b.board === k) ?? (byKey.get(k) && row(byKey.get(k)!))
    return x ? [x] : []
  })
  const g4: string[] = []
  for (const k of PHASE4_BOARDS) {
    const r = byKey.get(k)
    const x = phase4.find((b) => b.board === k)
    if (!x) {
      const g = r?.guided?.data
      g4.push(`${k}: ${r?.error ?? (g ? (g.errorMessages?.[0] ?? g.fatal ?? "no result").slice(0, 160) : "no result")}`)
      continue
    }
    g4.push(...gate4Failures(x, r?.guided?.data))
  }

  const gq = qualityRegressions(boards, baseline)

  return {
    measuredAt: new Date().toISOString(),
    commit: commit(),
    versions: versions(),
    boards,
    gates: [
      { phase: 1, name: "Every fixture passes under the rule model; benchmark baseline published", pass: g1.length === 0, failures: g1 },
      { phase: 2, name: "Length within 10% of the default router; detour at most 1.3 per line", pass: g2.length === 0, failures: g2 },
      { phase: 3, name: "Every bench board, crossing buses included, completes with DRC 0; at most one via row per layer change", pass: g3.length === 0, failures: g3 },
      { phase: 4, name: "Memory-bus and USB/Ethernet boards complete with DRC 0; every match group in tolerance; every impedance target's width and gap from the stackup", pass: g4.length === 0, failures: g4 },
      { phase: 5, name: "Guide and copper quality (D-021, D-033): no bundle loses a grade, gets over 10% longer, or gains hairpins, layer hops or vias per line against bench/baseline.json", pass: gq.length === 0, failures: gq },
    ],
  }
}

/** A plain-text table for the terminal. */
export function benchText(b: Bench): string {
  const yes = (v: boolean | undefined) => (v === undefined ? "–" : v ? "ok" : "MISS")
  const head = ["board", "lines", "routed", "drc", "len", "def len", "ratio", "detour", "bends", "def bends", "vias", "rows", "grade", "ms", "route ms", "len≤1.1", "det≤1.3", "bends", "time"]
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
    r.quality?.length ? r.quality.map((q) => q.grade).sort().join("") : "–",
    r.ms,
    r.routerMs ?? "–",
    yes(r.checks.lengthRatio),
    yes(r.checks.detour),
    yes(r.checks.bends),
    yes(r.checks.runtime),
  ].map(String))
  const w = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)))
  const line = (cells: string[]) => cells.map((c, i) => (i === 0 ? c.padEnd(w[i]!) : c.padStart(w[i]!))).join("  ")
  const gates = b.gates.map((g) => `Gate ${g.phase} (${g.name}): ${g.pass ? "PASS" : `FAIL\n${g.failures.map((f) => `  - ${f}`).join("\n")}`}`)
  const p4 = b.boards.filter((r) => PHASE4_BOARDS.includes(r.board)).flatMap((r) => siText(r))
  return [`commit ${b.commit}, ${Object.entries(b.versions).map(([k, v]) => `${k} ${v}`).join(", ")}`, "", line(head), ...rows.map(line), ...(p4.length ? ["", ...p4] : []), "", ...gates].join("\n")
}

/** A board's match groups and impedance-controlled lanes, a line each (Phase 4). */
export function siText(r: BenchRow): string[] {
  const out: string[] = []
  if (r.matchGroups)
    for (const m of r.matchGroups)
      out.push(`${r.board} match group ${m.name ?? m.members.slice(0, 3).join(", ")} (${m.members.length} lines${m.target === undefined ? "" : `, target ${m.target} mm`}): spread ${m.spread.toFixed(3)} / ${m.tolerance} mm ${m.pass ? "ok" : "MISS"}`)
  else if (r.board === "MEM32" || r.impedance) out.push(`${r.board} match groups: not reported (Phase 4 N)`)
  for (const l of r.impedance ?? [])
    for (const at of l.layers) {
      const s = at.solved
      const z = l.kind === "differential" ? s?.zdiff : s?.z0
      const geo = `w ${at.width}${at.gap === undefined ? "" : ` gap ${at.gap.toFixed(3)}`} mm`
      out.push(
        `${r.board} ${l.bundle} ${l.name} on ${at.layer}: ${geo}, target ${l.target}; ${s && !s.error ? `solve w ${s.width?.toFixed(3)}${s.gap === undefined ? "" : ` gap ${s.gap.toFixed(3)}`} mm, ${z?.toFixed(1)} Ω (${s.model})` : s?.error ? `solve failed: ${s.error.slice(0, 80)}` : "no solve yet (Phase 4 O)"}`,
      )
    }
  return out
}

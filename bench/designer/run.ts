/**
 * The designer benchmark (brief D-015): buses a designer would bundle, graded on intent kept, refusal quality and
 * the hand-off to the default autorouter.
 *
 *   bun bench/designer/fetch.ts                       # once: the dataset boards, into .bench-data/
 *   bun bench/designer/run.ts [ids...] [--handoff] [--no-default] [--jobs N] [--out dir]
 *
 * Writes <out>/results.json, <out>/summary.md and side-by-side pictures (guides drawn on top) under <out>/png/.
 * Default out: .bench-data/designer-run. `--handoff` also routes whole boards (long: over 10 minutes a board).
 */
import { spawn } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { BundleInput } from "../../src"
import { CASES, type BoardCase } from "./cases"
import { DATA } from "./fetch"
import { boxOf, guidePoints, pcbPng, sheet } from "./picture"
import { grade, type BusGrade } from "./grade"

const args = process.argv.slice(2)
const flag = (f: string) => args.includes(f)
const opt = (f: string) => (args.includes(f) ? args[args.indexOf(f) + 1] : undefined)
const OUT = opt("--out") ?? join(DATA, "designer-run")
const JOBS = Number(opt("--jobs") ?? 3)
// A whole srj13 board takes the default router over 50 min (example-04, 17 Dec): give each hand-off render 5 h.
// The fix loop: up to this many runs after the first (D-019 took 6 on srj12-007 by hand).
const ROUNDS = Number(opt("--rounds") ?? 8)
const HANDOFF_S = Number(opt("--handoff-timeout") ?? 18000)
// One fix-loop run of the phase; a board with many split buses needs more than the default 900 s.
const ROUND_S = Number(opt("--round-timeout") ?? 900)
const ids = args.filter((a, i) => !a.startsWith("--") && !["--jobs", "--out", "--handoff-timeout", "--rounds", "--round-timeout"].includes(args[i - 1] ?? ""))
const cases = CASES.filter((c) => !ids.length || ids.includes(c.id))
const WORKER = join(import.meta.dir, "worker.tsx")
const ROOT = join(import.meta.dir, "../..")

/** One worker render; resolves to its JSON (or a timeout/fatal record). */
function render(c: BoardCase, variant: string, prefix: string, bundles?: BundleInput[], timeoutS = 900, env: Record<string, string> = {}): Promise<any> {
  if (bundles) writeFileSync(`${prefix}.bundles.json`, JSON.stringify(bundles))
  // --reuse: keep a finished result from an earlier run (delete runs/<case>/ to redo that case).
  if (flag("--reuse") && existsSync(`${prefix}.json`)) {
    const j = JSON.parse(readFileSync(`${prefix}.json`, "utf8"))
    if (j.variant === variant) return Promise.resolve(j)
  }
  return new Promise((done) => {
    const p = spawn("bun", ["--no-install", WORKER, c.id, variant, prefix, ...(bundles ? [`${prefix}.bundles.json`] : [])], { cwd: ROOT, stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, ...env } })
    let err = ""
    p.stderr.on("data", (d) => (err = (err + d).slice(-2000)))
    const t = setTimeout(() => p.kill("SIGKILL"), timeoutS * 1000)
    p.on("exit", () => {
      clearTimeout(t)
      if (existsSync(`${prefix}.json`)) {
        const j = JSON.parse(readFileSync(`${prefix}.json`, "utf8"))
        if (j.variant === variant) return done(j)
      }
      done({ id: c.id, variant, fatal: `no result (timeout ${timeoutS} s or crash): ${err.slice(-400)}` })
    })
  })
}

/** Run tasks with at most JOBS at a time. */
async function pool<T>(tasks: (() => Promise<T>)[]): Promise<T[]> {
  const out: T[] = new Array(tasks.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(JOBS, tasks.length) }, async () => {
      while (next < tasks.length) {
        const i = next++
        out[i] = await tasks[i]!()
      }
    }),
  )
  return out
}

const errorsOf = (r: any) =>
  Object.entries(r?.lanes?.buses ?? {}).flatMap(([bus, e]: [string, any]) => (e.issues ?? []).filter((i: any) => i.severity === "error").map((i: any) => ({ bus, ...i })))

/**
 * The fix loop an agent runs (brief flow.md): for each bus with an error, swap in its first mechanical fix; route
 * again; at most `max` rounds. Returns each round's render.
 */
async function fixLoop(c: BoardCase, first: any, dir: string, max = ROUNDS): Promise<any[]> {
  const rounds: any[] = []
  let cur = first
  for (let r = 1; r <= max; r++) {
    const errs = errorsOf(cur)
    if (!errs.length) break
    let changed = false
    const bundles: BundleInput[] = Object.entries(cur.lanes.buses).map(([bus, e]: [string, any]) => {
      const fix = (e.issues ?? []).filter((i: any) => i.severity === "error").flatMap((i: any) => i.fixes ?? []).find((f: any) => f.kind === "mechanical")
      if (fix) changed = true
      return fix ? fix.guide : e.guide
    })
    if (!changed) break
    cur = await render(c, "guided", join(dir, `fix${r}`), bundles, ROUND_S)
    rounds.push(cur)
  }
  return rounds
}

/** The pads of each staged bus, from a render's circuit JSON: for the picture's box. */
function busPads(cj: any[]): Map<string, { x: number; y: number }[]> {
  const port = new Map(cj.filter((e) => e.type === "pcb_port").map((e) => [e.source_port_id, e]))
  const st = new Map(cj.filter((e) => e.type === "source_trace").map((e) => [e.source_trace_id, e]))
  const out = new Map<string, { x: number; y: number }[]>()
  for (const g of cj.filter((e) => e.type === "source_bus" || e.type === "source_differential_pair" || e.type === "source_trace_pair"))
    out.set(
      g.name ?? g.source_differential_pair_id,
      (g.source_trace_ids ?? []).flatMap((id: string) => (st.get(id)?.connected_source_port_ids ?? []).map((p: string) => port.get(p)).filter(Boolean)),
    )
  return out
}

const cjOf = (prefix: string) => (existsSync(`${prefix}.cj.json`) ? JSON.parse(readFileSync(`${prefix}.cj.json`, "utf8")) : [])

async function runCase(c: BoardCase) {
  const dir = join(OUT, "runs", c.id)
  mkdirSync(dir, { recursive: true })
  const [ours, def] = await Promise.all([render(c, "guided", join(dir, "guided")), flag("--no-default") ? undefined : render(c, "default", join(dir, "default"), undefined, 600)])
  const rounds = ours.fatal ? [] : await fixLoop(c, ours, dir)
  const last = rounds.at(-1) ?? ours
  const grades: BusGrade[] = grade(c, ours, rounds, def)
  let handoff: any
  if (flag("--handoff") && c.handoff) {
    // The hand-off on each bus's neighbourhood (D-016, Alan 18 Dec): that bus staged, plus every other trace on its
    // two parts for the default router. A whole srj13 board took the default router hours and still failed (srj13-04:
    // 373/451 routed, 5,016 DRC in 235 min); a neighbourhood takes seconds. `--whole` runs the whole board instead.
    const units = flag("--whole") || c.source.kind !== "srj13" ? [undefined] : c.source.buses.map((b) => b.name)
    handoff = []
    // A bus our phase still refuses after the fix loop has no hand-off: its refusal stops the whole phase, and
    // the default router would then route nothing (that run said "0 routed", 18 Dec).
    const refused = new Set(errorsOf(last).map((e: any) => e.bus))
    for (const bus of units.filter((b) => !b || !refused.has(b))) {
      const guides = Object.entries(last.lanes?.buses ?? {}).filter(([n]) => !bus || n === bus).map(([, e]: any) => e.guide)
      const tag = bus ? `-${bus}` : ""
      const env: Record<string, string> = bus ? { NEAR_BUS: bus } : {}
      const [wd, wg] = await Promise.all([
        render(c, "whole-default", join(dir, `whole-default${tag}`), undefined, HANDOFF_S, env),
        render(c, "whole-guided", join(dir, `whole-guided${tag}`), guides, HANDOFF_S, env),
      ])
      const h = { bus, default: wd.board ? { ...wd.board, ms: wd.ms } : { fatal: wd.fatal }, guided: wg.board ? { ...wg.board, ms: wg.ms } : { fatal: wg.fatal } }
      handoff.push(h)
      const hd = (b: any) => (b.fatal ? "no result" : `${b.routed}/${b.connections} routed, ${b.vias} vias, ${b.drc} DRC, ${(b.ms / 1000).toFixed(0)} s`)
      const cjD = cjOf(join(dir, `whole-default${tag}`))
      const cjG = cjOf(join(dir, `whole-guided${tag}`))
      const used = (wg.report?.guides ?? []).filter((g: any) => Array.isArray(g.path))
      const pts = cjG.filter((e: any) => e.type === "pcb_trace").flatMap((t: any) => t.route)
      const box = bus && pts.length ? boxOf(pts, 3) : undefined
      sheet(join(OUT, "png", `${c.id}${bus ? `__${bus}` : ""}__handoff.png`), [
        { title: `default autorouter alone: ${hd(h.default)}`, png: pcbPng(cjD, { box, width: 1100 }) },
        { title: `our phase, then the default on the rest: ${hd(h.guided)}`, png: pcbPng(cjG, { box, routed: used, width: 1100 }) },
      ], `${c.id}${bus ? ` / ${bus}` : ""}: hand-off${bus ? ", the bus and its parts' other nets" : ", whole board"}`)
    }
  }
  pictures(c, dir, ours, rounds, def, grades)
  return { id: c.id, group: c.group, title: c.title, ms: ours.ms, routerMs: ours.routerMs, fatal: ours.fatal, grades, handoff }
}

/** One sheet per bus: ours as written, ours after the fix loop (when it ran), the default; guides on top. */
function pictures(c: BoardCase, dir: string, ours: any, rounds: any[], def: any, grades: BusGrade[], name?: string, defPrefix?: string) {
  const cjO = cjOf(join(dir, "guided"))
  const cjD = def || defPrefix ? cjOf(defPrefix ?? join(dir, "default")) : []
  const lastPrefix = rounds.length ? join(dir, `fix${rounds.length}`) : undefined
  const cjL = lastPrefix ? cjOf(lastPrefix) : []
  const pads = busPads(cjO.length ? cjO : cjD)
  const written: BundleInput[] = ours.bundles ?? []
  for (const g of grades) {
    const mine = (bs: BundleInput[]) => bs.filter((b: any) => (b.bus ?? b.pair ?? b.trace) === g.bus)
    const routedGuides = (r: any) => mine((r?.report?.guides ?? Object.values(r?.lanes?.buses ?? {}).map((e: any) => e.guide)) as BundleInput[])
    const lastBundles = rounds.length ? mine((rounds.at(-1).bundles ?? []) as BundleInput[]) : []
    const pts = [...(pads.get(g.bus) ?? []), ...mine(written).flatMap(guidePoints), ...lastBundles.flatMap(guidePoints)]
    if (!pts.length) continue
    const box = boxOf(pts, 3)
    const panels = [{ title: `ours, guide as written: ${g.asWritten}`, png: pcbPng(cjO, { box, written: mine(written), routed: routedGuides(ours) }) }]
    if (rounds.length) panels.push({ title: `ours after ${rounds.length} fix round${rounds.length > 1 ? "s" : ""}: ${g.afterFix ?? "-"}`, png: pcbPng(cjL, { box, written: lastBundles, routed: routedGuides(rounds.at(-1)) }) })
    if (cjD.length) panels.push({ title: `default autorouter: ${g.default ?? "-"}`, png: pcbPng(cjD, { box }) })
    sheet(join(OUT, "png", `${name ?? `${c.id}__${g.bus}`}.png`), panels, `${name ?? `${c.id} / ${g.bus}`} (${g.lines} lines): ${g.verdict}`)
  }
}

/**
 * Group E, seeded mistakes: a bus that kept intent gets one realistic mistake in its guide (the rest of its board
 * as routed), and the refusal grade follows it through the fix loop.
 *   shift     the whole guide moved 2.5 mm sideways, into what is beside it
 *   jog       a 0.15 mm jog in the middle of its longest straight
 *   straight  one straight line from end to end, with `around: false` (a guide drawn through parts)
 */
export const MISTAKES = ["shift", "jog", "straight"] as const

function mistake(g: any, kind: (typeof MISTAKES)[number]): any {
  const path: { x: number; y: number; layer?: string }[] = g.path
  const a = path[0]!
  const b = path[1]!
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1
  const n = { x: -(b.y - a.y) / len, y: (b.x - a.x) / len }
  if (kind === "shift") return { ...g, path: path.map((p) => ({ ...p, x: p.x + 2.5 * n.x, y: p.y + 2.5 * n.y })) }
  if (kind === "straight") return { ...g, path: [path[0], path.at(-1)].map((p) => ({ x: p!.x, y: p!.y })), around: false }
  let k = 0
  let best = 0
  for (let i = 0; i < path.length - 1; i++) {
    const d = Math.hypot(path[i + 1]!.x - path[i]!.x, path[i + 1]!.y - path[i]!.y)
    if (d > best) ((best = d), (k = i))
  }
  const p = path[k]!
  const q = path[k + 1]!
  const u = { x: (q.x - p.x) / best, y: (q.y - p.y) / best }
  const m = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }
  const side = { x: -u.y * 0.15, y: u.x * 0.15 }
  const jog = [
    { x: m.x - u.x * 0.5, y: m.y - u.y * 0.5 },
    { x: m.x - u.x * 0.35 + side.x, y: m.y - u.y * 0.35 + side.y },
  ]
  // The jog shifts the rest of the straight by 0.15 mm.
  const rest = path.slice(k + 1).map((r) => ({ ...r, x: r.x + side.x, y: r.y + side.y }))
  return { ...g, path: [...path.slice(0, k + 1), ...jog, ...rest] }
}

/** A mistake goes on one drawn path: skip buses whose returned guide was split into parts or is a tree. */
function hasPath(id: string, bus: string): boolean {
  const f = join(OUT, "runs", id, "guided.json")
  if (!existsSync(f)) return false
  const g = (JSON.parse(readFileSync(f, "utf8")).report?.guides ?? []).find((g: any) => (g.bus ?? g.pair ?? g.trace) === bus)
  return Array.isArray(g?.path) && !g.branches
}

async function seeded(results: any[], max = 12): Promise<any[]> {
  const kept = results.flatMap((r) =>
    (r.grades ?? []).filter((g: BusGrade) => g.verdict === "intent kept" && hasPath(r.id, g.bus)).map((g: BusGrade) => ({ c: CASES.find((c) => c.id === r.id)!, bus: g.bus })),
  )
  // Spread over boards: round-robin by board.
  const byBoard = new Map<string, typeof kept>()
  for (const k of kept) byBoard.set(k.c.id, [...(byBoard.get(k.c.id) ?? []), k])
  const picks: typeof kept = []
  for (let i = 0; picks.length < max && [...byBoard.values()].some((v) => v.length > i); i++) for (const v of byBoard.values()) if (v[i] && picks.length < max) picks.push(v[i]!)
  return pool(
    picks.map((p, i) => async () => {
      const kind = MISTAKES[i % MISTAKES.length]!
      const dir = join(OUT, "runs", p.c.id)
      const base = JSON.parse(readFileSync(join(dir, "guided.json"), "utf8"))
      const guides: any[] = base.report?.guides ?? []
      const bundles = guides.map((g) => ((g.bus ?? g.pair ?? g.trace) === p.bus && Array.isArray(g.path) ? mistake(g, kind) : g))
      const sdir = join(dir, `seeded-${p.bus}-${kind}`)
      mkdirSync(sdir, { recursive: true })
      const first = await render(p.c, "guided", join(sdir, "guided"), bundles)
      const rounds = first.fatal ? [] : await fixLoop(p.c, first, sdir)
      const g = grade(p.c, first, rounds, existsSync(join(dir, "default.json")) ? JSON.parse(readFileSync(join(dir, "default.json"), "utf8")) : undefined).find((x) => x.bus === p.bus)
      if (g) pictures(p.c, sdir, first, rounds, undefined, [g], `${p.c.id}__${p.bus}__${kind}`, join(dir, "default"))
      return { board: p.c.id, bus: p.bus, mistake: kind, grade: g }
    }),
  )
}

mkdirSync(OUT, { recursive: true })
const t0 = Date.now()
const results = await pool(cases.map((c) => () => runCase(c).catch((e) => ({ id: c.id, group: c.group, title: c.title, fatal: String(e?.stack ?? e).slice(0, 800), grades: [] }))))
const seededResults = flag("--seeded") ? await seeded(results) : []
const out = { date: new Date().toISOString(), minutes: +((Date.now() - t0) / 60000).toFixed(1), results, seeded: seededResults }
writeFileSync(join(OUT, "results.json"), JSON.stringify(out, null, 1))
const { summaryMarkdown } = await import("./summary")
writeFileSync(join(OUT, "summary.md"), summaryMarkdown(out))
console.log(summaryMarkdown(out))

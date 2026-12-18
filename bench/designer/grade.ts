/**
 * Grades for the designer benchmark (brief D-015).
 *
 * Intent kept (a bus that routes): every line routed, no DRC errors on its copper, no two of its lanes cross,
 * at least 80% of its copper runs within 1 mm of another of its lanes (parallel), no length or skew error, no
 * more vias than the default autorouter used on the same bus, and no line whose copper stitches between layers
 * (more than 3 changes in 15 mm) or turns back on itself (the copper grade's `hops` and `hairpins`, D-035).
 *
 * Refusal quality (a bus that doesn't route): an error code, a fix, and whether the agent's fix loop (swap in the
 * first mechanical fix, route again, at most 8 runs; `--rounds N`) gets it routed with intent kept. A refusal whose only fixes
 * are design questions is counted as "asks the user": right when the fix is a pin or placement change.
 */
import type { BoardCase } from "./cases"

export const PARALLEL_MIN = 0.8

export interface Copper {
  routed: number
  lines: number
  drc: number
  crossings: number
  grouped: number
  vias: number
  length: number
}

export interface BusGrade {
  bus: string
  lines: number
  /** One line each for the pictures and the summary. */
  asWritten: string
  afterFix?: string
  default?: string
  verdict: "intent kept" | "intent broken" | "fixed by the loop" | "asks the user" | "refused, no fix" | "refused, fix fails" | "not run"
  ours?: Copper
  fixed?: Copper
  def?: Copper
  /** Why intent counts as broken (empty when kept). */
  broken?: string[]
  refusal?: { code: string; what: string; mechanical: boolean; design: boolean; question?: string; routerMs: number }
  loop?: { rounds: number; routed: boolean; codes: string[] }
}

const copperOf = (r: any, bus: string): Copper | undefined => r?.buses?.[bus]

/**
 * The copper grade's flags for a bus (brief D-035), over all its parts: lines that stitch between layers (`hops`) or
 * double back (`hairpins`). Empty on a run whose report has no copper grades.
 */
export function copperFlags(r: any, bus: string): string[] {
  const mine = (r?.report?.bundles ?? []).filter((b: any) => b.bundle === bus || b.bundle.split("/")[0] === bus || b.bundle.startsWith(`${bus}~`))
  return [...new Set<string>(mine.flatMap((b: any) => (b.quality?.flags ?? []).filter((f: string) => /^(hops|hairpins) /.test(f))))]
}

/** Why a routed bus breaks intent ([] = kept). */
export function intentBroken(c: Copper | undefined, def: Copper | undefined, errors: any[], copper: string[] = []): string[] {
  if (!c) return ["no copper"]
  const why: string[] = []
  if (c.routed < c.lines) why.push(`${c.routed}/${c.lines} lines`)
  if (c.drc) why.push(`${c.drc} DRC`)
  if (c.crossings) why.push(`${c.crossings} crossings`)
  if (c.lines > 1 && c.grouped < PARALLEL_MIN) why.push(`${Math.round(c.grouped * 100)}% parallel`)
  if (def && def.routed === def.lines && c.vias > def.vias) why.push(`${c.vias} vias vs ${def.vias}`)
  for (const e of errors) why.push(e.code)
  // D-035: copper that weaves between layers or turns back on itself isn't what the designer asked for.
  why.push(...copper)
  return why
}

const fmt = (c?: Copper) => (c ? `${c.routed}/${c.lines}, ${c.vias} vias, ${c.length.toFixed(0)} mm${c.drc ? `, ${c.drc} DRC` : ""}` : "-")

export function grade(bc: BoardCase, ours: any, rounds: any[], def: any): BusGrade[] {
  // The lanes file keys a pair as "pair NAME"; the copper groups name it NAME. Count each bus once.
  const bare = (n: string) => n.replace(/^pair /, "")
  const names = [...new Set([...Object.keys(ours?.buses ?? {}), ...Object.keys(ours?.lanes?.buses ?? {}).map(bare)])]
  return names.map((bus): BusGrade => {
    const entry = ours?.lanes?.buses?.[bus] ?? ours?.lanes?.buses?.[`pair ${bus}`]
    const errs = (entry?.issues ?? []).filter((i: any) => i.severity === "error")
    const c = copperOf(ours, bus)
    const d = copperOf(def, bus)
    const lines = c?.lines ?? d?.lines ?? 0
    const g: BusGrade = { bus, lines, asWritten: "", verdict: "not run", ours: c, def: d, default: d ? fmt(d) : def?.fatal ? "timed out or failed" : undefined }
    if (ours?.fatal) return { ...g, asWritten: `crashed: ${ours.fatal.slice(0, 80)}` }
    if (!errs.length && c && c.routed === c.lines) {
      const broken = intentBroken(c, d, [], copperFlags(ours, bus))
      return { ...g, asWritten: broken.length ? `routed, ${broken.join(", ")}` : `routed, ${fmt(c)}`, broken, verdict: broken.length ? "intent broken" : "intent kept" }
    }
    const e = errs[0]
    const fixes = errs.flatMap((i: any) => i.fixes ?? [])
    const mechanical = fixes.some((f: any) => f.kind === "mechanical")
    const design = fixes.find((f: any) => f.kind === "design")
    g.refusal = { code: e?.code ?? "UNROUTED", what: String(e?.what ?? "").slice(0, 300), mechanical, design: !!design, question: design?.question, routerMs: ours?.routerMs ?? 0 }
    g.asWritten = `refused ${g.refusal.code}${mechanical ? " (mechanical fix)" : design ? " (design question)" : ""}`
    // The loop, followed for this bus.
    let lastRound: any
    const codes: string[] = []
    for (const r of rounds) {
      lastRound = r
      const re = (r?.lanes?.buses?.[bus]?.issues ?? []).filter((i: any) => i.severity === "error")
      codes.push(re[0]?.code ?? "ok")
    }
    const fc = lastRound ? copperOf(lastRound, bus) : undefined
    const fixedErrs = lastRound ? (lastRound?.lanes?.buses?.[bus]?.issues ?? []).filter((i: any) => i.severity === "error") : errs
    const fixedOk = !!fc && fc.routed === fc.lines && !fixedErrs.length && intentBroken(fc, d, [], copperFlags(lastRound, bus)).length === 0
    if (mechanical) {
      g.fixed = fc
      g.loop = { rounds: rounds.length, routed: fixedOk, codes }
      g.afterFix = fixedOk ? `routed, ${fmt(fc)}` : fc && fc.routed === fc.lines ? `routed, ${intentBroken(fc, d, fixedErrs, copperFlags(lastRound, bus)).join(", ")}` : `still refused ${codes.at(-1) ?? ""}`
      g.verdict = fixedOk ? "fixed by the loop" : "refused, fix fails"
    } else g.verdict = design ? "asks the user" : "refused, no fix"
    return g
  })
}

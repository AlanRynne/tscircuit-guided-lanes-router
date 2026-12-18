/** The designer benchmark's summary as Markdown: the headline, then one row per bus. */
import type { BusGrade } from "./grade"

export function summaryMarkdown(out: { date: string; minutes: number; results: any[]; seeded?: any[] }): string {
  const all: (BusGrade & { board: string; group: string })[] = out.results.flatMap((r) => (r.grades ?? []).map((g: BusGrade) => ({ ...g, board: r.id, group: r.group })))
  const n = (v: BusGrade["verdict"]) => all.filter((g) => g.verdict === v).length
  const refused = all.filter((g) => g.refusal)
  const fast = refused.filter((g) => g.refusal!.routerMs < 2000).length
  // One hand-off per bus neighbourhood (srj13), or per whole board (--whole, and fixture boards).
  const handoffs = out.results.flatMap((r) => [r.handoff ?? []].flat().map((h: any) => ({ id: r.id, h })))
  const better = handoffs.filter(({ h }) => {
    const d = h.default
    const g = h.guided
    if (d.fatal || g.fatal) return !g.fatal && !!d.fatal
    return g.routed >= d.routed && g.drc <= d.drc && (g.vias < d.vias || g.ms < d.ms)
  }).length
  const lines = [
    `# Designer benchmark, ${out.date.slice(0, 10)}`,
    "",
    `**${n("intent kept")} of ${all.length} buses kept intent as written; ${n("fixed by the loop")} more after the fix loop. ` +
      `${refused.length} refusals: ${n("fixed by the loop")} fixed by the loop, ${n("refused, fix fails")} where the mechanical fix didn't work, ${n("asks the user")} asking the user, ${n("refused, no fix")} with no fix. ` +
      `For ${fast} of ${refused.length} refusals the whole phase (every bus on that board) answered in under 2 s.` +
      (handoffs.length ? ` Hand-off better on ${better} of ${handoffs.length} (routed and DRC no worse, fewer vias or faster).` : "") +
      `**`,
    "",
    `Run took ${out.minutes} min. Intent kept = all lines routed, DRC 0, no crossings, at least 80% parallel, no more vias than the default router on the same bus.`,
    "",
    "| Board | Bus | Lines | Verdict | Ours as written | After fix loop | Default router |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...all.map((g) => `| ${g.board} | ${g.bus} | ${g.lines} | ${g.verdict} | ${g.asWritten} | ${g.afterFix ?? ""} | ${g.default ?? ""} |`),
  ]
  if (handoffs.length) {
    lines.push("", "## Hand-off", "", "| Board | Bus | Default alone | Ours, then default |", "| --- | --- | --- | --- |")
    const f = (x: any) => (x.fatal ? `failed: ${String(x.fatal).slice(0, 60)}` : `${x.routed}/${x.connections} routed, ${x.vias} vias, ${x.drc} DRC, ${(x.ms / 1000).toFixed(0)} s`)
    for (const { id, h } of handoffs) lines.push(`| ${id} | ${h.bus ?? "whole board"} | ${f(h.default)} | ${f(h.guided)} |`)
  }
  if (out.seeded?.length) {
    const s = out.seeded
    const fixed = s.filter((x) => x.grade?.verdict === "fixed by the loop" || x.grade?.verdict === "intent kept").length
    lines.push("", "## Seeded mistakes", "", `${fixed} of ${s.length} seeded mistakes end with the bus routed and intent kept (by the router itself, or by the fix loop).`, "", "| Board | Bus | Mistake | Verdict | As seeded | After fix loop |", "| --- | --- | --- | --- | --- | --- |")
    for (const x of s) lines.push(`| ${x.board} | ${x.bus} | ${x.mistake} | ${x.grade?.verdict ?? "-"} | ${x.grade?.asWritten ?? "-"} | ${x.grade?.afterFix ?? ""} |`)
  }
  return `${lines.join("\n")}\n`
}

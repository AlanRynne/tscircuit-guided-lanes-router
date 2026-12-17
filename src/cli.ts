#!/usr/bin/env bun
/**
 * `guided-lanes check <board.tsx>`: render a tscircuit board, collect every guided-lanes phase's report, and write
 * the lanes file beside it (`board.lanes.json`, see src/lanes-file.ts): each bus's guide as routed and its issues
 * with their fixes. Prints one line per bus and per issue. Exit code 1 when any bus has an error, 0 otherwise.
 *
 * The board file's default export is what tscircuit renders: a component (`() => <board>…</board>`) or an
 * element. Its guidedLanes() phases need nothing extra: they hand their reports to the check while it renders.
 *
 *   guided-lanes check board.tsx [--out path.lanes.json] [--json]
 */
import { createElement, type ReactElement } from "react"
import { resolve } from "node:path"
import { writeFileSync } from "node:fs"
import { REPORT, type ReportHook } from "./capture"
import { lanesFileOf, type LanesFile, type PhaseReport } from "./lanes-file"

/** The lanes file's path for a board file: `board.tsx` → `board.lanes.json`. */
export const lanesPathOf = (board: string) => board.replace(/(\.circuit)?\.[jt]sx?$/, "") + ".lanes.json"

// Kept out of the type checker's and bundler's reach, as in src/handoff.ts: @tscircuit/core is a peer dependency.
const CORE = "@tscircuit/core"

/** Render a board element and collect its guided-lanes phases' reports as a lanes file. */
export async function checkBoard(element: ReactElement): Promise<LanesFile> {
  const { RootCircuit } = (await import(CORE)) as { RootCircuit: new () => { schematicDisabled: boolean; add(e: ReactElement): void; renderUntilSettled(): Promise<void> } }
  const reports: PhaseReport[] = []
  const g = globalThis as { [REPORT]?: ReportHook }
  const before = g[REPORT]
  g[REPORT] = (report, config) => void reports.push({ ...(config.name ? { phase: config.name } : {}), report })
  try {
    const circuit = new RootCircuit()
    circuit.schematicDisabled = true
    circuit.add(element)
    await circuit.renderUntilSettled()
  } finally {
    g[REPORT] = before
  }
  return lanesFileOf(reports)
}

/** One line per bus and per issue, for a terminal. */
export function summary(file: LanesFile): string[] {
  const lines: string[] = []
  for (const i of file.phase ?? []) lines.push(`phase: ${i.severity} ${i.id} ${i.code}: ${i.what}`)
  for (const [name, e] of Object.entries(file.buses)) {
    lines.push(`${name}: ${e.status}`)
    for (const i of e.issues) lines.push(`  ${i.severity} ${i.id} ${i.code}: ${i.what}${i.fixes.length ? ` (${i.fixes.map((f) => f.kind).join(", ")} fix${i.fixes.length > 1 ? "es" : ""})` : ""}`)
  }
  return lines
}

async function main(argv: string[]) {
  const [cmd, board, ...rest] = argv
  if (cmd !== "check" || !board) {
    console.error("usage: guided-lanes check <board.tsx> [--out path.lanes.json] [--json]")
    return 2
  }
  const outAt = rest.indexOf("--out")
  const out = outAt >= 0 ? rest[outAt + 1]! : lanesPathOf(board)
  const mod = await import(resolve(board))
  const exp = mod.default
  if (!exp) {
    console.error(`${board} has no default export (a board component or element)`)
    return 2
  }
  const element: ReactElement = typeof exp === "function" ? createElement(exp) : exp
  const file = await checkBoard(element)
  writeFileSync(out, JSON.stringify(file, null, 2) + "\n")
  if (rest.includes("--json")) console.log(JSON.stringify(file, null, 2))
  else {
    for (const l of summary(file)) console.log(l)
    console.log(`wrote ${out}`)
  }
  const errors = Object.values(file.buses).some((e) => e.status !== "routed") || (file.phase ?? []).some((i) => i.severity === "error")
  return errors ? 1 : 0
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)))

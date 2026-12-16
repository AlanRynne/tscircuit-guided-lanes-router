import { expect, test } from "bun:test"
import { readFileSync } from "fs"
import { solveGuidedLanes } from "../src"

// A tap bus from a tscircuit-autorouter benchmark board whose tapered lanes fail a check: with `tee` asked for
// and no end able to take a T, it must still fall back to untapered lanes (it used to throw ENTRY_PITCH_TOO_SMALL).
const srj = JSON.parse(readFileSync(new URL("./fixtures/srj13-ex09-b5.json", import.meta.url), "utf8"))
const bundle = {
  bus: "B5",
  path: [{ x: 50.6, y: -7.5 }, { x: 50.6, y: -16.5 }, { x: 5, y: -16.5 }, { x: 5, y: 7.75 }, { x: 11, y: 7.75 }],
  pcbTraceSpacing: "0.28mm",
  entry: "taps" as const,
  maxUncoupled: "15mm",
}

test("tee with no T to make keeps the tapered-taps fallback", () => {
  const off = solveGuidedLanes(srj, { bundles: [bundle] } as any)
  expect(off.report.bundles[0]!.taper?.untapered).toMatch(/ENTRY_PITCH_TOO_SMALL/)
  const on = solveGuidedLanes(srj, { bundles: [{ ...bundle, tee: true }] } as any)
  expect(on.traces.length).toBe(off.traces.length)
  expect(on.report.bundles[0]!.taper?.untapered).toMatch(/ENTRY_PITCH_TOO_SMALL/)
  expect(on.report.bundles[0]!.tee?.fallback).toBeUndefined()
})

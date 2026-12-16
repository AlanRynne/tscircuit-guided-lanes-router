// For every fixture with a tap bundle: route it with taper off and with the default, report what changed.
import { allFixtures } from "../../examples/fixtures"
import { renderWithLanes } from "../../tests/fixtures/harness"
import { writePcbSnapshot } from "../../tests/fixtures/snapshot"
import { mkdirSync } from "node:fs"
const O = import.meta.dir + "/out/fixtures"
mkdirSync(O, { recursive: true })
const only = process.argv[2]?.split(",")
const tapFx = allFixtures.filter((f) => f.bundles.some((b) => b.entry === "taps") && (!only || only.includes(f.id)))
console.log(tapFx.length, "tap fixtures:", tapFx.map((f) => f.id).join(" "))
const geo = (r: any) => JSON.stringify(r.traces.map((t: any) => t.route.map((p: any) => [p.x?.toFixed(3), p.y?.toFixed(3)])))
for (const f of tapFx) {
  const t0 = performance.now()
  const off = await renderWithLanes(f.board, f.bundles.map((b) => ({ ...b, taper: false })), f.options, f.withCircuit)
  const on = await renderWithLanes(f.board, f.bundles, f.options, f.withCircuit)
  const err = (r: any) => r.errors.find((e: any) => /bundle/.test(e.message ?? ""))?.message?.slice(0, 90) ?? "ok"
  const same = geo(off) === geo(on)
  const tp = on.report?.bundles.map((b: any) => b.taper ? `${b.taper.jogs.length}j${b.taper.skipped?.length ? "/" + b.taper.skipped.length + "s" : ""}${b.taper.off ? " off:" + b.taper.off : ""}${b.taper.untapered ? " UNTAPERED:" + b.taper.untapered.slice(0, 80) : ""}` : "-").join(";")
  const len = (r: any) => r.report?.bundles.reduce((a: number, b: any) => a + b.totalLength, 0)?.toFixed(1)
  console.log(`${f.id.padEnd(22)} ${same ? "same   " : "CHANGED"} off:${err(off)} drc ${off.drc.length} len ${len(off)} | on:${err(on)} drc ${on.drc.length} len ${len(on)} | ${tp} | ${((performance.now() - t0) / 1000).toFixed(1)}s`)
  if (!same) {
    writePcbSnapshot(off.circuitJson, `${O}/${f.id}-off.svg`, { path: `${O}/${f.id}-off.png`, width: 1200 })
    writePcbSnapshot(on.circuitJson, `${O}/${f.id}-on.svg`, { path: `${O}/${f.id}-on.png`, width: 1200 })
  }
}

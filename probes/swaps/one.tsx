/** Render one fixture by id to /tmp/one/<id>.png and print errors, DRC and its report's bundles. bun probes/swaps/one.tsx ID */
import { allFixtures } from "../../examples/fixtures"
import { renderWithLanes } from "../../tests/fixtures/harness"
import { writePcbSnapshot } from "../../tests/fixtures/snapshot"
const f = allFixtures.find((x) => x.id === process.argv[2])!
const r = await renderWithLanes(f.board, f.bundles, f.options, f.withCircuit)
console.log("errors", r.errors.map((e: any) => e.message).slice(0, 3), "drc", r.drc.map((e: any) => e.message).slice(0, 3))
for (const b of r.report?.bundles ?? []) console.log(b.bundle, "skew", b.skew.toFixed(3), "bumps", b.bumps, "lanes", b.lanes.map((l: any) => `${l.connection} ${l.length.toFixed(2)} vias ${l.vias?.length ?? 0}`).join(" | "), "swaps", JSON.stringify(b.swaps?.map((s: any) => ({ at: s.at, len: s.length, vias: s.vias }))), "warn", b.warnings)
writePcbSnapshot(r.circuitJson, `/tmp/one/${f.id}.svg`, { path: `/tmp/one/${f.id}.png`, width: 1600 })

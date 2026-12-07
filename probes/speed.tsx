// Times the guided-lanes phase per fixture (start to complete, apart from the rest of the render) and writes
// its output bytes, so a speed change can be checked byte for byte against a run on the base branch.
// bun probes/speed.tsx <outdir> [ids...]
import { allFixtures } from "../examples/fixtures"
import { guidedLanes } from "../src"
import { RootCircuit } from "@tscircuit/core"
import { createHash } from "node:crypto"
import { writeFileSync, mkdirSync } from "node:fs"

const [outDir, ...ids] = process.argv.slice(2)
mkdirSync(outDir!, { recursive: true })
const list = ids.length ? allFixtures.filter((f) => ids.includes(f.id)) : allFixtures
for (const f of list) {
  let report: any
  let ms = 0
  const c = new RootCircuit()
  // The schematic has no effect on the PCB and is most of the render on some boards (CROSS-2L: 26 of 27 s).
  c.schematicDisabled = true
  const lanes = guidedLanes({ ...(f.options ?? {}), ...(f.withCircuit ? { circuit: c } : {}), bundles: f.bundles, onReport: (r: any) => (report = r) })
  const algorithmFn = async (s: any) => {
    const r: any = await lanes(s)
    const start = r.start.bind(r)
    let t0 = 0
    r.start = () => ((t0 = performance.now()), start())
    r.on("complete", () => (ms += performance.now() - t0))
    r.on("error", () => (ms += performance.now() - t0))
    return r
  }
  const tr = performance.now()
  c.add(f.board(<autoroutingphase name="lanes" phaseIndex={1} algorithmFn={algorithmFn} />, lanes))
  await c.renderUntilSettled()
  const total = performance.now() - tr
  const cj = c.getCircuitJson() as any[]
  const bytes = JSON.stringify({
    traces: cj.filter((e) => e.type === "pcb_trace"),
    errors: cj.filter((e) => String(e.type).endsWith("_error")).map((e) => e.message),
    report,
  })
  writeFileSync(`${outDir}/${f.id}.json`, bytes)
  const h = createHash("sha1").update(bytes).digest("hex").slice(0, 10)
  console.log(`${f.id.padEnd(28)} ${Math.round(ms).toString().padStart(7)} ms  total ${Math.round(total)} ms  ${h}`)
}

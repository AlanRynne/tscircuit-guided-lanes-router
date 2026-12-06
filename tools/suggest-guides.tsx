import { RootCircuit } from "@tscircuit/core"
import { noRouting } from "../examples/lib"
import { formatGuides, suggestGuides } from "../src"

/**
 * Print a suggested guide tree for a fixture's tree bundle, ready to paste into its bundle config:
 * bun tools/suggest-guides.tsx DIRECT-AUTO [snap mm]
 */
if (import.meta.main) {
  const { allFixtures } = await import("../examples/fixtures")
  const [id, snap] = process.argv.slice(2)
  const f = allFixtures.find((x) => x.id === id)
  const bundle = f?.bundles.find((b) => b.tree && b.vias !== "auto")
  if (!f || !bundle) {
    console.error(`usage: bun tools/suggest-guides.tsx <fixture id> [snap mm]; fixtures with tree: "auto" and no vias: "auto": ${allFixtures.filter((x) => x.bundles.some((b) => b.tree && b.vias !== "auto")).map((x) => x.id).join(", ")}`)
    process.exit(1)
  }
  let srj: any
  const c = new RootCircuit()
  c.add(f.board(<autoroutingphase name="suggest" phaseIndex={1} algorithmFn={async (x: any) => ((srj ??= x), noRouting(x))} />))
  await c.renderUntilSettled()
  const g = suggestGuides(srj, bundle, f.bundles.indexOf(bundle), snap ? { snap: +snap } : {})
  console.log(formatGuides(g))
  for (const n of g.notes) console.log(`// ${n}`)
}

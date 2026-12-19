/**
 * Mixer p7 routed by our router on the guide built from the field tree (fermat.ts → out/field-guide-p7.json).
 *   source probes/heat-field/env.sh; bun probes/heat-field/fermat.ts && bun probes/heat-field/route-field.tsx
 * Picture with guides on top: out/p7-field.png (via routeP7). Metrics and any refusal on stdout.
 */
import { routeP7 } from "./route-p7"
import { problems } from "../../mixer/problems"
const P = problems.p7!
const handBundle = (() => { let b: any; P.phases((_i: number, bs: any[]) => (b = bs[0]), null as any); return b })()
const guide = await Bun.file(`${import.meta.dir}/out/field-guide-p7.json`).json()
const bundle = { ...handBundle, path: guide.path, branches: guide.branches }
const r = await routeP7("fieldtree", bundle)
const err = (r as any).error as string | undefined
const m = err?.match(/at (source_trace_\d+).*?a guide through \((-?[\d.]+), (-?[\d.]+)\)/)
if (m) {
  const f = `${import.meta.dir}/out/field-forced.json`
  const list = (await Bun.file(f).exists()) ? await Bun.file(f).json() : []
  if (list.some((q: any) => q.name === m[1])) { console.log("SAME_PAD_AGAIN " + m[1]); process.exit(3) }
  list.push({ name: m[1], x: +m[2]!, y: +m[3]! })
  await Bun.write(f, JSON.stringify(list))
  console.log("FORCED " + m[1]); process.exit(2)
}
if (err) { console.log("REFUSED " + err.slice(0, 400)); process.exit(4) }
console.log(JSON.stringify({ routed: r.routed, of: r.of, drc: r.drc, issues: r.issues }))

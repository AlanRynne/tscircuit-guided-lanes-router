/** Render BIG-PAD-TAPS and crop it: bun probes/big-pad-taps/render.tsx <tag> (before = on dev, after = this branch). */
import { mkdirSync } from "node:fs"
import { bigPadBoard, bigPadBundles } from "../../examples/big-pad-taps"
import { renderWithLanes } from "../../tests/fixtures/harness"
import { writePcbSnapshot } from "../../tests/fixtures/snapshot"
import { crop } from "../crop"
const tag = process.argv[2] ?? "after"
mkdirSync("/tmp/bpt", { recursive: true })
const r = await renderWithLanes(bigPadBoard, bigPadBundles())
const err = r.errors.find((e: any) => /in bundle/.test(e.message ?? ""))
console.log(tag, err ? err.message.slice(0, 200) : `routed ${r.traces.length}, drc ${r.drc.length}`)
writePcbSnapshot(r.circuitJson, `/tmp/bpt/${tag}.svg`)
const title = err ? `${tag}: refused, ${err.message.split(":")[0]!.replace(/ in bundle.*/, "")} (tap 1.22 mm from its lane)` : `${tag}: routed, DRC clean`
await crop(`/tmp/bpt/${tag}.svg`, `/tmp/bpt/${tag}.png`, 60, 44, { x0: -24, x1: 20, y0: -14, y1: 19 }, 1400, title)
await crop(`/tmp/bpt/${tag}.svg`, `/tmp/bpt/${tag}-zoom.png`, 60, 44, { x0: -22, x1: -14, y0: 0, y1: 12 }, 1000, title)

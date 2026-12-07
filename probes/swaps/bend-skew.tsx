/**
 * How much skew a swapped bus picks up at bends today (swapped buses skip the per-bend skew correction).
 * An 8-lane bus with two 90° bends, wired natural and wired reversed (SWAP-REV's map), routed by guided-lanes.
 *   bun probes/swaps/bend-skew.tsx
 */
import { RootCircuit } from "@tscircuit/core"
import { busBoard, lanesPhase } from "../../examples/lib"
import { guidedLanes } from "../../src"
import { writePcbSnapshot } from "../../tests/fixtures/snapshot"

const OUT = process.env.OUT ?? "/tmp/complete"
const path = [{ x: -26, y: -6 }, { x: -6, y: -6 }, { x: -6, y: 6 }, { x: 26, y: 6 }]
for (const [id, map] of [["BEND-NATURAL", (k: number) => k], ["BEND-REV", (k: number) => 9 - k], ["BEND-FAR", (k: number) => (k === 1 ? 8 : k === 8 ? 1 : k)]] as const) {
  const c = new RootCircuit()
  c.add(busBoard({ n: 8, y0: -6, y1: 6, map, maxLengthSkew: process.env.SKEW ?? "5mm" })(lanesPhase(guidedLanes({ bundles: [{ bus: "BUS", path, ...(process.env.ZONE ? { tune: { at: "auto" as const } } : {}) }] }))))
  await c.renderUntilSettled()
  const cj = c.getCircuitJson() as any[]
  const errs = cj.filter((e) => String(e.type).endsWith("_error"))
  const lens = cj.filter((e) => e.type === "pcb_trace").map((t) => {
    let L = 0
    let v = 0
    for (let k = 1; k < t.route.length; k++) L += Math.hypot(t.route[k].x - t.route[k - 1].x, t.route[k].y - t.route[k - 1].y)
    for (const p of t.route) if (p.route_type === "via") v++
    return { L, v, tot: L + v * 1.6 }
  })
  const tot = lens.map((l) => l.tot)
  console.log(id, "errors", errs.length, errs[0]?.message?.slice(0, 120) ?? "", "| skew (incl. 1.6 mm/via)", (Math.max(...tot) - Math.min(...tot)).toFixed(2), "mm | planar", lens.map((l) => l.L.toFixed(2)).join(" "), "| vias", lens.map((l) => l.v).join(" "))
  writePcbSnapshot(cj, `${OUT}/${id}.svg`, { path: `${OUT}/${id}.png`, width: 1600 })
}

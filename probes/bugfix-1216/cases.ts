// Before/after cases for the trace via-row fix and the 0.25 mm swap-block fix (16 Dec 2026).
// bun probes/bugfix-1216/cases.ts <out.json>   (run on dev for "before", on the fix branch for "after")
import { writeFileSync } from "fs"
import { solveGuidedLanes } from "../../src"
import { renderBoard } from "../../tests/helpers/plan"

const P = (x: number, y: number, layer?: string) => (layer ? { x, y, layer } : { x, y })
const cases: Record<string, () => { srj: any; cfg: any }> = {
  // One clock line whose start pad sits 0.00005 mm off the guide, with a via row down to bottom and back.
  "trace-via-row": () => ({
    srj: renderBoard({ starts: [{ name: "clk", at: [-30, 0.00005] }] }),
    cfg: { bundles: [{ trace: "clk", path: [P(-29, 0), P(-20, 0, "bottom"), P(10, 0, "top"), P(29, 0)] }] },
  }),
  // Four lanes at 0.25 mm whose far end is wired in reverse: the swap block needs vias closer than a trace may pass.
  "swap-025": () => {
    const names = ["a", "b", "c", "d"]
    const srj: any = renderBoard({ starts: names.map((name, i) => ({ name, at: [-30, (1.5 - i) * 1.27] as [number, number] })), endOrder: { BUS: [...names].reverse() } })
    srj.minViaDiameter = 0.3
    srj.buses[0].traceWidth = 0.1
    return { srj, cfg: { bundles: [{ bus: "BUS", path: [P(-27, 0), P(27, 0)], pcbTraceSpacing: "0.25mm", maxUncoupled: "30mm" }] } }
  },
}
const out: Record<string, unknown> = {}
for (const [id, mk] of Object.entries(cases)) {
  const { srj, cfg } = mk()
  try {
    const r = solveGuidedLanes(srj, cfg)
    out[id] = { srj, traces: r.traces }
  } catch (e: any) {
    out[id] = { srj, error: `${e.code ?? "internal error"}: ${String(e.message).replace(/^[A-Z_]+ /, "")}` }
  }
}
writeFileSync(process.argv[2]!, JSON.stringify(out))

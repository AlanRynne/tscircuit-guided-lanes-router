/**
 * Dump the routing data tscircuit hands our phase for mixer p7 and CROSS-2L, for the heat-field prototype.
 *   BO_ORDER=... bun probes/heat-field/capture.tsx
 * Writes out/p7.srj.json and out/cross.srj.json.
 */
import React from "react"
import { RootCircuit } from "@tscircuit/core"
import { noRouting } from "../../examples/lib"
import { problems } from "../../mixer/problems"
import { crossFixture } from "../../examples/cross"

async function capture(board: (phase: any) => any, phaseIndex: number) {
  let srj: any
  const c = new RootCircuit()
  c.schematicDisabled = true
  c.add(board(<autoroutingphase name="cap" phaseIndex={phaseIndex} algorithmFn={async (x: any) => { srj ??= x; return noRouting(x) }} />))
  await c.renderUntilSettled()
  const cj = c.getCircuitJson() as any[]
  const names = Object.fromEntries(cj.filter((e) => e.type === "source_trace").map((e) => [e.source_trace_id, e.name ?? ""]))
  return { srj, names }
}
const p7 = await capture((ph) => problems.p7!.board(ph), 0)
await Bun.write(`${import.meta.dir}/out/p7.srj.json`, JSON.stringify(p7))
const cross = await capture((ph) => crossFixture.board(ph), 1)
await Bun.write(`${import.meta.dir}/out/cross.srj.json`, JSON.stringify(cross))
for (const [k, v] of Object.entries({ p7, cross })) console.log(k, v.srj.obstacles.length, "obstacles", v.srj.connections.length, "connections", JSON.stringify(v.srj.bounds), v.srj.layerCount, v.srj.minTraceWidth, v.srj.defaultObstacleMargin ?? "")

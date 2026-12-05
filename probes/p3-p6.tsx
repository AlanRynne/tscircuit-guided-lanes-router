import { RootCircuit } from "@tscircuit/core"
import { writeFileSync } from "node:fs"
const captured: any[] = []
const dumpFn = async (srj: any) => { captured.push(srj); const l: any = {}; return { input: srj, isRouting: false,
  start() { setTimeout(() => (l.complete ?? []).forEach((f: any) => f({ type: "complete", traces: [] })), 0) }, stop() {},
  on(e: string, cb: any) { (l[e] ??= []).push(cb) }, solveSync() { return [] } } }
const c = new RootCircuit()
c.add(
  <board width="80mm" height="40mm">
    <autoroutingphase name="early" phaseIndex={0} />
    <autoroutingphase name="lanes" phaseIndex={1} algorithmFn={dumpFn} />
    <chip name="U1" footprint="soic8" pcbX={-20} pcbY={12} />
    <chip name="U2" footprint="soic8" pcbX={20} pcbY={12} />
    <trace name="DP" from=".U1 > .pin1" to=".U2 > .pin8" routingPhaseIndex={1} />
    <trace name="DM" from=".U1 > .pin2" to=".U2 > .pin7" routingPhaseIndex={1} />
    <differentialpair name="USB" positiveConnection="DP" negativeConnection="DM"
      pcbTraceGap="0.15mm" maxLengthSkew="0.635mm" maxUncoupledLength="4mm" />
    <pinheader name="J1" pinCount={3} pitch="2.54mm" pcbX={-20} pcbY={-10} />
    <trace name="S1" from=".J1 > .pin1" to=".J1 > .pin2" routingPhaseIndex={1} />
    <trace name="S2" from=".J1 > .pin2" to=".J1 > .pin3" routingPhaseIndex={1} />
    <resistor name="R1" resistance="1k" footprint="0603" pcbX={10} pcbY={-10} />
    <resistor name="R2" resistance="1k" footprint="0603" pcbX={10} pcbY={10} />
    <trace name="E0" from=".R1 > .pin1" to=".R2 > .pin1" routingPhaseIndex={0} />
  </board>,
)
await c.renderUntilSettled()
writeFileSync("probes/out-p3-p6.json", JSON.stringify(captured, null, 1))
for (const s of captured) {
  console.log("connections:", JSON.stringify(s.connections.map((x: any) => ({ n: x.name, root: x.rootConnectionName, merged: x.mergedConnectionNames, net: x.netConnectionName, w: x.nominalTraceWidth, pts: x.pointsToConnect.map((p: any) => `${p.port_selector}|${p.pointId}|${p.pcb_port_id}@${p.x.toFixed(2)},${p.y.toFixed(2)}/${p.layer}`) }))))
  console.log("pairs:", JSON.stringify(s.differentialPairs), "buses:", JSON.stringify(s.buses))
  console.log("traces(prev):", JSON.stringify(s.traces)?.slice(0, 600))
  const ph = s.obstacles.filter((o: any) => o.circuitJsonMetadata?.pcb_plated_hole_id); console.log("plated hole obstacle:", JSON.stringify(ph[0]))
  console.log("obstacle kinds:", [...new Set(s.obstacles.map((o: any) => Object.keys(o.circuitJsonMetadata ?? {}).join(",")))])
}

import { RootCircuit } from "@tscircuit/core"
import { writeFileSync } from "node:fs"

let captured: any[] = []
const dumpFn = async (srj: any) => {
  captured.push(srj)
  const listeners: Record<string, Function[]> = {}
  return {
    input: srj, isRouting: false,
    start() { setTimeout(() => (listeners.complete ?? []).forEach((f) => f({ type: "complete", traces: [] })), 0) },
    stop() {},
    on(ev: string, cb: Function) { (listeners[ev] ??= []).push(cb) },
    solveSync() { return [] },
  }
}

const c = new RootCircuit()
c.add(
  <board width="80mm" height="40mm">
    <autoroutingphase name="lanes" phaseIndex={1} algorithmFn={dumpFn} />
    <pinheader name="J1" pinCount={4} pitch="2.54mm" pcbX={-25} pcbY={0} pcbRotation={90} />
    <pinheader name="J2" pinCount={4} pitch="2.54mm" pcbX={25} pcbY={0} pcbRotation={90} />
    <chip name="U1" footprint="soic8" pcbX={-20} pcbY={12} />
    <chip name="U2" footprint="soic8" pcbX={20} pcbY={12} />
    <trace name="A1" from=".J1 > .pin1" to=".J2 > .pin1" />
    <trace name="A2" from=".J1 > .pin2" to=".J2 > .pin2" />
    <trace name="A3" from=".J1 > .pin3" to=".J2 > .pin3" />
    <trace name="A4" from=".J1 > .pin4" to=".J2 > .pin4" />
    <bus name="FADERS" routingPhaseIndex={1} pcbTraceWidth="0.2mm" pcbTraceSpacing="3w" maxLengthSkew="1mm"
      connections={["A1", "A2", "A3", "A4"]} />
    <trace name="DP" from=".U1 > .pin1" to=".U2 > .pin8" />
    <trace name="DM" from=".U1 > .pin2" to=".U2 > .pin7" />
    <differentialpair name="USB" positiveConnection="DP" negativeConnection="DM"
      pcbTraceGap="0.15mm" maxLengthSkew="0.635mm" maxUncoupledLength="4mm" />
  </board>,
)
await c.renderUntilSettled()
writeFileSync("probes/out-p1-p3.json", JSON.stringify(captured, null, 1))
const cj = c.getCircuitJson()
console.log("errors:", cj.filter((e: any) => e.type.includes("error")).map((e: any) => e.message ?? e.type).slice(0, 10))
console.log("calls:", captured.length)
for (const s of captured) {
  console.log("connections:", s.connections.map((x: any) => [x.name, x.source_trace_id, x.nominalTraceWidth ?? x.width, x.pointsToConnect.map((p: any) => `${p.port_selector}@${p.x.toFixed(2)},${p.y.toFixed(2)}/${p.layer}`)]))
  console.log("buses:", JSON.stringify(s.buses)); console.log("pairs:", JSON.stringify(s.differentialPairs))
  console.log("obstacles:", s.obstacles.length, JSON.stringify(s.obstacles[0]))
  console.log("keys:", Object.keys(s))
}

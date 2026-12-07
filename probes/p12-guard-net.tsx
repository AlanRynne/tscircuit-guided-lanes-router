import React from "react"
import { RootCircuit } from "@tscircuit/core"
import { runAllRoutingChecks } from "@tscircuit/checks"

// Phase 4 P: what does a routing phase see of a GND net (pads, traces in another phase, a copper pour),
// and what do core and the DRC do with GND copper this phase emits? Findings in docs/NOTES.md (brief P).
//   bun probes/p12-guard-net.tsx                    # what the phase sees; no guard
//   bun probes/p12-guard-net.tsx source_net_0       # a guard J1.pin5 -> J2.pin5 on the net id, plus 3 stitching-via traces: DRC 0
//   bun probes/p12-guard-net.tsx GND                # the same on the name "GND": core can't map it to the net
//   bun probes/p12-guard-net.tsx source_net_0 floating   # a guard that touches no pad: "disconnected endpoint"
//   add "pour" (and "unbroken") for a GND pour on the bottom; only an unbroken one reaches the phase
const Header = ({ name, x, y }: { name: string; x: number; y: number }) => (
  <chip name={name} pcbX={x} pcbY={y} footprint={
    <footprint>
      {[0, 1, 2, 3, 4].map((k) => (
        <smtpad key={k} shape="rect" width="1.5mm" height="0.6mm" pcbX={0} pcbY={(k - 2) * 1.27} portHints={[`pin${k + 1}`]} />
      ))}
    </footprint>
  } />
)
const pour = process.argv.includes("pour")
let seen: any
const emitName = process.argv[2] && !["pour", "unbroken", "floating"].includes(process.argv[2]) ? process.argv[2] : undefined
const fn = async (srj: any) => {
  seen = srj
  const ls: Record<string, any[]> = {}
  const traces = srj.connections.map((c: any, i: number) => {
    const [a, b] = c.pointsToConnect
    return { type: "pcb_trace", pcb_trace_id: `t${i}`, connection_name: c.name, route: [
      { route_type: "wire", x: a.x, y: a.y, width: 0.2, layer: "top" },
      { route_type: "wire", x: (a.x + b.x) / 2, y: a.y, width: 0.2, layer: "top" },
      { route_type: "wire", x: (a.x + b.x) / 2, y: b.y, width: 0.2, layer: "top" },
      { route_type: "wire", x: b.x, y: b.y, width: 0.2, layer: "top" },
    ] }
  })
  // A guard from J1.pin5 to J2.pin5 (both GND), and stitching vias each as a trace of its own (as src/guard.ts emits them).
  if (emitName) {
    const Y = (x: number, y: number) => ({ route_type: "wire", x, y, width: 0.2, layer: "top" })
    const floating = process.argv.includes("floating")
    traces.push({ type: "pcb_trace", pcb_trace_id: "guard_0", connection_name: emitName, route: floating ? [Y(-17, 4), Y(17, 4)] : [Y(-22, 2.54), Y(-18, 2.54), Y(-17, 4), Y(17, 4), Y(18, 2.54), Y(22, 2.54)] })
    for (const x of [-10, 0, 10]) traces.push({ type: "pcb_trace", pcb_trace_id: `stitch_${x}`, connection_name: emitName, route: [Y(x, 4), { route_type: "via", x, y: 4, from_layer: "top", to_layer: "bottom" }] })
  }
  return {
    input: srj, isRouting: false, solver: {},
    start: () => setTimeout(() => (ls.complete ?? []).forEach((cb) => cb({ type: "complete", traces })), 0),
    stop() {}, on: (e: string, cb: any) => void (ls[e] ??= []).push(cb), solveSync: () => traces,
  }
}
const board = (
  <board width="60mm" height="30mm">
    <Header name="J1" x={-22} y={0} />
    <Header name="J2" x={22} y={0} />
    <net name="GND" />
    <autoroutingphase name="lanes" phaseIndex={1} algorithmFn={fn as any} />
    <trace name="D1" from=".J1 > .pin1" to=".J2 > .pin1" routingPhaseIndex={1} />
    <trace name="G1" from=".J1 > .pin5" to="net.GND" routingPhaseIndex={2} />
    <trace name="G2" from=".J2 > .pin5" to="net.GND" routingPhaseIndex={2} />
    {pour ? <copperpour connectsTo="net.GND" layer="bottom" unbroken={process.argv.includes("unbroken")} /> : null}
  </board>
)
const circuit = new RootCircuit()
circuit.add(board)
await circuit.renderUntilSettled()
const cj = circuit.getCircuitJson() as any[]
console.log("connections", JSON.stringify(seen.connections.map((c: any) => ({ name: c.name, pts: c.pointsToConnect.map((p: any) => [p.x, p.y, p.layer]) }))))
console.log("obstacles", seen.obstacles.length, JSON.stringify(seen.obstacles.filter((o: any) => o.connectedTo?.length).map((o: any) => [o.type, o.center, o.width, o.height, o.layers, o.connectedTo])))
console.log("srj keys", Object.keys(seen))
console.log("traces in srj", (seen.traces ?? []).length)
console.log("pcb_traces", cj.filter((e) => e.type === "pcb_trace").map((t) => `${t.pcb_trace_id} src=${t.source_trace_id} net=${t.source_net_id ?? ""} conn=${t.connection_name ?? ""}`))
console.log("vias", cj.filter((e) => e.type === "pcb_via").map((v) => JSON.stringify(v)))
console.log("pours", cj.filter((e) => /pour|copper/.test(e.type)).map((e) => e.type))
console.log("errors", cj.filter((e) => /error/.test(e.type)).map((e) => `${e.type}: ${(e.message ?? "").slice(0, 140)}`))
const drc = await runAllRoutingChecks(cj as any)
console.log("drc", drc.map((e: any) => `${e.type}: ${(e.message ?? "").slice(0, 140)}`))

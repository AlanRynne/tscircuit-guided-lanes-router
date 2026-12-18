import React from "react"
import { RootCircuit } from "@tscircuit/core"
import { guidedLanes, GuidedBus } from "../../src"

// Does a later default-router phase keep our phase's copper? Each bus net also reaches a resistor that the
// implicit default phase routes, so the autorouter has a reason to rework our traces.
//   bun probes/frozen/p13-frozen.tsx plain | buslanes | isfixed
const Header = ({ name, x, y }: { name: string; x: number; y: number }) => (
  <chip name={name} pcbX={x} pcbY={y} footprint={
    <footprint>
      {[0, 1, 2, 3].map((k) => (
        <smtpad key={k} shape="rect" width="1.5mm" height="0.6mm" pcbX={0} pcbY={(k - 1.5) * 1.27} portHints={[`pin${k + 1}`]} />
      ))}
    </footprint>
  } />
)
const mode = process.argv[2] ?? "plain"
const lanes = guidedLanes({ bundles: [{ bus: "DATA", path: [{ x: -16, y: -1 }, { x: 0, y: -1 }, { x: 0, y: 4 }, { x: 16, y: 4 }] }] })
let emitted: any[] = []
const fn = async (srj: any) => {
  const r: any = await lanes(srj)
  const on = r.on.bind(r)
  r.on = (e: string, cb: any) =>
    on(e, e === "complete" ? (ev: any) => {
      emitted = ev.traces
      cb(mode === "isfixed" ? { ...ev, traces: ev.traces.map((t: any) => ({ ...t, isFixed: true })) } : ev)
    } : cb)
  return r
}
const board = (
  <board width="60mm" height="30mm" routeRemaining>
    <Header name="J1" x={-22} y={0} />
    <Header name="J2" x={22} y={5} />
    {[1, 2, 3].map((k) => <resistor key={k} name={`R${k}`} resistance="1k" footprint="0402" pcbX={-5 + 5 * k} pcbY={-10} />)}
    <autoroutingphase name="lanes" phaseIndex={1} algorithmFn={fn as any} {...(mode === "buslanes" ? { autorouter: "bus-lanes" } : {})} />
    {[1, 2, 3].map((k) => (
      <trace key={k} name={`D${k}`} from={`.J1 > .pin${k}`} to={`.J2 > .pin${k}`} routingPhaseIndex={1} />
    ))}
    {[1, 2, 3].map((k) => <trace key={`r${k}`} from={`.R${k} > .pin1`} to={`.J1 > .pin${k}`} />)}
    {[1, 2, 3].map((k) => <trace key={`g${k}`} from={`.R${k} > .pin2`} to={`.J2 > .pin4`} />)}
    <GuidedBus phase={lanes} name="DATA" routingPhaseIndex={1} pcbTraceWidth="0.2mm" pcbTraceSpacing="0.4mm" connections={["D1", "D2", "D3"]} />
  </board>
)
const circuit = new RootCircuit()
circuit.add(board)
await circuit.renderUntilSettled()
const cj = circuit.getCircuitJson() as any[]
const key = (route: any[]) => route.map((p) => `${p.route_type}:${(+p.x).toFixed(3)},${(+p.y).toFixed(3)}:${p.layer ?? p.from_layer}`).join(" ")
const final = cj.filter((e) => e.type === "pcb_trace")
const finalKeys = new Set(final.map((t) => key(t.route)))
const kept = emitted.filter((t) => finalKeys.has(key(t.route))).length
console.log(JSON.stringify({ mode, emitted: emitted.length, keptExactly: kept, finalTraces: final.length, vias: cj.filter((e) => e.type === "pcb_via").length,
  errors: cj.filter((e) => /error/.test(e.type)).map((e) => `${e.type}: ${(e.message ?? "").slice(0, 120)}`) }))
if (process.argv[3]) await Bun.write(process.argv[3], JSON.stringify(cj))

import { RootCircuit } from "@tscircuit/core"
import { PadRow } from "../examples/lib"
const captured: any[] = []
const dumpFn = async (srj: any) => { captured.push(srj); const l: any = {}; return { input: srj, isRouting: false,
  start() { setTimeout(() => (l.complete ?? []).forEach((f: any) => f({ type: "complete", traces: [] })), 0) }, stop() {},
  on(e: string, cb: any) { (l[e] ??= []).push(cb) }, solveSync() { return [] } } }
for (const variant of ["net", "selectors"]) {
  captured.length = 0
  const c = new RootCircuit()
  c.add(
    <board width="80mm" height="40mm">
      <autoroutingphase name="lanes" phaseIndex={1} algorithmFn={dumpFn} />
      <PadRow name="J1" n={2} x={-30} y={0} />
      <PadRow name="J2" n={2} x={30} y={0} />
      <PadRow name="TP" n={1} x={0} y={-4} rotation={90} />
      {variant === "net" ? (
        <>
          <net name="SIG" />
          <trace name="A" from=".J1 > .pin1" to="net.SIG" routingPhaseIndex={1} />
          <trace name="B" from=".J2 > .pin1" to="net.SIG" routingPhaseIndex={1} />
          <trace name="C" from=".TP > .pin1" to="net.SIG" routingPhaseIndex={1} />
          <trace name="D" from=".J1 > .pin2" to=".J2 > .pin2" routingPhaseIndex={1} />
        </>
      ) : (
        <>
          <trace name="A" from=".J1 > .pin1" to=".J2 > .pin1" />
          <trace name="C" from=".TP > .pin1" to=".J2 > .pin1" />
          <trace name="D" from=".J1 > .pin2" to=".J2 > .pin2" />
          <bus name="BUS" routingPhaseIndex={1} connections={["J1.pin1", "J1.pin2"]} />
        </>
      )}
    </board>,
  )
  await c.renderUntilSettled()
  for (const s of captured) console.log(variant, JSON.stringify(s.connections.map((x: any) => ({ n: x.name, merged: x.mergedConnectionNames, pts: x.pointsToConnect.map((p: any) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`) }))), JSON.stringify(s.buses))
}

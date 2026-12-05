import { RootCircuit } from "@tscircuit/core"
const Tht = (p: { name: string; x: number; y: number }) => (
  <chip name={p.name} pcbX={p.x} pcbY={p.y} footprint={<footprint>
    <platedhole portHints={["pin1"]} pcbX={0} pcbY={0} shape="circle" holeDiameter="1.5mm" outerDiameter="2.2mm" />
  </footprint>} />
)
const c = new RootCircuit()
c.add(
  <board width="40mm" height="30mm">
    <Tht name="A" x={-10} y={0} />
    <Tht name="B" x={10} y={0} />
    <Tht name="C" x={-10} y={8} />
    <Tht name="D" x={10} y={8} />
    <trace from=".A > .pin1" to=".B > .pin1" pcbPath={[{ x: -10, y: 0, via: false }, { x: 10, y: 0 }]} />
    <trace from=".C > .pin1" to=".D > .pin1" pcbPath={[{ x: 0, y: 8, via: true, fromLayer: "top", toLayer: "bottom" }]} />
  </board>,
)
await c.renderUntilSettled()
const cj = c.getCircuitJson() as any[]
for (const e of cj.filter((e) => e.type === "pcb_trace" || e.type === "pcb_via" || e.type.endsWith("error")))
  console.log(JSON.stringify(e).slice(0, 600))

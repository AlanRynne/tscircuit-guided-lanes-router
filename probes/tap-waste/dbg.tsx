import { taperBoard, taperBundles } from "../../examples/taper"
import { renderWithLanes } from "../../tests/fixtures/harness"
const PIN = (k: number) => (k - 8.5) * 2.54
const board = (phase: any) => {
  const b = taperBoard(phase)
  return { ...b, props: { ...b.props, children: [...[b.props.children].flat(), <chip key="x" name="X1" pcbX={-27.3} pcbY={PIN(1) + 1.27} footprint={<footprint><smtpad shape="rect" width="0.3mm" height="0.3mm" pcbX={0} pcbY={0} portHints={["pin1"]} /></footprint>} />] } }
}
const r = await renderWithLanes(board, taperBundles({ relax: false } as any))
console.log(JSON.stringify(r.report!.bundles[0]!.taper), r.errors.map((e: any) => e.message.slice(0, 200)))
console.log(JSON.stringify(r.traces.find((t: any) => t.connection_name === "source_trace_0").route.map((p: any) => [p.x, p.y])))
console.log(r.circuitJson.filter((e: any) => e.type === "pcb_smtpad").slice(-1))

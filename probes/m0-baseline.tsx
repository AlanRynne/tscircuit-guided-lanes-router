/** M0 baseline: route the fixtures' boards with tscircuit's built-in bus_lanes and measure them. */
import { RootCircuit } from "@tscircuit/core"
import { runAllRoutingChecks } from "@tscircuit/checks"
import { PadRow, laneNames, laneTraces, pairBoard } from "../examples/lib"
import { writePcbSnapshot } from "../tests/fixtures/snapshot"
import { dir, dist, polylineLength, turnDeg } from "../src/geometry"

const phase = <autoroutingphase name="lanes" phaseIndex={1} autorouter="bus-lanes" />
const bus = (n: number, extra: any = null, y1 = 0) => (
  <board width="80mm" height="40mm">
    {phase}
    <PadRow name="J1" n={n} x={-30} y={0} />
    <PadRow name="J2" n={n} x={30} y={y1} />
    {laneTraces("L", n, "J1", "J2")}
    <bus name="BUS" routingPhaseIndex={1} pcbTraceWidth="0.2mm" pcbTraceSpacing="3w" connections={laneNames("L", n)} />
    {extra}
  </board>
)
const cases: [string, any][] = [
  ["B1 straight", bus(8)],
  ["B2 offset ends", bus(8, null, 10)],
  ["B3 obstacle", bus(8, <hole diameter="2mm" pcbX={0} pcbY={0} />)],
  ["B4 pair", pairBoard({ a: { x: -20, y: 0 }, b: { x: 20, y: 0 } })(phase)],
]
for (const [name, el] of cases) {
  const c = new RootCircuit()
  c.add(el)
  await c.renderUntilSettled()
  const cj = c.getCircuitJson() as any[]
  const traces = cj.filter((e) => e.type === "pcb_trace").map((t) => t.route.filter((p: any) => p.route_type === "wire"))
  const errs = cj.filter((e) => String(e.type).endsWith("_error")).map((e) => e.message)
  const drc = await runAllRoutingChecks(cj as any)
  const id = name.split(" ")[0]
  writePcbSnapshot(cj, `snapshots/${id}.svg`, { path: `screenshots/m0/${id}.png`, width: 1200 })
  const lens = traces.map((t: any[]) => polylineLength(t))
  let worstTurn = 0
  for (const t of traces) for (let i = 1; i < t.length - 1; i++) worstTurn = Math.max(worstTurn, Math.abs(turnDeg(dir(t[i - 1], t[i]), dir(t[i], t[i + 1]))))
  // Lane spacing where lanes cross x = 0 and x = ±15.
  const spacing = [-15, 0, 15].map((x0) => {
    const ys: number[] = []
    for (const t of traces) for (let i = 0; i < t.length - 1; i++) { const a = t[i], b = t[i + 1]; if ((a.x - x0) * (b.x - x0) <= 0 && a.x !== b.x) ys.push(a.y + ((x0 - a.x) * (b.y - a.y)) / (b.x - a.x)) }
    ys.sort((p, q) => p - q)
    const g = ys.slice(1).map((y, i) => y - ys[i]!)
    return g.length ? `x=${x0}: min ${Math.min(...g).toFixed(3)} max ${Math.max(...g).toFixed(3)}` : `x=${x0}: -`
  })
  console.log(`${name}: traces ${traces.length}, errors ${errs.length}${errs.length ? " (" + errs[0].slice(0, 90) + ")" : ""}, drc ${drc.length}, skew ${lens.length ? (Math.max(...lens) - Math.min(...lens)).toFixed(3) : "-"} mm, worst turn ${worstTurn.toFixed(0)}°, spacing ${spacing.join("; ")}`)
}

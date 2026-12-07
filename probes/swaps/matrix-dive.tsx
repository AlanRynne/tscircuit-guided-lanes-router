/**
 * Lane swaps on a branched tree: a 4×4 key matrix, one branch per column running down beside its keys, all
 * four joining a trunk that runs to a 16-pin connector. Swaps happen as close to the pads as they can:
 *   - in a column, each key's stub lands straight in its final slot, diving under the column lanes already
 *     running if it has to cross them;
 *   - where a column meets the trunk, each lane turns straight into its final trunk slot, diving under the trunk
 *     lanes already running if it has to cross them.
 * No swap block ever runs in the trunk. A prototype phase (not the router) makes the copper; tscircuit's DRC checks it.
 *   bun probes/swaps/matrix.tsx
 */
import { RootCircuit } from "@tscircuit/core"
import { runAllRoutingChecks } from "@tscircuit/checks"
import { PadRow } from "../../examples/lib"
import { writePcbSnapshot } from "../../tests/fixtures/snapshot"

const W = 0.2
const VIA = { pad: 0.6, hole: 0.3 }
const P = 1.27
const CH = 0.6
const COLS = [-34, -22, -10, 2]
const ROWS = [16, 8, 0, -8]
const XB = 3 // branch's first slot, right of the keys
const YT = -15 // trunk's top slot
const XJ = 36
const N = 16
const yTrunk = (j: number) => YT - j * P

type Lane = { c: number; r: number; k: number; j: number }

function lanesFor(slotOf: (c: number, r: number) => number): Lane[] {
  const lanes: Lane[] = []
  for (let c = 0; c < 4; c++) {
    const col = [0, 1, 2, 3].map((r) => ({ r, j: slotOf(c, r) }))
    // In a column, slots left to right turn into the trunk first, so they take the lowest trunk slots.
    const byJ = [...col].sort((a, b) => b.j - a.j)
    byJ.forEach((x, k) => lanes.push({ c, r: x.r, k, j: x.j }))
  }
  return lanes
}

function phaseFor(lanes: Lane[], stats: { vias: number }) {
  return async (srj: any) => {
    const listeners: Record<string, ((e: any) => void)[]> = {}
    const route = () =>
      srj.connections.map((conn: any) => {
        const [p] = [...conn.pointsToConnect].sort((a: any, b: any) => a.x - b.x)
        const c = COLS.findIndex((x) => Math.abs(x - p.x) < 1e-6)
        const r = ROWS.findIndex((y) => Math.abs(y - p.y) < 1e-6)
        const L = lanes.find((l) => l.c === c && l.r === r)!
        const r_: any[] = []
        const wire = (x: number, y: number, layer = "top") => r_.push({ route_type: "wire", x, y, width: W, layer })
        const via = (x: number, y: number, from: string, to: string) => {
          stats.vias++
          wire(x, y, from)
          r_.push({ route_type: "via", x, y, from_layer: from, to_layer: to, via_diameter: VIA.pad, via_hole_diameter: VIA.hole })
          wire(x, y, to)
        }
        const xs = COLS[c]! + XB + L.k * P
        const y0 = ROWS[r]!
        wire(p.x, p.y)
        // Column: lanes already running here (keys above) in slots left of ours, which our stub would cross.
        const crossedB = lanes.filter((o) => o.c === c && o.r < r && o.k < L.k)
        if (crossedB.length) {
          const xd = COLS[c]! + XB + Math.min(...crossedB.map((o) => o.k)) * P - P
          via(xd, y0, "top", "bottom")
          via(xs, y0, "bottom", "top")
        } else {
          wire(xs - CH, y0)
          wire(xs, y0 - CH)
        }
        // Trunk: lanes already turned (left of us) into slots above ours, which our drop would cross.
        const xOf = (o: Lane) => COLS[o.c]! + XB + o.k * P
        const crossedT = lanes.filter((o) => xOf(o) < xs - 1e-6 && o.j < L.j)
        const ys = yTrunk(L.j)
        if (crossedT.length) {
          const yd = yTrunk(Math.min(...crossedT.map((o) => o.j))) + P
          via(xs, yd, "top", "bottom")
          via(xs, ys, "bottom", "top")
        } else {
          wire(xs, ys + CH)
          wire(xs + CH, ys)
        }
        wire(XJ - 1, ys)
        const q = conn.pointsToConnect.find((z: any) => z !== p)
        wire(q.x, q.y)
        return { type: "pcb_trace", pcb_trace_id: `${conn.name}_swap`, connection_name: conn.name, route: r_ }
      })
    const router: any = {
      input: srj, isRouting: false,
      start() { setTimeout(() => { try { (listeners.complete ?? []).forEach((cb) => cb({ type: "complete", traces: route() })) } catch (error) { (listeners.error ?? []).forEach((cb) => cb({ type: "error", error })) } }, 0) },
      stop() {}, on(ev: string, cb: any) { (listeners[ev] ??= []).push(cb) }, solveSync: () => route(),
    }
    return router
  }
}

// Trunk slot (0 = top) of key (column c, row r, row 0 at the top).
const natural = (c: number, r: number) => 15 - (c * 4 + 3 - r)
const inColumn = (c: number, r: number) => 15 - (c * 4 + r) // each column's keys in reverse
const SCRAMBLE = [9, 2, 14, 5, 0, 11, 7, 12, 3, 15, 1, 8, 13, 6, 10, 4]
const custom = (c: number, r: number) => SCRAMBLE[c * 4 + r]!

for (const [id, slotOf, title] of [
  ["MATRIX-NATURAL", natural, "Natural order (today: wire the connector the way the tree delivers)"],
  ["MATRIX-IN-COLUMN", inColumn, "Swaps inside each column only: every swap happens at a key stub"],
  ["MATRIX-CUSTOM", custom, "Any custom map: key stubs first, then each lane drops straight into its trunk slot"],
] as const) {
  const lanes = lanesFor(slotOf)
  const stats = { vias: 0 }
  const circuit = new RootCircuit()
  circuit.add(
    <board width="84mm" height="76mm">
      <autoroutingphase name="lanes" phaseIndex={1} algorithmFn={phaseFor(lanes, stats)} />
      {COLS.flatMap((x, c) => ROWS.map((y, r) => <PadRow key={`${c}-${r}`} name={`SW${c * 4 + r + 1}`} n={1} x={x} y={y} padLength={1.2} padWidth={1.2} />))}
      <PadRow name="J1" n={N} pitch={P} x={XJ} y={YT - 7.5 * P} />
      {lanes.map((l) => (
        <trace key={`${l.c}-${l.r}`} name={`K${l.c * 4 + l.r + 1}`} from={`.SW${l.c * 4 + l.r + 1} > .pin1`} to={`.J1 > .pin${N - l.j}`} routingPhaseIndex={1} />
      ))}
    </board>,
  )
  await circuit.renderUntilSettled()
  const cj = circuit.getCircuitJson() as any[]
  const drc = (await runAllRoutingChecks(cj as any)).filter((e: any) => !/not connected/.test(e.message))
  const errs = cj.filter((e) => String(e.type).endsWith("_error"))
  console.log(`${id}: vias ${stats.vias} | errors ${errs.length} ${errs.map((e) => e.message).slice(0, 2).join(" / ")} | drc ${drc.length} ${drc.map((e: any) => e.message).slice(0, 3).join(" / ")}`)
  writePcbSnapshot(cj, `/tmp/sw/${id}.svg`, { path: `/tmp/sw/${id}.png`, width: 1600 })
}

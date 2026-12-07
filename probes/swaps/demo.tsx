/**
 * Lane-swap prototype boards: a straight 8-lane bus whose far end is wired in a custom order. A prototype
 * phase (not the router) lays the lanes straight and splices in a swap block (src/swap.ts), so the result is
 * real tscircuit copper, checked by tscircuit's DRC.
 *   bun probes/swaps/demo.tsx [case]
 */
import { RootCircuit } from "@tscircuit/core"
import { runAllRoutingChecks } from "@tscircuit/checks"
import { PadRow, laneTraces, laneNames } from "../../examples/lib"
import { bypassSections, placeSwapBlock } from "../../src/swap"
import { writePcbSnapshot } from "../../tests/fixtures/snapshot"

const W = 0.2
const VIA = { pad: 0.6, hole: 0.3 }

function swapPhase(o: { x0: number; bypass?: boolean }) {
  return async (srj: any) => {
    const listeners: Record<string, ((e: any) => void)[]> = {}
    const route = () => {
      const lanes = srj.connections.map((c: any) => {
        const [p, q] = [...c.pointsToConnect].sort((a: any, b: any) => a.x - b.x)
        return { name: c.name, s: p, e: q }
      })
      lanes.sort((a: any, b: any) => a.s.y - b.s.y)
      const ends = lanes.map((l: any) => l.e.y).sort((a: number, b: number) => a - b)
      const target = lanes.map((l: any) => ends.findIndex((y: number) => Math.abs(y - l.e.y) < 1e-6))
      const slots = lanes.map((l: any) => l.s.y)
      let sections
      if (o.bypass) {
        const moved = target.map((t: number, i: number) => i).filter((i: number) => target[i] !== i)
        // The spare slot goes outside, next to the second lane (b); a is the one farther from it.
        const [a, b] = moved as [number, number]
        slots.push(slots[slots.length - 1] + (slots[1] - slots[0]))
        sections = bypassSections(target.length, a, b)
      }
      const blk = placeSwapBlock({
        sections,
        at: { x: o.x0, y: 0 }, dir: { x: 1, y: 0 }, slots, target,
        layer: "top", under: "bottom", width: W, traceGap: 0.15, via: VIA,
        clearance: { viaToVia: 0.1, holeToHole: 0.1, viaToTrace: 0.1 }, minSegment: 0.3,
      })
      const traces = lanes.map((l: any, i: number) => {
        const sl = blk.lanes[i]!
        const r: any[] = [{ route_type: "wire", x: l.s.x, y: l.s.y, width: W, layer: "top" }]
        sl.pts.forEach((p, k) => {
          const lay = k === 0 ? "top" : sl.layers[k - 1]!
          r.push({ route_type: "wire", x: p.x, y: p.y, width: W, layer: lay })
          if (sl.vias.includes(k)) {
            const next = sl.layers[k]!
            r.push({ route_type: "via", x: p.x, y: p.y, from_layer: lay, to_layer: next, via_diameter: VIA.pad, via_hole_diameter: VIA.hole })
            r.push({ route_type: "wire", x: p.x, y: p.y, width: W, layer: next })
          }
        })
        r.push({ route_type: "wire", x: l.e.x, y: l.e.y, width: W, layer: "top" })
        return { type: "pcb_trace", pcb_trace_id: `${l.name}_swap`, connection_name: l.name, route: r }
      })
      console.log(`  sections ${blk.sections.length}, vias ${blk.viaCount}, block length ${blk.length.toFixed(2)} mm`)
      return traces
    }
    const router: any = {
      input: srj, isRouting: false,
      start() { setTimeout(() => { try { (listeners.complete ?? []).forEach((cb) => cb({ type: "complete", traces: route() })) } catch (error) { (listeners.error ?? []).forEach((cb) => cb({ type: "error", error })) } }, 0) },
      stop() {}, on(ev: string, cb: any) { (listeners[ev] ??= []).push(cb) }, solveSync: () => route(),
    }
    return router
  }
}

export const cases: { id: string; title: string; map: number[]; bypass?: boolean }[] = [
  { id: "SWAP-ADJ", title: "Adjacent swap: L4 and L5 trade places (one section, 2 vias)", map: [1, 2, 3, 5, 4, 6, 7, 8] },
  { id: "SWAP-3", title: "Swap 3 apart: L2 and L5 (two sections, 4 vias; the lanes between jog one pitch)", map: [1, 5, 3, 4, 2, 6, 7, 8] },
  { id: "SWAP-FAR", title: "Swap the outermost lanes: L1 and L8 (two sections, 4 vias)", map: [8, 2, 3, 4, 5, 6, 7, 1] },
  { id: "SWAP-FAR-BYPASS", title: "Swap the outermost lanes through a spare slot: only L1 and L8 move (4 vias)", map: [8, 2, 3, 4, 5, 6, 7, 1], bypass: true },
  { id: "SWAP-PERM", title: "Any order: a custom pin map (two sections)", map: [3, 6, 1, 8, 4, 7, 2, 5] },
  { id: "SWAP-REV", title: "Worst case: the bus reversed (three sections)", map: [8, 7, 6, 5, 4, 3, 2, 1] },
]

const only = process.argv[2]
for (const c of cases) {
  if (only && c.id !== only) continue
  const n = c.map.length
  const circuit = new RootCircuit()
  const phase = <autoroutingphase name="lanes" phaseIndex={1} algorithmFn={swapPhase({ x0: -14, bypass: c.bypass })} />
  circuit.add(
    <board width="56mm" height="20mm">
      {phase}
      <PadRow name="J1" n={n} x={-24} y={0} />
      <PadRow name="J2" n={n} x={24} y={0} rotation={180} />
      {laneTraces("L", n, "J1", "J2", (k) => n + 1 - c.map[k - 1]!)}
      <bus name="BUS" routingPhaseIndex={1} pcbTraceWidth={`${W}mm`} connections={laneNames("L", n)} />
    </board>,
  )
  console.log(c.id, c.title)
  await circuit.renderUntilSettled()
  const cj = circuit.getCircuitJson() as any[]
  const drc = (await runAllRoutingChecks(cj as any)).filter((e: any) => !/not connected/.test(e.message))
  const errs = cj.filter((e) => String(e.type).endsWith("_error"))
  console.log(`  errors ${errs.length} ${errs.map((e) => e.message).slice(0, 2).join(" / ")} | drc ${drc.length} ${drc.map((e: any) => e.message).slice(0, 3).join(" / ")}`)
  writePcbSnapshot(cj, `/tmp/sw/${c.id}.svg`, { path: `/tmp/sw/${c.id}.png`, width: 1600 })
}

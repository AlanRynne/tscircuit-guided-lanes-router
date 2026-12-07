/**
 * Lane-swap prototype on a tap bundle: six pads below a trunk tap into it one by one, and a connector at the
 * far end is wired in a custom order. Three ways to reach that order:
 *   TAP-NATURAL  the connector wired the way the taps deliver the lanes (what suggestPinOrder gives today)
 *   TAP-TRUNK    custom wiring, fixed by one swap block in the full trunk just before the connector
 *   TAP-DIVE     custom wiring, fixed at the leaves: each tap lands straight in its final slot, and a stub that
 *                has to pass lanes already running dives under them (one via pair, however many it passes)
 *   bun probes/swaps/taps.tsx
 */
import { RootCircuit } from "@tscircuit/core"
import { runAllRoutingChecks } from "@tscircuit/checks"
import { PadRow } from "../../examples/lib"
import { placeSwapBlock } from "../../src/swap"
import { writePcbSnapshot } from "../../tests/fixtures/snapshot"

const W = 0.2
const VIA = { pad: 0.6, hole: 0.3 }
const P = 1.27
const TAPS = [-22, -16, -10, -4, 2, 8]

type Mode = "natural" | "trunk" | "dive"

function phaseFor(mode: Mode) {
  return async (srj: any) => {
    const listeners: Record<string, ((e: any) => void)[]> = {}
    const route = () => {
      const lanes = srj.connections.map((c: any) => {
        const [p, q] = [...c.pointsToConnect].sort((a: any, b: any) => a.x - b.x)
        return { name: c.name, tap: p, end: q }
      })
      // Slots, bottom (outermost, nearest the pads) first: the connector pins' y.
      const slots = lanes.map((l: any) => l.end.y).sort((a: number, b: number) => a - b)
      const slotOf = (y: number) => slots.findIndex((s: number) => Math.abs(s - y) < 1e-6)
      // Natural slot: last to join is outermost (lowest).
      const byJoin = [...lanes].sort((a: any, b: any) => b.tap.x - a.tap.x)
      const natural = new Map(byJoin.map((l: any, k: number) => [l.name, k]))
      const xBlock = 13
      let block: ReturnType<typeof placeSwapBlock> | undefined
      if (mode === "trunk") {
        // Lane ids = natural slots.
        const target = byJoin.map((l: any) => slotOf(l.end.y))
        block = placeSwapBlock({ at: { x: xBlock, y: 0 }, dir: { x: 1, y: 0 }, slots, target, layer: "top", under: "bottom", width: W, traceGap: 0.15, via: VIA, clearance: { viaToVia: 0.1, holeToHole: 0.1, viaToTrace: 0.1 }, minSegment: 0.3 })
        console.log(`  trunk block: ${block.sections.length} sections, ${block.viaCount} vias, ${block.length.toFixed(2)} mm`)
      }
      let vias = 0
      const traces = lanes.map((l: any) => {
        const r: any[] = []
        const wire = (x: number, y: number, layer = "top") => r.push({ route_type: "wire", x, y, width: W, layer })
        const via = (x: number, y: number, from: string, to: string) => {
          vias++
          r.push({ route_type: "via", x, y, from_layer: from, to_layer: to, via_diameter: VIA.pad, via_hole_diameter: VIA.hole })
        }
        const ks = mode === "dive" ? slotOf(l.end.y) : natural.get(l.name)!
        const ys = slots[ks]!
        const x = l.tap.x
        const c = 0.6
        wire(x, l.tap.y)
        // Lanes already running here, below this lane's slot: a stub would cross them.
        const below = lanes.filter((o: any) => o.tap.x < x - 1e-6 && (mode === "dive" ? slotOf(o.end.y) : natural.get(o.name)!) < ks)
        if (below.length) {
          const yLow = Math.min(...below.map((o: any) => slots[mode === "dive" ? slotOf(o.end.y) : natural.get(o.name)!]!)) - P
          wire(x, yLow)
          via(x, yLow, "top", "bottom")
          wire(x, yLow, "bottom")
          wire(x, ys, "bottom")
          via(x, ys, "bottom", "top")
          wire(x, ys)
        } else {
          wire(x, ys - c)
          wire(x + c, ys)
        }
        if (block) {
          const sl = block.lanes[ks]!
          sl.pts.forEach((p, k) => {
            const lay = k === 0 ? "top" : sl.layers[k - 1]!
            wire(p.x, p.y, lay)
            if (sl.vias.includes(k)) {
              via(p.x, p.y, lay, sl.layers[k]!)
              wire(p.x, p.y, sl.layers[k]!)
            }
          })
        }
        wire(l.end.x, l.end.y)
        return { type: "pcb_trace", pcb_trace_id: `${l.name}_swap`, connection_name: l.name, route: r }
      })
      console.log(`  vias ${vias}`)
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

// Custom wiring: connector pin (1 = bottom) for SW1..SW6 (SW1 leftmost). Natural is SW6→1, SW5→2, ... SW1→6.
const CUSTOM = [1, 4, 2, 6, 3, 5]
const NATURAL = [6, 5, 4, 3, 2, 1]
for (const [id, mode, map] of [["TAP-NATURAL", "natural", NATURAL], ["TAP-TRUNK", "trunk", CUSTOM], ["TAP-DIVE", "dive", CUSTOM]] as const) {
  const circuit = new RootCircuit()
  circuit.add(
    <board width="60mm" height="22mm">
      <autoroutingphase name="lanes" phaseIndex={1} algorithmFn={phaseFor(mode)} />
      {TAPS.map((x, i) => (
        <PadRow key={i} name={`SW${i + 1}`} n={1} x={x} y={-8} padLength={0.8} padWidth={1.2} />
      ))}
      <PadRow name="J1" n={6} pitch={P} x={26} y={2.5} rotation={180} />
      {TAPS.map((_, i) => (
        <trace key={i} name={`K${i + 1}`} from={`.SW${i + 1} > .pin1`} to={`.J1 > .pin${7 - map[i]!}`} routingPhaseIndex={1} />
      ))}
    </board>,
  )
  console.log(id)
  await circuit.renderUntilSettled()
  const cj = circuit.getCircuitJson() as any[]
  const drc = (await runAllRoutingChecks(cj as any)).filter((e: any) => !/not connected/.test(e.message))
  const errs = cj.filter((e) => String(e.type).endsWith("_error"))
  console.log(`  errors ${errs.length} ${errs.map((e) => e.message).slice(0, 2).join(" / ")} | drc ${drc.length} ${drc.map((e: any) => e.message).slice(0, 3).join(" / ")}`)
  writePcbSnapshot(cj, `/tmp/sw/${id}.svg`, { path: `/tmp/sw/${id}.png`, width: 1600 })
}

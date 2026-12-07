/**
 * Lane swaps on a branched tree, sorted after joining: a 4×4 key matrix, one branch per column running down
 * beside its keys, all four joining a trunk to a 16-pin connector.
 *   - Every key taps into its column the usual way (no vias at the taps).
 *   - Below its last key, each column sorts its 4 lanes with a small swap block (src/swap.ts), where the
 *     bundle is narrowest. Sorted means the column's lanes are in the order the connector wants them.
 *   - Each column then joins the trunk as a block. The trunk lanes so far are already sorted and so is the
 *     new block, so one merge section after each join puts them all in order: two sorted runs always merge in
 *     one section. The trunk never carries an unsorted bundle.
 * A prototype phase (not the router) makes the copper; tscircuit's DRC checks it.
 *   bun probes/swaps/matrix.tsx
 */
import { RootCircuit } from "@tscircuit/core"
import { runAllRoutingChecks } from "@tscircuit/checks"
import { PadRow } from "../../examples/lib"
import { placeSwapBlock, type SwapBlock } from "../../src/swap"
import { writePcbSnapshot } from "../../tests/fixtures/snapshot"

const W = 0.2
const VIA = { pad: 0.6, hole: 0.3 }
const P = 1.27
const CH = 0.6
const COLS = [-52, -34, -16, 4]
const ROWS = [20, 12, 4, -4]
const XB = 3 // the column's first slot, right of its keys
const YB = -7 // where a column's swap block starts
const YT = -20 // the trunk's top slot
const XJ = 44
const N = 16
const yTrunk = (j: number) => YT - j * P
const BLOCK = { layer: "top", under: "bottom", width: W, traceGap: 0.15, via: VIA, clearance: { viaToVia: 0.1, holeToHole: 0.1, viaToTrace: 0.1 }, minSegment: 0.3 }

type Pt = { x: number; y: number }
/** Each lane's copper, as points with a layer per segment and the via points. */
type Path = { pts: Pt[]; layers: string[]; vias: Set<Pt> }

/** Route every key: `slotOf(c, r)` is its connector slot (0 = top). */
function build(slotOf: (c: number, r: number) => number, stats: { vias: number; blocks: string[] }) {
  const paths = new Map<string, Path>()
  const key = (c: number, r: number) => `${c}-${r}`
  const slotId = (id: string) => slotOf(+id.split("-")[0]!, +id.split("-")[1]!)
  const add = (id: string, q: Pt, layer = "top") => {
    const p = paths.get(id)!
    p.pts.push(q)
    p.layers.push(layer)
  }
  const addBlock = (ids: string[], blk: SwapBlock) => {
    blk.lanes.forEach((l, i) => {
      const p = paths.get(ids[i]!)!
      l.pts.forEach((q, k) => {
        if (k > 0) {
          p.pts.push(q)
          p.layers.push(l.layers[k - 1]!)
        }
        if (l.vias.includes(k)) p.vias.add(q)
      })
    })
    stats.vias += blk.viaCount
  }
  // Trunk lanes so far, bottom slot first: ids, in the trunk's current order.
  let trunk: string[] = []
  for (let c = 0; c < 4; c++) {
    const xb = COLS[c]! + XB
    // Taps: the first key to join (top) runs farthest out (right), so no stub crosses a running lane.
    const natural = [3, 2, 1, 0] // column slot (0 = left) -> row
    for (let k = 0; k < 4; k++) {
      const r = natural[k]!
      const id = key(c, r)
      paths.set(id, { pts: [{ x: COLS[c]!, y: ROWS[r]! }], layers: [], vias: new Set() })
      add(id, { x: xb + k * P - CH, y: ROWS[r]! })
      add(id, { x: xb + k * P, y: ROWS[r]! - CH })
      add(id, { x: xb + k * P, y: YB })
    }
    // Sort the column: left to right turns into the trunk first, so it must want the lowest trunk slots.
    const ids = natural.map((r) => key(c, r))
    const want = [...ids].sort((a, b) => slotId(b) - slotId(a))
    const target = ids.map((id) => want.indexOf(id))
    if (target.some((t, i) => t !== i)) {
      const blk = placeSwapBlock({ ...BLOCK, at: { x: xb, y: YB }, dir: { x: 0, y: -1 }, slots: [0, 1, 2, 3].map((k) => k * P), target })
      // dir (0,-1): left of it is +x, so slot k sits at x = xb + k·P.
      addBlock(ids, blk)
      stats.blocks.push(`column ${c + 1}: ${blk.sections.length} section(s), ${blk.viaCount} vias`)
    }
    // Join the trunk on top of the lanes already there (outermost), left lane lowest.
    const base = trunk.length
    want.forEach((id, k) => {
      const x = xb + k * P
      const y = yTrunk(N - 1 - (base + k))
      const p = paths.get(id)!
      const last = p.pts[p.pts.length - 1]!
      if (Math.abs(last.x - x) > 1e-6) throw new Error("column block ended off its slot")
      add(id, { x, y: y + CH })
      add(id, { x: x + CH, y })
    })
    trunk = [...trunk, ...want]
    // Merge: the trunk's lanes and the new block are each sorted; one section puts them in connector order.
    const x0 = xb + 3 * P + 2
    const ys = trunk.map((_, i) => yTrunk(N - 1 - i))
    trunk.forEach((id, i) => add(id, { x: x0, y: ys[i]! }))
    const order = [...trunk].sort((a, b) => slotId(b) - slotId(a))
    const tgt = trunk.map((id) => order.indexOf(id))
    if (tgt.some((t, i) => t !== i)) {
      // dir (1,0): left of it is +y, so slot offsets are y - 0.
      if (process.env.DBG) console.log("trunk target", JSON.stringify(tgt))
      const blk = placeSwapBlock({ ...BLOCK, at: { x: x0, y: 0 }, dir: { x: 1, y: 0 }, slots: ys, target: tgt })
      addBlock(trunk, blk)
      stats.blocks.push(`trunk after column ${c + 1}: ${blk.sections.length} section(s), ${blk.viaCount} vias, ${blk.length.toFixed(1)} mm`)
      const next = c < 3 ? COLS[c + 1]! + XB : XJ - 2
      if (x0 + blk.length > next - 1) stats.blocks.push(`  ! runs into the next column (ends at ${(x0 + blk.length).toFixed(1)}, next at ${next})`)
    }
    trunk = order
  }
  return paths
}

function phaseFor(slotOf: (c: number, r: number) => number, stats: { vias: number; blocks: string[] }) {
  return async (srj: any) => {
    const listeners: Record<string, ((e: any) => void)[]> = {}
    const route = () => {
      const paths = build(slotOf, stats)
      return srj.connections.map((conn: any) => {
        const [p, q] = [...conn.pointsToConnect].sort((a: any, b: any) => a.x - b.x)
        const c = COLS.findIndex((x) => Math.abs(x - p.x) < 1e-6)
        const r = ROWS.findIndex((y) => Math.abs(y - p.y) < 1e-6)
        const path = paths.get(`${c}-${r}`)!
        const route: any[] = []
        path.pts.forEach((pt, k) => {
          const lay = k === 0 ? "top" : path.layers[k - 1]!
          route.push({ route_type: "wire", x: pt.x, y: pt.y, width: W, layer: lay })
          if (path.vias.has(pt)) {
            const next = path.layers[k]!
            route.push({ route_type: "via", x: pt.x, y: pt.y, from_layer: lay, to_layer: next, via_diameter: VIA.pad, via_hole_diameter: VIA.hole })
            route.push({ route_type: "wire", x: pt.x, y: pt.y, width: W, layer: next })
          }
        })
        route.push({ route_type: "wire", x: q.x, y: q.y, width: W, layer: "top" })
        return { type: "pcb_trace", pcb_trace_id: `${conn.name}_swap`, connection_name: conn.name, route }
      })
    }
    const router: any = {
      input: srj, isRouting: false,
      start() { setTimeout(() => { try { (listeners.complete ?? []).forEach((cb) => cb({ type: "complete", traces: route() })) } catch (error) { (listeners.error ?? []).forEach((cb) => cb({ type: "error", error })) } }, 0) },
      stop() {}, on(ev: string, cb: any) { (listeners[ev] ??= []).push(cb) }, solveSync: () => route(),
    }
    return router
  }
}

// Connector slot (0 = top) of key (column c, row r, row 0 at the top).
const natural = (c: number, r: number) => 15 - (c * 4 + 3 - r)
const inColumn = (c: number, r: number) => 15 - (c * 4 + r) // each column's keys in reverse
const SCRAMBLE = [9, 2, 14, 5, 0, 11, 7, 12, 3, 15, 1, 8, 13, 6, 10, 4]
const custom = (c: number, r: number) => SCRAMBLE[c * 4 + r]!

for (const [id, slotOf] of [
  ["MATRIX-NATURAL", natural],
  ["MATRIX-IN-COLUMN", inColumn],
  ["MATRIX-CUSTOM", custom],
] as const) {
  const stats = { vias: 0, blocks: [] as string[] }
  const circuit = new RootCircuit()
  circuit.add(
    <board width="112mm" height="88mm">
      <autoroutingphase name="lanes" phaseIndex={1} algorithmFn={phaseFor(slotOf, stats)} />
      {COLS.flatMap((x, c) => ROWS.map((y, r) => <PadRow key={`${c}-${r}`} name={`SW${c * 4 + r + 1}`} n={1} x={x} y={y} padLength={1.2} padWidth={1.2} />))}
      <PadRow name="J1" n={N} pitch={P} x={XJ} y={YT - 7.5 * P} />
      {COLS.flatMap((_, c) => ROWS.map((__, r) => (
        <trace key={`${c}-${r}`} name={`K${c * 4 + r + 1}`} from={`.SW${c * 4 + r + 1} > .pin1`} to={`.J1 > .pin${N - slotOf(c, r)}`} routingPhaseIndex={1} />
      )))}
    </board>,
  )
  await circuit.renderUntilSettled()
  const cj = circuit.getCircuitJson() as any[]
  const drc = (await runAllRoutingChecks(cj as any)).filter((e: any) => !/not connected/.test(e.message))
  const errs = cj.filter((e) => String(e.type).endsWith("_error"))
  console.log(`${id}: vias ${stats.vias} | errors ${errs.length} ${errs.map((e) => e.message).slice(0, 2).join(" / ")} | drc ${drc.length} ${drc.map((e: any) => e.message).slice(0, 3).join(" / ")}`)
  for (const b of stats.blocks) console.log("   ", b)
  writePcbSnapshot(cj, `/tmp/sw/${id}.svg`, { path: `/tmp/sw/${id}.png`, width: 1600 })
}

/**
 * Prototypes for "complete lane swap support": swaps on a diff pair (P/N polarity), on a guarded bus and on a
 * split bus, plus GND stitching vias beside swap vias. NOT the router: each board is routed twice.
 *   A: the board wired in the natural order, routed by guided-lanes as it is today.
 *   B: the board wired in the custom order. A prototype phase takes A's copper, cuts every lane at x0 and
 *      splices in a swap block (src/swap.ts), so each lane ends up on its real pad. The result is real tscircuit
 *      copper, checked by tscircuit's DRC.
 * "before" is the B board routed by guided-lanes today (it refuses), "after" is the prototype.
 *   bun probes/swaps/complete.tsx [case]
 */
import type { ReactElement } from "react"
import { RootCircuit } from "@tscircuit/core"
import { runAllRoutingChecks } from "@tscircuit/checks"
import { PadRow, laneNames, noRouting } from "../../examples/lib"
import { guidedLanes, GuidedBus, type BundleConfig } from "../../src"
import { placeSwapBlock } from "../../src/swap"
import { writePcbSnapshot } from "../../tests/fixtures/snapshot"

const OUT = process.env.OUT ?? "/tmp/complete"
const VIA = { pad: 0.6, hole: 0.3 }
const STITCH = { pad: 0.5, hole: 0.25 }

type Board = (phase: ReactElement, map: number[]) => ReactElement
interface Case {
  id: string
  title: string
  board: Board
  bundles: BundleConfig[]
  /** Custom wiring: far pin (1-based) for each near pin, in the B board. */
  map: number[]
  /** Where the block starts (x, on a straight where every lane runs on `layer`). */
  x0: number
  layer?: string
  under?: string
  /** Lane width and gap for the block (the bundle's). */
  width: number
  gap: number
  /** Add GND stitching vias beside the block: "pair" puts one each side of the crossing, "bus" at the block's ends. */
  stitch?: "pair" | "bus" | "guard"
  /** A pair crossover: both traces spread to ±H, cross in an X (one under), and close again. */
  riffle?: { xa: number; xb: number; mid: number; w: number }
  pairCross?: { H: number; viaLength: number; bumps?: number }
}

/** P/N crossover for a pair: a symmetric diamond, so both traces stay the same length. Lane 1 crosses under. */
function pairCross(c: Case, cy: number, slots: number[]) {
  const h = (slots[1]! - slots[0]!) / 2
  const H = c.pairCross!.H
  const d = H - h
  const layer = c.layer ?? "top"
  const under = c.under ?? "bottom"
  const P = (t: number, y: number) => ({ x: c.x0 + t, y: cy + y })
  const X = d + 2 * H + d
  // tscircuit counts a via as the board's thickness (1.6 mm), so the line that crosses under is 2 vias longer:
  // the other line takes it back in bumps right after the crossing, away from its partner.
  const extra = c.pairCross!.viaLength * 2
  const bumps = c.pairCross!.bumps ?? 2
  const a = extra / bumps / 2
  const bw = 0.4
  const pitch = 2 * bw
  const L = X + 0.3 + bumps * pitch + 0.1
  const lane0 = [P(0, -h), P(d, -H), P(d + 2 * H, H), P(X, h)]
  for (let k = 0; k < bumps; k++) {
    const t = X + 0.3 + k * pitch
    lane0.push(P(t, h), P(t, h + a), P(t + bw, h + a), P(t + bw, h))
  }
  lane0.push(P(L, h))
  const lanes = [
    { pts: lane0, layers: lane0.slice(1).map(() => layer), vias: [] as number[] },
    { pts: [P(0, h), P(d, H), P(d + 2 * H, -H), P(X, -h), P(L, -h)], layers: [layer, under, layer, layer], vias: [1, 2] },
  ]
  return { sections: [], lanes, length: L, viaCount: 2 }
}

const lanePhase = (fn: any) => <autoroutingphase name="lanes" phaseIndex={1} algorithmFn={fn} />

function capture(inner: any, sink: { srj?: any; traces?: any[] }) {
  return async (srj: any) => {
    const r = await inner(srj)
    sink.srj = srj
    try {
      sink.traces = r.solveSync()
    } catch (e) {
      sink.traces = undefined
    }
    return r
  }
}

const ends = (c: any) => {
  const ps = [...c.pointsToConnect].sort((a: any, b: any) => a.x - b.x)
  return { s: ps[0], e: ps[ps.length - 1] }
}

function oriented(route: any[]) {
  const first = route[0]
  const last = route[route.length - 1]
  if (first.x <= last.x) return route
  return [...route].reverse().map((p) => (p.route_type === "via" ? { ...p, from_layer: p.to_layer, to_layer: p.from_layer } : p))
}

/** Index of the wire point that starts the straight crossing x on `layer`, and that straight's y. */
function cutAt(route: any[], x: number, layer: string) {
  for (let k = 0; k + 1 < route.length; k++) {
    const a = route[k]
    const b = route[k + 1]
    if (a.route_type !== "wire" || b.route_type !== "wire" || a.layer !== layer || b.layer !== layer) continue
    if (a.x <= x + 1e-9 && b.x >= x - 1e-9 && Math.abs(a.y - b.y) < 1e-6) return { k, y: a.y }
  }
  throw new Error(`no straight on ${layer} crossing x=${x}`)
}

function splicePhase(c: Case, A: { srj: any; traces: any[] }, extraVias: any[]) {
  return async (srj: any) => {
    const listeners: Record<string, ((e: any) => void)[]> = {}
    const route = () => {
      const layer = c.layer ?? "top"
      const under = c.under ?? "bottom"
      const sigA = new Set(A.srj.connections.map((x: any) => x.name))
      const aLanes = A.traces
        .filter((t) => sigA.has(t.connection_name))
        .map((t) => {
          const conn = A.srj.connections.find((x: any) => x.name === t.connection_name)
          const r = oriented(t.route)
          return { t, r, ...ends(conn), cut: cutAt(r, c.x0, layer) }
        })
      // Slots at x0, bottom to top.
      aLanes.sort((p, q) => p.cut.y - q.cut.y)
      const cy = (aLanes[0]!.cut.y + aLanes[aLanes.length - 1]!.cut.y) / 2
      const slots = aLanes.map((l) => l.cut.y - cy)
      // B: lane i (A lane i's start pad) must end on its real far pad; which A lane's tail goes there?
      const bConns = srj.connections.map((x: any) => ({ name: x.name, ...ends(x) }))
      const target = aLanes.map((l) => {
        const b = bConns.find((q: any) => Math.abs(q.s.x - l.s.x) < 1e-6 && Math.abs(q.s.y - l.s.y) < 1e-6)!
        return aLanes.findIndex((o) => Math.abs(o.e.x - b.e.x) < 1e-6 && Math.abs(o.e.y - b.e.y) < 1e-6)
      })
      const blk = c.pairCross ? pairCross(c, cy, slots) : placeSwapBlock({
        at: { x: c.x0, y: cy }, dir: { x: 1, y: 0 }, slots, target, layer, under,
        width: c.width, traceGap: c.gap, via: VIA, clearance: { viaToVia: 0.1, holeToHole: 0.1, viaToTrace: 0.1 }, minSegment: 0.2,
      })
      const x1 = c.x0 + blk.length
      console.log(`  target ${JSON.stringify(target)} sections ${blk.sections.length}, vias ${blk.viaCount}, block ${blk.length.toFixed(2)} mm`)
      const out = aLanes.map((l, i) => {
        const b = bConns.find((q: any) => Math.abs(q.s.x - l.s.x) < 1e-6 && Math.abs(q.s.y - l.s.y) < 1e-6)!
        const w = l.r[0].width ?? c.width
        const r: any[] = l.r.slice(0, l.cut.k + 1).map((p: any) => ({ ...p }))
        const sl = blk.lanes[i]!
        sl.pts.forEach((p, k) => {
          const lay = k === 0 ? layer : sl.layers[k - 1]!
          r.push({ route_type: "wire", x: p.x, y: p.y, width: w, layer: lay })
          if (sl.vias.includes(k)) {
            r.push({ route_type: "via", x: p.x, y: p.y, from_layer: lay, to_layer: sl.layers[k]!, via_diameter: VIA.pad, via_hole_diameter: VIA.hole })
            r.push({ route_type: "wire", x: p.x, y: p.y, width: w, layer: sl.layers[k]! })
          }
        })
        const tail = aLanes[target[i]!]!
        const tc = cutAt(tail.r, x1, layer)
        r.push(...tail.r.slice(tc.k + 1).map((p: any) => ({ ...p })))
        let len = 0
        for (let k = 1; k < r.length; k++) len += Math.hypot(r[k].x - r[k - 1].x, r[k].y - r[k - 1].y)
        console.log(`    ${b.name} length ${len.toFixed(3)}`)
        return { type: "pcb_trace", pcb_trace_id: `${b.name}_proto`, connection_name: b.name, route: r }
      })
      // Stitching vias: where the block's vias are, GND vias just outside the bundle.
      const allVias = blk.lanes.flatMap((l) => l.vias.map((k) => l.pts[k]!))
      if (c.stitch && allVias.length) {
        const ys = blk.lanes.flatMap((l) => l.pts.map((q) => q.y))
        const edge = c.width / 2 + 0.15 + STITCH.pad / 2 + 0.05
        const yLo = Math.min(...ys) - edge
        const yHi = Math.max(...ys) + edge
        if (c.stitch === "guard") {
          const xsG = [Math.min(...allVias.map((v) => v.x)) - 0.6, Math.max(...allVias.map((v) => v.x)) + 0.6]
          for (const t of A.traces.filter((t) => !sigA.has(t.connection_name) && t.route.length > 2)) {
            let y: number
            try { y = cutAt(oriented(t.route), c.x0, layer).y } catch { continue }
            for (const x of xsG) extraVias.push({ type: "pcb_via", pcb_via_id: `stitch_${extraVias.length}`, x, y, outer_diameter: STITCH.pad, hole_diameter: STITCH.hole, layers: ["top", "bottom"], from_layer: "top", to_layer: "bottom" })
          }
        } else {
        const xs = c.stitch === "pair" ? [...new Set(allVias.map((v) => +v.x.toFixed(3)))] : [Math.min(...allVias.map((v) => v.x)), Math.max(...allVias.map((v) => v.x))]
        for (const x of xs) for (const y of [yLo, yHi]) extraVias.push({ type: "pcb_via", pcb_via_id: `stitch_${extraVias.length}`, x, y, outer_diameter: STITCH.pad, hole_diameter: STITCH.hole, layers: ["top", "bottom"], from_layer: "top", to_layer: "bottom" })
        }
      }
      const others = A.traces.filter((t) => !sigA.has(t.connection_name))
      return [...out, ...others]
    }
    return {
      input: srj, isRouting: false,
      start() { setTimeout(() => { try { (listeners.complete ?? []).forEach((cb) => cb({ type: "complete", traces: route() })) } catch (error) { console.error(error); (listeners.error ?? []).forEach((cb) => cb({ type: "error", error })) } }, 0) },
      stop() {}, on(ev: string, cb: any) { (listeners[ev] ??= []).push(cb) }, solveSync: () => route(),
    }
  }
}

/**
 * Split bus with swaps for free: the lanes that drop to the second layer are chosen so that each layer's lanes
 * keep their order at BOTH ends (two rising chains of the pin map, split as evenly as possible). Each layer then
 * compacts its lanes into the guide and fans them back out to their far pads: no extra vias beyond the split's.
 */
function riffleSplitPhase(o: { xa: number; xb: number; mid: number; w: number }) {
  return async (srj: any) => {
    const listeners: Record<string, ((e: any) => void)[]> = {}
    const route = () => {
      const lanes = srj.connections.map((c: any) => ({ name: c.name, ...ends(c) })).sort((a: any, b: any) => a.s.y - b.s.y)
      const n = lanes.length
      const farYs = [...lanes.map((l: any) => l.e.y)].sort((a, b) => a - b)
      const v = lanes.map((l: any) => farYs.findIndex((y: number) => Math.abs(y - l.e.y) < 1e-6))
      // Balanced split into two rising chains: brute force over subsets (n <= 20).
      let best: number | undefined
      for (let m = 0; m < 1 << n; m++) {
        const ok = (inS: boolean) => {
          let last = -1
          for (let i = 0; i < n; i++) if (!!(m & (1 << i)) === inS) { if (v[i] < last) return false; last = v[i] }
          return true
        }
        const sz = popcount(m)
        if (!ok(true) || !ok(false)) continue
        if (best === undefined || Math.abs(2 * sz - n) < Math.abs(2 * popcount(best) - n)) best = m
      }
      if (best === undefined) throw new Error("pin map has more than two rising chains: needs a swap block")
      const down = lanes.map((_: any, i: number) => !!(best! & (1 << i)))
      console.log(`  bottom-layer lanes: ${lanes.filter((_: any, i: number) => down[i]).map((l: any) => l.name.replace("source_trace_", "D")).join(" ")}`)
      const slotY = (k: number, m: number) => (k - (m - 1) / 2) * o.mid
      const out: any[] = []
      for (const layerDown of [false, true]) {
        const set = lanes.map((l: any, i: number) => ({ l, i })).filter((x: any) => down[x.i] === layerDown)
        const m = set.length
        set.forEach(({ l }: any, k: number) => {
          const lay = layerDown ? "bottom" : "top"
          const ym = slotY(k, m)
          const r: any[] = []
          const wire = (x: number, y: number, layer: string) => r.push({ route_type: "wire", x, y, width: o.w, layer })
          const via = (x: number, y: number, from: string, to: string) => r.push({ route_type: "via", x, y, from_layer: from, to_layer: to, via_diameter: 0.3, via_hole_diameter: 0.15 })
          wire(l.s.x, l.s.y, "top")
          wire(o.xa, l.s.y, "top")
          if (layerDown) { via(o.xa, l.s.y, "top", "bottom") ; wire(o.xa, l.s.y, "bottom") }
          wire(o.xa + 0.6, l.s.y, lay)
          wire(o.xa + 0.6 + Math.abs(ym - l.s.y), ym, lay)
          wire(o.xb - 0.6 - Math.abs(ym - l.e.y), ym, lay)
          wire(o.xb - 0.6, l.e.y, lay)
          wire(o.xb, l.e.y, lay)
          if (layerDown) { via(o.xb, l.e.y, "bottom", "top"); wire(o.xb, l.e.y, "top") }
          wire(l.e.x, l.e.y, "top")
          out.push({ type: "pcb_trace", pcb_trace_id: `${l.name}_riffle`, connection_name: l.name, route: r })
        })
      }
      return out
    }
    return {
      input: srj, isRouting: false,
      start() { setTimeout(() => { try { (listeners.complete ?? []).forEach((cb) => cb({ type: "complete", traces: route() })) } catch (error) { console.error(error); (listeners.error ?? []).forEach((cb) => cb({ type: "error", error })) } }, 0) },
      stop() {}, on(ev: string, cb: any) { (listeners[ev] ??= []).push(cb) }, solveSync: () => route(),
    }
  }
}
const popcount = (m: number) => { let c = 0; while (m) { c += m & 1; m >>>= 1 } return c }

async function render(el: ReactElement) {
  const circuit = new RootCircuit()
  circuit.add(el)
  await circuit.renderUntilSettled()
  return circuit.getCircuitJson() as any[]
}

async function report(cj: any[], label: string) {
  const drc = (await runAllRoutingChecks(cj as any)).filter((e: any) => !/not connected/.test(e.message))
  const errs = cj.filter((e) => String(e.type).endsWith("_error"))
  console.log(`  ${label}: errors ${errs.length} ${errs.map((e) => e.message).slice(0, 1).join(" / ").slice(0, 300)} | drc ${drc.length} ${drc.map((e: any) => e.message).slice(0, 3).join(" / ")}`)
}

// ---------- boards ----------

/** USB 2.0: connector D+/D- in one order, the MCU's pins in the other (the Kinetis K20 case). */
const pairCaseBoard: Board = (phase, map) => (
  <board width="16mm" height="5mm">
    {phase}
    <PadRow name="J1" n={2} pitch={0.65} padLength={1.2} padWidth={0.35} x={-6.5} y={0} />
    <PadRow name="U1" n={2} pitch={0.65} padLength={1.2} padWidth={0.35} x={6.5} y={0} rotation={180} />
    <trace name="DP" from=".J1 > .pin1" to={`.U1 > .pin${map[0] === 1 ? 2 : 1}`} routingPhaseIndex={1} />
    <trace name="DM" from=".J1 > .pin2" to={`.U1 > .pin${map[1] === 2 ? 1 : 2}`} routingPhaseIndex={1} />
    <differentialpair name="USB" positiveConnection="DP" negativeConnection="DM" pcbTraceGap="0.15mm" maxLengthSkew="0.635mm" maxUncoupledLength="4mm" />
  </board>
)

/** Guarded bus, G S S S S G S S S S G: two groups of 4 signals between GND guards (like two byte lanes). */
const GUARD_PINS = 11
const GND = [1, 6, 11]
const guardCaseBoard: Board = (phase, map) => {
  const sig = Array.from({ length: GUARD_PINS }, (_, i) => i + 1).filter((k) => !GND.includes(k))
  const names = laneNames("D", sig.length)
  return (
    <board width="70mm" height="22mm">
      {phase}
      <autoroutingphase name="ground" phaseIndex={2} algorithmFn={noRouting} />
      <PadRow name="J1" n={GUARD_PINS} x={-28} y={0} />
      <PadRow name="J2" n={GUARD_PINS} x={28} y={0} rotation={180} />
      {sig.map((k, i) => (
        <trace key={k} name={names[i]} from={`.J1 > .pin${k}`} to={`.J2 > .pin${GUARD_PINS + 1 - sig[map[i]! - 1]!}`} routingPhaseIndex={1} />
      ))}
      <net name="GND" routingPhaseIndex={2} />
      {GND.flatMap((k) => [
        <trace key={`g1-${k}`} from={`.J1 > .pin${k}`} to="net.GND" routingPhaseIndex={2} />,
        <trace key={`g2-${k}`} from={`.J2 > .pin${k}`} to="net.GND" routingPhaseIndex={2} />,
      ])}
      <copperpour layer="bottom" connectsTo="net.GND" unbroken />
      <GuidedBus phase={guidedLanes({ bundles: [] })} name="DATA" routingPhaseIndex={1} pcbTraceWidth="0.2mm" pcbTraceSpacing="1.07mm" connections={names} />
    </board>
  )
}

/** Split bus: 16 lanes, 0.8 mm-pitch connectors, two layers through the middle (SPLIT1 without the holes). */
const SPLIT_N = 16
const splitCaseBoard: Board = (phase, map) => (
  <board width="90mm" height="24mm">
    {phase}
    <PadRow name="J1" n={SPLIT_N} pitch={0.8} padLength={1.2} padWidth={0.4} x={-36} y={0} />
    <PadRow name="J2" n={SPLIT_N} pitch={0.8} padLength={1.2} padWidth={0.4} x={36} y={0} />
    {Array.from({ length: SPLIT_N }, (_, i) => (
      <trace key={i} name={`D${i + 1}`} from={`.J1 > .pin${i + 1}`} to={`.J2 > .pin${map[i]}`} routingPhaseIndex={1} />
    ))}
    <bus name="DATA" routingPhaseIndex={1} pcbTraceWidth="0.15mm" connections={laneNames("D", SPLIT_N)} />
  </board>
)

const id = (n: number) => Array.from({ length: n }, (_, i) => i + 1)

const cases: Case[] = [
  {
    id: "PAIR-POLARITY",
    title: "USB D+/D- reversed at the MCU: the pair crosses over once, near the MCU, with GND stitching vias",
    board: pairCaseBoard,
    bundles: [{ pair: 0, path: [{ x: -5, y: 0 }, { x: 5, y: 0 }] }],
    map: [2, 1],
    x0: 0,
    width: 0.2,
    gap: 0.15,
    stitch: "pair",
    pairCross: { H: 0.45, viaLength: Number(process.env.VIALEN ?? 1.6) },
  },
  {
    id: "GUARD-SWAP",
    title: "Guarded bus: bits reordered inside each guarded group; the guards stay put on top",
    board: guardCaseBoard,
    bundles: [{ bus: "DATA", path: [{ x: -25, y: 0 }, { x: 25, y: 0 }], guardLanes: { net: "GND", every: 4, stitch: "5mm" }, maxUncoupled: "8mm" }],
    // signals 1-4 and 5-8: group 1 gets 2,1,4,3, group 2 gets 8,7,6,5 (reversed)
    map: [2, 1, 4, 3, 8, 7, 6, 5],
    x0: -16,
    width: 0.2,
    gap: 0.15,
    stitch: "guard",
  },
  {
    id: "SPLIT-SWAP",
    title: "Split bus: pins swapped at the far connector; the lanes that drop are picked so neither layer crosses: no extra vias",
    board: splitCaseBoard,
    bundles: [{ bus: "DATA", path: [{ x: -32, y: 0 }, { x: 32, y: 0 }], layers: ["top", "bottom"] }],
    map: [2, 1, 3, 4, 5, 6, 7, 9, 8, 10, 11, 12, 13, 14, 16, 15],
    x0: 0,
    riffle: { xa: -32, xb: 32, mid: 0.45, w: 0.15 },
    width: 0.15,
    gap: 0.3,
    stitch: "bus",
  },
]

const only = process.argv[2]
for (const c of cases) {
  if (only && c.id !== only) continue
  console.log(c.id, "-", c.title)
  const n = c.map.length
  if (c.riffle) {
    const before = await render(c.board(lanePhase(guidedLanes({ bundles: c.bundles })), c.map))
    await report(before, "before")
    writePcbSnapshot(before, `${OUT}/${c.id}-before.svg`, { path: `${OUT}/${c.id}-before.png`, width: 1600 })
    const after = await render(c.board(lanePhase(riffleSplitPhase(c.riffle)), c.map))
    await report(after, "after")
    writePcbSnapshot(after, `${OUT}/${c.id}-after.svg`, { path: `${OUT}/${c.id}-after.png`, width: 1600 })
    continue
  }
  // Before: today's router on the custom wiring.
  const before = await render(c.board(lanePhase(guidedLanes({ bundles: c.bundles })), c.map))
  await report(before, "before")
  writePcbSnapshot(before, `${OUT}/${c.id}-before.svg`, { path: `${OUT}/${c.id}-before.png`, width: 1600 })
  // A: natural wiring, routed by guided-lanes.
  const A: { srj?: any; traces?: any[] } = {}
  const natural = await render(c.board(lanePhase(capture(guidedLanes({ bundles: c.bundles }), A)), id(n)))
  await report(natural, "natural")
  if (process.env.NATURAL) writePcbSnapshot(natural, `${OUT}/${c.id}-natural.svg`, { path: `${OUT}/${c.id}-natural.png`, width: 1600 })
  if (!A.traces) throw new Error("natural board didn't route")
  // B: custom wiring, prototype splice.
  const vias: any[] = []
  const after = await render(c.board(lanePhase(splicePhase(c, A as any, vias)), c.map))
  await report(after, "after")
  writePcbSnapshot([...after, ...vias], `${OUT}/${c.id}-after.svg`, { path: `${OUT}/${c.id}-after.png`, width: 1600 })
}

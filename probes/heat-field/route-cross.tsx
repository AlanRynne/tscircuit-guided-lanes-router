/**
 * CROSS-2L and a lopsided variant routed on the layered heat field with crossing negotiation, then by our router.
 *   bun probes/heat-field/route-cross.tsx
 * Pictures with guides on top: out/cross-hand.png (before), out/cross-heat.png, out/cross8-*.png (lopsided, both orders).
 */
import React, { type ReactElement } from "react"
import { RootCircuit } from "@tscircuit/core"
import { noRouting, PadRow, laneNames, laneTraces } from "../../examples/lib"
import { crossFixture } from "../../examples/cross"
import { renderWithLanes } from "../../tests/fixtures/harness"
import { overlayGuides } from "../../scripts/guides-snapshot"
import { writePcbSnapshot } from "../../tests/fixtures/snapshot"
import { makeGrid, rasterize, edt, type Pt } from "./field"
import { shapesOf, LAYERS } from "./board"
import { negotiate, guideOf, type Bus, type World } from "./negotiate"
import { drawField } from "./draw"

const out = `${import.meta.dir}/out`
const MAXU = "12mm"
const PITCH = 0.6
/** CROSS-2L's board with V's line count as a parameter (the fixture's board, examples/cross.tsx). */
const board = (nV: number, nH = 16) => (phase: ReactElement) => (
  <board width="120mm" height="120mm" layers={2}>
    {phase}
    <PadRow name="J1" n={nH} x={-50} y={0} />
    <PadRow name="J2" n={nH} x={50} y={0} />
    {laneTraces("H", nH, "J1", "J2")}
    <bus name="H" routingPhaseIndex={1} pcbTraceWidth="0.2mm" connections={laneNames("H", nH)} />
    <PadRow name="J3" n={nV} x={0} y={-50} rotation={90} />
    <PadRow name="J4" n={nV} x={0} y={50} rotation={90} />
    {laneTraces("V", nV, "J3", "J4")}
    <bus name="V" routingPhaseIndex={1} pcbTraceWidth="0.2mm" connections={laneNames("V", nV)} />
  </board>
)
async function srjOf(b: (p: ReactElement) => ReactElement) {
  let srj: any
  const c = new RootCircuit(); c.schematicDisabled = true
  c.add(b(<autoroutingphase name="cap" phaseIndex={1} algorithmFn={async (x: any) => { srj ??= x; return noRouting(x) }} />))
  await c.renderUntilSettled()
  return srj
}
function busesOf(srj: any, stub: number): Bus[] {
  return srj.buses.map((b: any) => {
    const conns = b.connectionNames.map((n: string) => srj.connections.find((c: any) => c.name === n))
    const A = conns.map((c: any) => c.pointsToConnect[0]), B = conns.map((c: any) => c.pointsToConnect[c.pointsToConnect.length - 1])
    const ca = { x: avg(A.map((p: any) => p.x)), y: avg(A.map((p: any) => p.y)) }, cb = { x: avg(B.map((p: any) => p.x)), y: avg(B.map((p: any) => p.y)) }
    const horiz = Math.abs(cb.x - ca.x) > Math.abs(cb.y - ca.y)
    const u = horiz ? { x: Math.sign(cb.x - ca.x), y: 0 } : { x: 0, y: Math.sign(cb.y - ca.y) }
    const dir = horiz ? (u.x > 0 ? 0 : 4) : (u.y > 0 ? 2 : 6)
    return { name: b.name, lines: conns.length, pitch: PITCH, a: { x: ca.x + u.x * stub, y: ca.y + u.y * stub }, b: { x: cb.x - u.x * stub, y: cb.y - u.y * stub }, aOut: dir, bIn: dir, padLayer: 0, rows: [ca, cb] }
  })
}
const avg = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length

export async function solveCross(b: (p: ReactElement) => ReactElement, order?: string[], lock?: string) {
  const srj = await srjOf(b)
  const layers = LAYERS(srj.layerCount)
  // grid anchored so every bus's end points are cell centres (guides then land on whole cells, no 0.25 mm jogs)
  const h = 0.5
  const g = makeGrid({ minX: srj.bounds.minX - h / 2, minY: srj.bounds.minY - h / 2, maxX: srj.bounds.maxX, maxY: srj.bounds.maxY }, h, 2)
  const blocked = rasterize(g, shapesOf(srj, layers), 0.1 + 0.15, undefined)
  const D = edt(g, blocked)
  const w: World = { g, D, viaCost: 1.5, bendCost: 5, gap: 0.15, via: srj.minViaPadDiameter ? Math.max(0.6, srj.minViaPadDiameter) : 0.6, ripUp: 0.5, offLayer: 0.05 }
  let buses = busesOf(srj, 12 * 0.8)
  if (order) buses = order.map((n) => buses.find((x) => x.name === n)!)
  if (lock) buses.find((x) => x.name === lock)!.locked = true
  const t0 = performance.now()
  const decisions = negotiate(w, buses)
  const ms = performance.now() - t0
  const final = decisions[decisions.length - 1]!.placed
  if (process.env.DEBUG) for (const p of final) console.log(p.bus.name, p.nodes.map((n) => Math.floor(n / g.n)).join(""))
  const guides = final.map((p) => ({ bus: p.bus.name, path: guideOf(g, p, layers, (p.bus as any).a, (p.bus as any).b), maxUncoupled: MAXU }))
  return { g, blocked, decisions, guides, ms, final, layers }
}

async function render(label: string, b: (p: ReactElement) => ReactElement, bundles: any[]) {
  const t0 = performance.now()
  const r = await renderWithLanes(b, bundles)
  const traces = r.traces
  const vias = traces.reduce((s: number, t: any) => s + t.route.filter((p: any) => p.route_type === "via").length, 0)
  const routed = new Set(traces.map((t: any) => t.source_trace_id)).size
  writePcbSnapshot(overlayGuides(r.circuitJson, r.report?.guides ?? bundles), `${out}/${label}.svg`, { path: `${out}/${label}.png`, width: 900 })
  const res = { label, routed, vias, drc: r.drc.length, s: +((performance.now() - t0) / 1000).toFixed(1), issues: (r.report?.issues ?? []).map((i: any) => i.code) }
  console.log(JSON.stringify(res))
  return res
}

if (import.meta.main) {
  const runs: [string, (p: ReactElement) => ReactElement, string[] | undefined, string | undefined][] = [
    ["cross", crossFixture.board, undefined, undefined],
    ["cross8-H-first", board(8), ["H", "V"], undefined],
    ["cross8-V-first", board(8), ["V", "H"], undefined],
    ["cross8-V-locked", board(8), ["V", "H"], "V"],
  ]
  if (!process.argv.includes("--skip-hand")) await render("cross-hand", crossFixture.board, crossFixture.bundles)
  const summary: any[] = []
  for (const [label, b, order, lock] of runs) {
    const s = await solveCross(b, order, lock)
    for (const d of s.decisions) console.log(label, d.bus, d.against ?? "", "->", d.chosen.kind, d.chosen.detail, "|", d.options.map((o) => `${o.kind} ${Number.isFinite(o.extra) ? `+${o.extra.toFixed(1)}` : "x"}`).join(", "))
    console.log(label, "field ms", Math.round(s.ms), JSON.stringify(s.guides.map((x) => [x.bus, x.path])))
    const r = await render(`${label}-heat`, b, s.guides)
    // the field picture: each layer, both buses' centrelines
    for (const l of [0, 1]) drawField(`${out}/${label}-field-${s.layers[l]}.png`, s.g, {
      blocked: s.blocked, layer: l, px: 3,
      lines: s.final.map((p, i) => ({ pts: p.nodes.filter((n) => Math.floor(n / s.g.n) === l).map((n) => ({ x: s.g.x0 + ((n % s.g.n) % s.g.nx + 0.5) * s.g.h, y: s.g.y0 + (Math.floor((n % s.g.n) / s.g.nx) + 0.5) * s.g.h })), color: (i ? [255, 120, 0] : [0, 200, 255]) as [number, number, number], w: 2 })),
    })
    summary.push({ label, decisions: s.decisions.map((d) => ({ bus: d.bus, against: d.against, chosen: d.chosen, options: d.options })), guides: s.guides, routed: r })
  }
  await Bun.write(`${out}/cross-summary.json`, JSON.stringify(summary, null, 1))
}

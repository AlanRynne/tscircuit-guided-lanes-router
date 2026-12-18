import { describe, expect, test } from "bun:test"
import React from "react"
import { RootCircuit } from "@tscircuit/core"
import { fixedAsObstacles, guidedLanes, GuidedBus, handOffInput, routeAroundLanes, type SrjTrace } from "../src"

// D-043: our phase's copper goes out marked isFixed, so a later default-autorouter phase routes round it instead of
// rerouting it (core 0.0.2536 freezes only pcbPath traces and its own bus-lanes/dogbone output by itself).
const Header = ({ name, x, y }: { name: string; x: number; y: number }) => (
  <chip name={name} pcbX={x} pcbY={y} footprint={
    <footprint>
      {[0, 1, 2, 3].map((k) => (
        <smtpad key={k} shape="rect" width="1.5mm" height="0.6mm" pcbX={0} pcbY={(k - 1.5) * 1.27} portHints={[`pin${k + 1}`]} />
      ))}
    </footprint>
  } />
)

/** A guided bus in phase 1; resistors on the bus nets for the default autorouter after it. */
async function render(freeze?: boolean, around = false) {
  const lanes = guidedLanes({ bundles: [{ bus: "DATA", path: [{ x: -16, y: -1 }, { x: 0, y: -1 }, { x: 0, y: 4 }, { x: 16, y: 4 }] }], ...(freeze === undefined ? {} : { freeze }) })
  let emitted: SrjTrace[] = []
  const fn = async (srj: any) => {
    const r: any = await lanes(srj)
    const on = r.on.bind(r)
    r.on = (e: string, cb: any) => on(e, e === "complete" ? (ev: any) => ((emitted = ev.traces), cb(ev)) : cb)
    return r
  }
  const c = new RootCircuit()
  c.add(
    <board width="60mm" height="30mm" routeRemaining {...(around ? { autorouter: { algorithmFn: routeAroundLanes() } } : {})}>
      <Header name="J1" x={-22} y={0} />
      <Header name="J2" x={22} y={5} />
      {[1, 2, 3].map((k) => <resistor key={k} name={`R${k}`} resistance="1k" footprint="0402" pcbX={-5 + 5 * k} pcbY={-10} />)}
      <autoroutingphase name="lanes" phaseIndex={1} algorithmFn={fn as any} />
      {[1, 2, 3].map((k) => <trace key={k} name={`D${k}`} from={`.J1 > .pin${k}`} to={`.J2 > .pin${k}`} routingPhaseIndex={1} />)}
      {[1, 2, 3].map((k) => <trace key={`r${k}`} from={`.R${k} > .pin1`} to={`.J1 > .pin${k}`} />)}
      <GuidedBus phase={lanes} name="DATA" routingPhaseIndex={1} pcbTraceWidth="0.2mm" pcbTraceSpacing="0.4mm" connections={["D1", "D2", "D3"]} />
    </board>,
  )
  await c.renderUntilSettled()
  return { emitted, cj: c.getCircuitJson() as any[] }
}
const key = (route: any[]) => route.map((p) => `${p.route_type}:${(+p.x).toFixed(4)},${(+p.y).toFixed(4)}:${p.layer}`).join(" ")

describe("freeze (D-043)", () => {
  test("default: our lanes go out fixed and the later default phase leaves them as routed", async () => {
    const { emitted, cj } = await render()
    expect(emitted.length).toBe(3)
    expect(emitted.every((t) => t.isFixed === true)).toBe(true)
    const final = new Set(cj.filter((e) => e.type === "pcb_trace").map((t) => key(t.route)))
    expect(emitted.every((t) => final.has(key(t.route)))).toBe(true)
    // The later phase routed the resistors.
    expect(cj.filter((e) => e.type === "pcb_trace_missing_error")).toEqual([])
  }, 120_000)

  test("freeze: false leaves them movable", async () => {
    const { emitted } = await render(false)
    expect(emitted.length).toBe(3)
    expect(emitted.some((t) => "isFixed" in t)).toBe(false)
  }, 120_000)

  test('unguided: "pass" hands the lanes to the default solver as fixed copper', () => {
    const lane: SrjTrace = { type: "pcb_trace", pcb_trace_id: "l0", connection_name: "c0", route: [] }
    const input = handOffInput({ layerCount: 2, minTraceWidth: 0.15, obstacles: [], connections: [], bounds: { minX: 0, maxX: 1, minY: 0, maxY: 1 } } as any, [], [lane])
    expect(input.traces!.map((t) => t.isFixed)).toEqual([true])
  })

  test("routeAroundLanes: the rest phase routes round our frozen lanes, which stay as routed", async () => {
    const { emitted, cj } = await render(undefined, true)
    const final = new Set(cj.filter((e) => e.type === "pcb_trace").map((t) => key(t.route)))
    expect(emitted.length).toBe(3)
    expect(emitted.every((t) => final.has(key(t.route)))).toBe(true)
    expect(cj.filter((e) => e.type === "pcb_trace_missing_error" || e.type === "pcb_autorouting_error")).toEqual([])
  }, 120_000)

  test("fixedAsObstacles: straight runs, diagonals and vias become obstacles; the fixed trace leaves the input", () => {
    const fixed: SrjTrace = {
      type: "pcb_trace", pcb_trace_id: "f", connection_name: "c0", isFixed: true,
      route: [
        { route_type: "wire", x: 0, y: 0, width: 0.2, layer: "top" },
        { route_type: "wire", x: 2, y: 0, width: 0.2, layer: "top" },
        { route_type: "wire", x: 3, y: 1, width: 0.2, layer: "top" },
        { route_type: "via", x: 3, y: 1, from_layer: "top", to_layer: "bottom" },
      ],
    }
    const free: SrjTrace = { type: "pcb_trace", pcb_trace_id: "m", route: [] }
    const out = fixedAsObstacles({ layerCount: 2, minTraceWidth: 0.15, minViaDiameter: 0.5, obstacles: [], connections: [], bounds: { minX: 0, maxX: 5, minY: 0, maxY: 5 }, traces: [fixed, free] } as any)
    expect(out.traces!.map((t) => t.pcb_trace_id)).toEqual(["m"])
    expect(out.obstacles[0]).toMatchObject({ center: { x: 1, y: 0 }, width: 2.2, height: 0.2, layers: ["top"], connectedTo: ["c0"] })
    const diag = out.obstacles.filter((o) => o.width === 0.2 && o.height === 0.2)
    expect(diag.length).toBe(Math.ceil(Math.SQRT2 / 0.2) + 1)
    expect(out.obstacles.at(-1)).toMatchObject({ center: { x: 3, y: 1 }, width: 0.5, layers: ["top", "bottom"] })
  })
})

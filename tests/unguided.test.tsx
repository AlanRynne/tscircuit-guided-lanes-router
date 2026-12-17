import { describe, expect, test } from "bun:test"
import React from "react"
import { RootCircuit } from "@tscircuit/core"
import { runAllRoutingChecks } from "@tscircuit/checks"
import { GuidedBus, guidedLanes, solveGuidedLanes, type GuidedLanesReport, type SimpleRouteJsonInput } from "../src"

/* ---- Routing data: four lanes, three in the bus, c3 in no bundle. ---- */

function srj(): SimpleRouteJsonInput {
  let port = 0
  const obstacles: SimpleRouteJsonInput["obstacles"] = []
  const connections = [0, 1, 2, 3].map((k) => ({
    name: `c${k}`,
    nominalTraceWidth: 0.15,
    pointsToConnect: [-30, 30].map((x) => {
      const y = (k - 1.5) * 1.27
      const id = `pcb_port_${port++}`
      obstacles.push({ type: "rect" as const, layers: ["top"], center: { x, y }, width: 1.5, height: 0.6, connectedTo: [`c${k}`], circuitJsonMetadata: { pcb_port_id: id } })
      return { x, y, layer: "top", pcb_port_id: id }
    }),
  }))
  return {
    layerCount: 2,
    minTraceWidth: 0.15,
    minTraceToPadEdgeClearance: 0.15,
    obstacles,
    connections,
    bounds: { minX: -40, maxX: 40, minY: -20, maxY: 20 },
    buses: [{ busId: "BUS", name: "BUS", connectionNames: ["c0", "c1", "c2"], traceWidth: 0.2 }],
  }
}
const bundles = [{ bus: "BUS", path: [{ x: -25, y: -0.635 }, { x: 25, y: -0.635 }] }]

describe('unguided: "pass"', () => {
  test("default: a connection in no bundle is an error issue; strict refuses the run", () => {
    expect(() => solveGuidedLanes(srj(), { bundles, strict: true })).toThrow(/UNGUIDED_CONNECTION/)
    const { report } = solveGuidedLanes(srj(), { bundles })
    expect(report.issues!.filter((i) => i.severity === "error").map((i) => i.code)).toEqual(["UNGUIDED_CONNECTION"])
    expect(() => solveGuidedLanes(srj(), { bundles, unguided: "error", strict: true })).toThrow(/UNGUIDED_CONNECTION/)
  })

  test("routes the bundles and lists the rest; with no autorouter given they stay unrouted", () => {
    const { traces, report } = solveGuidedLanes(srj(), { bundles, unguided: "pass" })
    expect(traces.map((t) => t.connection_name).sort()).toEqual(["c0", "c1", "c2"])
    expect(report.unguided).toEqual({ connections: ["c3"], routed: [] })
  })

  test("the autorouter gets only the rest, with the lanes as fixed copper after earlier traces", () => {
    let input: SimpleRouteJsonInput | undefined
    const earlier = { type: "pcb_trace" as const, pcb_trace_id: "old", connection_name: "z", route: [] }
    const data = { ...srj(), traces: [earlier] }
    const { traces, report } = solveGuidedLanes(data, { bundles, unguided: "pass" }, undefined, (i) => {
      input = i
      return [{ type: "pcb_trace", pcb_trace_id: "c3_0", connection_name: "c3", route: [] }]
    })
    expect(input!.connections.map((c) => c.name)).toEqual(["c3"])
    expect(input!.buses).toEqual([]) // the bus is ours, not the autorouter's
    expect(input!.obstacles).toBe(data.obstacles)
    expect(input!.traces!.map((t) => t.connection_name)).toEqual(["z", "c0", "c1", "c2"])
    expect(traces.map((t) => t.connection_name)).toEqual(["c0", "c1", "c2", "c3"])
    expect(report.unguided).toEqual({ connections: ["c3"], routed: ["c3"] })
  })

  test("an autorouter failure keeps the lanes and is reported", () => {
    const { traces, report } = solveGuidedLanes(srj(), { bundles, unguided: "pass" }, undefined, () => {
      throw new Error("no room")
    })
    expect(traces.length).toBe(3)
    expect(report.unguided).toEqual({ connections: ["c3"], routed: [], error: "no room" })
  })

  test("no autorouter call when every connection is in a bundle", () => {
    const data = srj()
    data.connections = data.connections.slice(0, 3)
    let called = false
    const { report } = solveGuidedLanes(data, { bundles, unguided: "pass" }, undefined, () => ((called = true), []))
    expect(called).toBe(false)
    expect(report.unguided).toEqual({ connections: [], routed: [] })
  })

  test("a bundle problem is still an error", () => {
    expect(() => solveGuidedLanes(srj(), { bundles: [{ bus: "NOPE" }], unguided: "pass" })).toThrow(/UNKNOWN_BUNDLE/)
  })
})

/* ---- On a board: tscircuit's default autorouter routes the rest, around the lanes. ---- */

const Header = ({ name, x, y }: { name: string; x: number; y: number }) => (
  <chip name={name} pcbX={x} pcbY={y} footprint={
    <footprint>
      {[0, 1, 2, 3].map((k) => (
        <smtpad key={k} shape="rect" width="1.5mm" height="0.6mm" pcbX={0} pcbY={(k - 1.5) * 1.27} portHints={[`pin${k + 1}`]} />
      ))}
    </footprint>
  } />
)
const Pad = ({ name, x, y }: { name: string; x: number; y: number }) => (
  <chip name={name} pcbX={x} pcbY={y} footprint={<footprint><smtpad shape="rect" width="1mm" height="1mm" portHints={["pin1"]} /></footprint>} />
)

describe("unguided nets on a board", () => {
  test("a trace beside the bus and one crossing it are routed by the default autorouter, DRC-clean", async () => {
    let report: GuidedLanesReport | undefined
    const lanes = guidedLanes({
      bundles: [{ bus: "DATA", path: [{ x: -16, y: -1 }, { x: 0, y: -1 }, { x: 0, y: 4 }, { x: 16, y: 4 }] }],
      unguided: "pass",
      onReport: (r) => (report = r),
    })
    const c = new RootCircuit()
    // The schematic has no effect on the PCB and is most of the render on some boards (CROSS-2L: 26 of 27 s).
    c.schematicDisabled = true
    c.add(
      <board width="60mm" height="30mm">
        <Header name="J1" x={-22} y={0} />
        <Header name="J2" x={22} y={5} />
        <Pad name="TP1" x={-4} y={10} />
        <Pad name="TP2" x={4} y={-10} />
        <autoroutingphase name="lanes" phaseIndex={1} algorithmFn={lanes} />
        <trace name="D1" from=".J1 > .pin1" to=".J2 > .pin1" routingPhaseIndex={1} />
        <trace name="D2" from=".J1 > .pin2" to=".J2 > .pin2" routingPhaseIndex={1} />
        <trace name="D3" from=".J1 > .pin3" to=".J2 > .pin3" routingPhaseIndex={1} />
        <GuidedBus phase={lanes} name="DATA" routingPhaseIndex={1} pcbTraceWidth="0.2mm" pcbTraceSpacing="0.4mm" connections={["D1", "D2", "D3"]} />
        <trace name="X" from=".J1 > .pin4" to=".J2 > .pin4" routingPhaseIndex={1} />
        <trace name="CROSS" from=".TP1 > .pin1" to=".TP2 > .pin1" routingPhaseIndex={1} />
      </board>,
    )
    await c.renderUntilSettled()
    const cj = c.getCircuitJson() as any[]
    expect(cj.filter((e) => String(e.type).endsWith("_error")).map((e) => e.message)).toEqual([])
    expect((await runAllRoutingChecks(cj as any)).map((e: any) => e.message)).toEqual([])
    expect(report!.unguided!.connections.length).toBe(2)
    expect(report!.unguided!.routed).toEqual(report!.unguided!.connections)
    // The bus lanes are still ours: one trace each, at exact pitch.
    expect(report!.bundles[0]!.lanes.length).toBe(3)
    expect(cj.filter((e) => e.type === "pcb_trace").length).toBeGreaterThanOrEqual(5)
  }, 120_000)
})

test("a hand-off that can't load the autorouter still routes the bundles", () => {
  const failing = () => {
    throw new Error("cannot load")
  }
  const data = srj()
  data.connections = data.connections.slice(0, 3)
  expect(solveGuidedLanes(data, { bundles, unguided: "pass" }, undefined, failing).traces.length).toBe(3)
  expect(solveGuidedLanes(srj(), { bundles, unguided: "pass" }, undefined, failing).report.unguided!.error).toBe("cannot load")
})

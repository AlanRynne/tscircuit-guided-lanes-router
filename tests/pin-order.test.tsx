import { describe, expect, test } from "bun:test"
import { RootCircuit } from "@tscircuit/core"
import { guidedLanes, nameTraces, suggestPinOrder, type BundleConfig, type GuidedLanesConfig } from "../src"
import { KEYPAD_SUGGESTED } from "../examples/keypad"

// A keypad: 2 rows x 4 switches (one signal pad each), wired to an 8-pin header on the right along a
// trunk between the rows. J1's pin1 is at the top.
const keys = [0, 1, 2, 3].flatMap((c) => [0, 1].map((r) => ({ name: `SW${r * 4 + c + 1}`, x: -30 + c * 14, y: r === 0 ? 10 : -10 })))
const PLAIN = keys.map((k) => k.name).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))

const keypad = (order: string[], extra: Partial<GuidedLanesConfig> = {}, bundle: Partial<BundleConfig> = {}) => (
  <board width="90mm" height="40mm">
    <autoroutingphase
      name="keys"
      phaseIndex={1}
      algorithmFn={guidedLanes({
        bundles: [{ bus: "KEYS", entry: "taps", tree: "auto", path: [{ x: -36, y: 0 }, { x: 26, y: 0 }], maxUncoupled: "12mm", pcbTraceSpacing: "0.5mm", ...bundle }],
        ...extra,
      })}
    />
    {keys.map((k) => (
      <chip key={k.name} name={k.name} pcbX={k.x} pcbY={k.y} footprint={<footprint><smtpad shape="rect" width="1.2mm" height="1.2mm" pcbX={0} pcbY={0} portHints={["pin1"]} /></footprint>} />
    ))}
    <chip name="J1" pcbX={32} pcbY={0} footprint={
      <footprint>{[...Array(8)].map((_, k) => <smtpad key={k} shape="rect" width="1.5mm" height="0.6mm" pcbX={0} pcbY={(3.5 - k) * 1.27} portHints={[`pin${k + 1}`]} />)}</footprint>
    } />
    {order.map((n, i) => <trace key={n} name={`L_${n}`} from={`.${n} > .pin1`} to={`.J1 > .pin${i + 1}`} routingPhaseIndex={1} />)}
    <bus name="KEYS" routingPhaseIndex={1} pcbTraceWidth="0.2mm" connections={order.map((n) => `L_${n}`)} />
  </board>
)

async function render(el: (circuit: RootCircuit) => any) {
  const circuit = new RootCircuit()
  // The schematic has no effect on the PCB and is most of the render on some boards (CROSS-2L: 26 of 27 s).
  circuit.schematicDisabled = true
  circuit.add(el(circuit))
  await circuit.renderUntilSettled()
  const cj = circuit.getCircuitJson() as any[]
  return { cj, errors: cj.filter((e) => e.type === "pcb_autorouting_error").map((e) => String(e.message)), traces: cj.filter((e) => e.type === "pcb_trace") }
}

describe("LANE_ORDER_MISMATCH (swaps: \"off\") names the traces and says how to wire the far end", () => {
  test("with the circuit passed, the message uses the trace names and gives the wiring pin by pin", async () => {
    const { errors } = await render((circuit) => keypad(PLAIN, { circuit }, { swaps: "off" }))
    expect(errors.length).toBe(1)
    const msg = errors[0]!
    expect(msg).toStartWith('LANE_ORDER_MISMATCH in bundle "KEYS": lane order at the start (L_SW')
    expect(msg).not.toContain("source_trace_")
    expect(msg).toContain("wire the far end as pin1: L_SW4, pin2: L_SW3, pin3: L_SW2, pin4: L_SW1, pin5: L_SW5, pin6: L_SW6, pin7: L_SW7, pin8: L_SW8")
  }, 30_000)

  test("without it, the ids (which nameTraces maps back) and the same wiring", async () => {
    const { cj, errors } = await render(() => keypad(PLAIN, {}, { swaps: "off" }))
    expect(errors[0]).toMatch(/wire the far end as pin1: source_trace_\d+, pin2: source_trace_\d+/)
    expect(nameTraces(errors[0]!, cj)).toContain("wire the far end as pin1: L_SW4, pin2: L_SW3,")
  }, 30_000)
})

describe("lane swaps (the default)", () => {
  test("the same plain wiring routes: the planner plans the cheapest tree and the lanes swap into the header's order", async () => {
    let report: any
    const circuit = new RootCircuit()
    // The schematic has no effect on the PCB and is most of the render on some boards (CROSS-2L: 26 of 27 s).
    circuit.schematicDisabled = true
    const board = keypad(PLAIN, { onReport: (r) => (report = r) })
    circuit.add(board)
    await circuit.renderUntilSettled()
    const cj = circuit.getCircuitJson() as any[]
    expect(cj.filter((e) => e.type === "pcb_autorouting_error")).toEqual([])
    expect(report.bundles[0].swaps.length).toBeGreaterThan(0)
    expect(cj.filter((e) => e.type === "pcb_trace").length).toBe(8)
    // The report says how the plan came about: the guides planner's tree, routed with its lanes swapped.
    expect(report.bundles[0].tree.attempts).toEqual([{ planner: "guides", maxUncoupled: 12, result: "ok" }])
  }, 30_000)
})

describe("suggestPinOrder", () => {
  test("on a plainly wired keypad: wiring the header as suggested routes with no errors", async () => {
    const s = await suggestPinOrder(keypad(PLAIN), "KEYS")
    expect(s.wiring.map((w) => w.pin)).toEqual([...Array(8)].map((_, k) => `J1.pin${k + 1}`))
    expect(s.order).toEqual(s.wiring.map((w) => w.connection))
    // examples/keypad.tsx and the site's KEYPAD board are wired with this order.
    expect(s.order).toEqual(KEYPAD_SUGGESTED.map((n) => `L_${n}`))
    expect([...s.order].sort()).toEqual(PLAIN.map((n) => `L_${n}`).sort())
    const { errors, traces } = await render(() => keypad(s.order.map((n) => n.replace(/^L_/, ""))))
    expect(errors).toEqual([])
    expect(traces.length).toBe(8)
  }, 30_000)
})

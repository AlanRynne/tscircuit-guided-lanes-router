/**
 * Using guided-lanes from a project, with the pin order worked out for you: 8 switches tapped onto one
 * drawn trunk into an 8-pin header. Run it: `bun examples/keypad.tsx`. In your own project, import from
 * "guided-lanes" instead of "../src".
 *
 *   1. Wire the header in plain order: the lines would cross, so lanes swap on the bottom layer (vias). With
 *      swaps: "off" the router refuses instead and says how to wire it.
 *   2. Ask suggestPinOrder for the order the tree delivers.
 *   3. Wire the header that way: it routes with no swaps and no vias.
 */
import React, { type ReactElement } from "react"
import { RootCircuit } from "@tscircuit/core"
import { guidedLanes, suggestPinOrder, type BundleConfig, type GuidedLanesConfig } from "../src"

/** 2 rows × 4 switches, one signal pad each, either side of the trunk. */
const keys = [0, 1, 2, 3].flatMap((c) => [0, 1].map((r) => ({ name: `SW${r * 4 + c + 1}`, x: -30 + c * 14, y: r === 0 ? 10 : -10 })))
export const PLAIN_ORDER = ["SW1", "SW2", "SW3", "SW4", "SW5", "SW6", "SW7", "SW8"]
/** What suggestPinOrder returns for it (J1.pin1 first); tests/pin-order.test.tsx checks it still does. */
export const KEYPAD_SUGGESTED = ["SW4", "SW3", "SW2", "SW1", "SW5", "SW6", "SW7", "SW8"]

/** The bundle: lines join a trunk drawn between the rows (`entry: "taps"`), which ends at the header. */
export const keypadBundle: BundleConfig = {
  bus: "KEYS",
  entry: "taps",
  tree: "auto",
  path: [{ x: -36, y: 0 }, { x: 26, y: 0 }],
  maxUncoupled: "12mm",
  pcbTraceSpacing: "0.5mm",
}

export const keypadPhase = (extra: Partial<GuidedLanesConfig> = {}) => (
  <autoroutingphase name="keys" phaseIndex={1} algorithmFn={guidedLanes({ bundles: [keypadBundle], ...extra })} />
)

/** The board, with header pin k+1 wired to switch order[k]. */
export const keypadBoard = (order: string[], phase: ReactElement) => (
  <board width="90mm" height="40mm">
    {phase}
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

async function route(order: string[]) {
  const circuit = new RootCircuit()
  // Passing the circuit lets errors name your traces (L_SW4) instead of tscircuit's ids.
  circuit.add(keypadBoard(order, keypadPhase({ circuit })))
  await circuit.renderUntilSettled()
  const cj = circuit.getCircuitJson() as any[]
  return { traces: cj.filter((e) => e.type === "pcb_trace").length, vias: cj.filter((e) => e.type === "pcb_via").length, errors: cj.filter((e) => e.type === "pcb_autorouting_error").map((e) => e.message) }
}

if (import.meta.main) {
  console.log("1. plain order:", await route(PLAIN_ORDER))
  const { wiring, order } = await suggestPinOrder(keypadBoard(PLAIN_ORDER, keypadPhase()), "KEYS")
  console.log("2. suggested:", wiring.map((w) => `${w.pin} ${w.connection}`).join(", "))
  console.log("3. rewired:", await route(order.map((n) => n.replace(/^L_/, ""))))
}

// AUTHORING strip for the saved KRT module (v2: 5 lanes + a sideways wiper exit).
// Not used on the board: reference-1-strip-krt-wiper-{L,R}.circuit.tsx route it once with KRT and the result is saved to
// saved/strip-krt-v2-{L,R}.json for StripKrtModule. Exit pads only give KRT something to route to.
//   lanes (innermost first): ENC_SW, ENC_B, ENC_A, SOLO, MUTE (B inner: with A inner, A must loop round the pins
//   and boxes in the encoder's grounded C pin) - gathered on the strip's LEFT, 0.4 mm pitch, up to y 30
//   wiper: leaves the fader's wiper pin sideways at the fader's top, to the LEFT or RIGHT edge (toward the zone's ADC
//          in the gap between two faders)
import React from "react"
import { PEC11L_4115F_S0020 } from "../imports/PEC11L_4115F_S0020/PEC11L_4115F_S0020"
import { A_2_1825910_7 as TallButton } from "../imports/A_2_1825910_7/A_2_1825910_7"
import { PTA6043_2015DPB103 } from "../imports/PTA6043_2015DPB103/PTA6043_2015DPB103"
import { FADER_Y, ENC_Y, BTN_Y, BTN_DX } from "../mech"

export const EXIT_Y = 30
export const LANE_X0 = -9.45
export const LANE_PITCH = 0.4
export const laneX = (i: number) => LANE_X0 - i * LANE_PITCH
export const LANES: [string, string][] = [["ENC_SW", "ENC.pin4"], ["ENC_B", "ENC.pin3"], ["ENC_A", "ENC.pin1"], ["SOLO", "SWS.pin1"], ["MUTE", "SWM.pin1"]]
export const WIPER_EXIT = { x: 7, y: -4.75 } // mirrored in x for the LEFT version
export const part = (pin: string, n: number) => { const [p, q] = pin.split("."); return `.${p}${n} > .${q}` }

export const StripAuthor = ({ n, wiper }: { n: number; wiper: "L" | "R" }) => (
  <group name={`CH${n}`}>
    <PTA6043_2015DPB103 name={`FD${n}`} pcbX={0} pcbY={FADER_Y} pcbRotation={270} />
    <TallButton name={`SWM${n}`} pcbX={-BTN_DX} pcbY={BTN_Y} />
    <TallButton name={`SWS${n}`} pcbX={BTN_DX} pcbY={BTN_Y} />
    <PEC11L_4115F_S0020 name={`ENC${n}`} pcbX={0} pcbY={ENC_Y} />
    <keepout shape="rect" pcbX={0} pcbY={ENC_Y + 0.45} width={8.8} height={11.6} layers={["top"]} allowPlacements />
    <keepout shape="rect" pcbX={0} pcbY={FADER_Y} width={9.4} height={60} layers={["top"]} allowPlacements />
    <chip name={`XR${n}`} pcbX={laneX(2)} pcbY={EXIT_Y}
      footprint={<footprint>{LANES.map(([sig], i) => (
        <smtpad key={sig} shape="rect" width="0.2mm" height="0.8mm" pcbX={laneX(i) - laneX(2)} pcbY={0} portHints={[`pin${i + 1}`]} />
      ))}</footprint>} />
    <chip name={`XW${n}`} pcbX={wiper === "L" ? -WIPER_EXIT.x : WIPER_EXIT.x} pcbY={WIPER_EXIT.y}
      footprint={<footprint><smtpad shape="rect" width="0.8mm" height="0.2mm" pcbX={0} pcbY={0} portHints={["pin1"]} /></footprint>} />
    {[`FD${n} > .pin1`, `FD${n} > .pin4`, `ENC${n} > .pin2`, `ENC${n} > .pin5`, `ENC${n} > .pin8`, `SWM${n} > .pin3`, `SWS${n} > .pin3`].map((p) => (
      <trace key={p} from={`.${p}`} to="net.GND" />
    ))}
    <trace from={`.FD${n} > .pin3`} to="net.V3V3" />
  </group>
)

// Channel strip: REUSABLE PRE-ROUTED MODULE v2 (saved KRT copper, 5 control lanes + a sideways wiper exit).
//   copper: saved/strip-krt-v2-{L,R}.json, from one KRT run each (reference-1-strip-krt-wiper-{L,R}.circuit.tsx).
//   lanes: innermost first ENC_SW, ENC_B, ENC_A, SOLO, MUTE - gathered on the strip's LEFT at 0.4 mm pitch, ending
//          open at the strip's top edge (y 30): tsci makes an exit point at each end.
//   wiper: leaves sideways at the fader's top, ending open 7 mm LEFT or RIGHT of the strip centre (toward the zone's
//          ADC in the gap between two faders).
// Nothing inside an instance is routed again; every instance is identical.
import React from "react"
import { PEC11L_4115F_S0020 } from "../imports/PEC11L_4115F_S0020/PEC11L_4115F_S0020"
import { A_2_1825910_7 as TallButton } from "../imports/A_2_1825910_7/A_2_1825910_7"
import { PTA6043_2015DPB103 } from "../imports/PTA6043_2015DPB103/PTA6043_2015DPB103"
import { FADER_Y, ENC_Y, BTN_Y, BTN_DX } from "../mech"
import savedL from "../saved/strip-krt-v2-L.json"
import savedR from "../saved/strip-krt-v2-R.json"

export const EXIT_Y = 30
export const LANE_X0 = -9.45
export const LANE_PITCH = 0.4
export const laneX = (i: number) => LANE_X0 - i * LANE_PITCH
// innermost first: [signal, part, pin]
export const LINES: [string, string, number][] = [["ENC_SW", "ENC", 4], ["ENC_B", "ENC", 3], ["ENC_A", "ENC", 1], ["SOLO", "SWS", 1], ["MUTE", "SWM", 1]]
export const stripLines = (n: number) => LINES.map(([sig, part, pin], i) => ({ sig, port: `.CH${n} .${part}${n} .pin${pin}`, x: laneX(i) }))
export const stripWiper = (n: number) => `.CH${n} .FD${n} .pin2`
export const WIPER_EXIT = { x: 7, y: -4.75 } // strip-relative; x mirrored for the LEFT version

const pathsFor = (n: number, wiper: "L" | "R") =>
  ((wiper === "L" ? savedL : savedR) as any[]).map((p) => ({ connection: p.connection.replace(/^\.([A-Z]+)1\b/, `.$1${n}`), route: p.route }))

// the strip's parts and keepouts, in strip coordinates (shared by the saved-path module and the plain strip)
const StripParts = ({ n }: { n: number }) => (
  <>
      <PTA6043_2015DPB103 name={`FD${n}`} pcbX={0} pcbY={FADER_Y} pcbRotation={270} />
      <TallButton name={`SWM${n}`} pcbX={-BTN_DX} pcbY={BTN_Y} />
      <TallButton name={`SWS${n}`} pcbX={BTN_DX} pcbY={BTN_Y} />
      <PEC11L_4115F_S0020 name={`ENC${n}`} pcbX={0} pcbY={ENC_Y} />
      <silkscreentext text={`${n}`} pcbX={7.5} pcbY={ENC_Y - 9} fontSize={1.4} />
      <keepout shape="rect" pcbX={0} pcbY={ENC_Y + 0.45} width={8.8} height={11.6} layers={["top"]} allowPlacements />
      <keepout shape="rect" pcbX={0} pcbY={FADER_Y} width={9.4} height={60} layers={["top"]} allowPlacements />
  </>
)

// the strip's plane links: every ground pin and the fader's top end drop to their plane through a fixed via
const StripPower = ({ n, pinVias = true }: { n: number; pinVias?: boolean }) => pinVias ? (
  <>
    {/* the fader's ground pin and grounded tab drop to the plane through their own vias just below them: on the
        wiper-right version they sit in a pocket closed by the wiper stub, the fader keepout and the wiper's route.
        (pcbPath is in the fader's rotated frame: local x = -(board dy), local y = board dx, from the fader centre) */}
    <trace from={`.CH${n} .FD${n} .pin1`} to="net.GND" thickness={0.3} pcbPath={[{ x: -(-6.6 - FADER_Y), y: 1.75, via: true, fromLayer: "top", toLayer: "bottom" }]} />
    <trace from={`.CH${n} .FD${n} .pin4`} to="net.GND" thickness={0.3} pcbPath={[{ x: -(-7.6 - FADER_Y), y: 4.25, via: true, fromLayer: "top", toLayer: "bottom" }]} />
    {/* every other through-hole ground pin drops to the GND plane through its own via right beside it, on a side no
        saved lane or wiper uses (unrouted, these pins can end up boxed in by neighbouring bundles).
        pcbPath points are relative to the part's centre (none of these parts is rotated). */}
    {([
      [`ENC${n}`, 2, 0, 9.9 - ENC_Y], // encoder common (0, 11.75): below its pin row - A and B both leave sideways/up
      [`ENC${n}`, 5, 4.0, 27.0 - ENC_Y], // switch common (2.5, 26.25): up and right
      [`ENC${n}`, 8, 5.7, 16.4 - ENC_Y], // right leg (5.7, 19.25): below it, right of the encoder body
      [`SWM${n}`, 3, -3.25, -4.0], // key common, lower-left pin (-3.25, -2.25 from the key centre): just below it
      [`SWS${n}`, 3, -3.25, -4.0],
    ] as [string, number, number, number][]).map(([part, pin, x, y]) => (
      <trace key={`${part}.${pin}`} from={`.CH${n} .${part} .pin${pin}`} to="net.GND" thickness={0.3}
        pcbPath={[{ x, y, via: true, fromLayer: "top", toLayer: "bottom" }]} />
    ))}
    <trace from={`.CH${n} .FD${n} .pin3`} to="net.V3V3" />
  </>
) : (
  <>
    {/* no fixed vias: the GND pass routes each ground pin itself (for a strip routed with KRT, which ignores vias) */}
    {[`FD${n} .pin1`, `FD${n} .pin4`, `ENC${n} .pin2`, `ENC${n} .pin5`, `ENC${n} .pin8`, `SWM${n} .pin3`, `SWS${n} .pin3`].map((p) => (
      <trace key={p} from={`.CH${n} .${p}`} to="net.GND" />
    ))}
    <trace from={`.CH${n} .FD${n} .pin3`} to="net.V3V3" />
  </>
)

export const StripKrt2 = ({ n, x, y = 0, wiper }: { n: number; x: number; y?: number; wiper: "L" | "R" }) => (
  <>
    <fanout name={`CH${n}`} pcbX={x} pcbY={y} paddingLeft="0.1mm" paddingRight="0.1mm" paddingTop="0.5mm" paddingBottom="0.5mm"
      fanoutRoutingLayers={["top"]} fanoutPourNetMap={{ inner1: "GND", inner2: "V3V3" }} pcbTracePaths={pathsFor(n, wiper)}>
      <StripParts n={n} />
    </fanout>
    <StripPower n={n} />
  </>
)

// the same strip with no saved copper: for a one-off strip whose lines are routed with its neighbours (strip 5)
export const StripPlain = ({ n, x, y = 0, pinVias = true }: { n: number; x: number; y?: number; pinVias?: boolean }) => (
  <>
    <group name={`CH${n}`} pcbX={x} pcbY={y}>
      <StripParts n={n} />
    </group>
    <StripPower n={n} pinVias={pinVias} />
  </>
)

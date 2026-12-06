// UNROUTED ROUTING PROBLEMS (for trying routing strategies): the same parts, positions and connections as the current
// board, with no saved copper, no routing phases and no hand-placed vias. Coordinates are the main board's (mm).
import React from "react"
import { PEC11L_4115F_S0020 } from "../imports/PEC11L_4115F_S0020/PEC11L_4115F_S0020"
import { A_2_1825910_7 as TallButton } from "../imports/A_2_1825910_7/A_2_1825910_7"
import { PTA6043_2015DPB103 } from "../imports/PTA6043_2015DPB103/PTA6043_2015DPB103"
import { MCP23017T_E_SS } from "../imports/MCP23017T_E_SS/MCP23017T_E_SS"
import { CC0603KRX7R9BB104 as C100n } from "../imports/CC0603KRX7R9BB104/CC0603KRX7R9BB104"
import { ADS1115IDGSR } from "../imports/ADS1115IDGSR/ADS1115IDGSR"
import { FADER_Y, ENC_Y, BTN_Y, BTN_DX, CH_X, TRANSPORT, NAV } from "../mech"

// ---- one channel strip: 60 mm fader, MUTE / SOLO keys, encoder with push switch -------------------------------------
// signal pins: ENC pin4 = switch, pin3 = B, pin1 = A; SWS pin1 = SOLO; SWM pin1 = MUTE; FD pin2 = wiper.
// ground: FD pin1 (fader end) + pin4 (tab), ENC pin2 (A/B common), pin5 (switch common), pin8 (leg), SWM/SWS pin3.
// FD pin3 (other fader end) = 3V3. Keepouts (top layer): encoder body, fader body.
export const Strip = ({ n, x }: { n: number; x: number }) => (
  <>
    <group name={`CH${n}`} pcbX={x} pcbY={0}>
      <PTA6043_2015DPB103 name={`FD${n}`} pcbX={0} pcbY={FADER_Y} pcbRotation={270} />
      <TallButton name={`SWM${n}`} pcbX={-BTN_DX} pcbY={BTN_Y} />
      <TallButton name={`SWS${n}`} pcbX={BTN_DX} pcbY={BTN_Y} />
      <PEC11L_4115F_S0020 name={`ENC${n}`} pcbX={0} pcbY={ENC_Y} />
      <silkscreentext text={`${n}`} pcbX={7.5} pcbY={ENC_Y - 9} fontSize={1.4} />
      <keepout shape="rect" pcbX={0} pcbY={ENC_Y + 0.45} width={8.8} height={11.6} layers={["top"]} allowPlacements />
      <keepout shape="rect" pcbX={0} pcbY={FADER_Y} width={9.4} height={60} layers={["top"]} allowPlacements />
    </group>
    {["FD .pin1", "FD .pin4", "ENC .pin2", "ENC .pin5", "ENC .pin8", "SWM .pin3", "SWS .pin3"].map((p) => {
      const [part, pin] = p.split(" ")
      return <trace key={p} from={`.CH${n} .${part}${n} ${pin}`} to="net.GND" />
    })}
    <trace from={`.CH${n} .FD${n} .pin3`} to="net.V3V3" />
  </>
)
export const STRIP_SIGNALS: [string, string][] = [["SW", "ENC .pin4"], ["B", "ENC .pin3"], ["A", "ENC .pin1"], ["SOLO", "SWS .pin1"], ["MUTE", "SWM .pin1"]]
export const stripPin = (n: number, p: string) => { const [part, pin] = p.split(" "); return `.CH${n} .${part}${n} ${pin}` }

// ---- MCP23017 expander (rot 90) + 100 nF; address straps ------------------------------------------------------------
export const Iox = ({ u, c, x, y, addr }: { u: string; c: string; x: number; y: number; addr: number }) => (
  <>
    <MCP23017T_E_SS name={u} pcbX={x} pcbY={y} pcbRotation={90} />
    <C100n name={c} pcbX={x} pcbY={y + 7} />
    <trace from={`.${u} > .VDD`} to="net.V3V3" />
    <trace from={`.${u} > .VSS`} to="net.GND" />
    <trace from={`.${c} > .pin1`} to="net.V3V3" />
    <trace from={`.${c} > .pin2`} to="net.GND" />
    {["A0", "A1", "A2"].map((a, i) => <trace key={a} from={`.${u} > .${a}`} to={(addr >> i) & 1 ? "net.V3V3" : "net.GND"} />)}
  </>
)

// ---- ADS1115 ADC (rot 90) + 100 nF supply cap; wiper filter caps (100 nF to GND at the ADC input) --------------------
export const Adc = ({ u, c, x, y, addr, inputs }: { u: string; c: string; x: number; y: number; addr: "GND" | "VDD" | "SCL"; inputs: { ain: string; from: string; cf: string; cfx: number }[] }) => (
  <>
    <ADS1115IDGSR name={u} pcbX={x} pcbY={y} pcbRotation={90} />
    <C100n name={c} pcbX={x} pcbY={y - 3.6} />
    <trace from={`.${u} > .VDD`} to="net.V3V3" />
    <trace from={`.${u} > .GND`} to="net.GND" />
    <trace from={`.${c} > .pin1`} to="net.V3V3" />
    <trace from={`.${c} > .pin2`} to="net.GND" />
    <trace from={`.${u} > .ADDR`} to={addr === "GND" ? "net.GND" : addr === "VDD" ? "net.V3V3" : `.${u} > .SCL`} />
    {inputs.map((i) => (
      <React.Fragment key={i.ain}>
        <C100n name={i.cf} pcbX={x + i.cfx} pcbY={y - 2.4} pcbRotation={90} />
        <trace from={i.from} to={`.${u} > .${i.ain}`} />
        <trace from={`.${i.cf} > .pin2`} to={`.${u} > .${i.ain}`} />
        <trace from={`.${i.cf} > .pin1`} to="net.GND" />
      </React.Fragment>
    ))}
  </>
)

// ---- a zone: two strips -> one expander (+ one ADC between their faders) --------------------------------------------
// expander pin per signal, in STRIP_SIGNALS order. West strip = left of the expander, east strip = right of it.
export const WEST_PINS = ["GPA6", "GPA5", "GPA4", "GPA3", "GPA2"]
export const EAST_PINS = ["GPB4", "GPB3", "GPB2", "GPB1", "GPB0"]
export const PairZone = ({ a, b, u, c, ix, iy, addr, adc }: {
  a: number; b: number; u: string; c: string; ix: number; iy: number; addr: number
  adc: { u: string; c: string; addr: "GND" | "VDD" | "SCL"; cf: [string, string] }
}) => (
  <>
    <Strip n={a} x={CH_X[a - 1]} />
    <Strip n={b} x={CH_X[b - 1]} />
    <Iox u={u} c={c} x={ix} y={iy} addr={addr} />
    {STRIP_SIGNALS.map(([sig, p], i) => <trace key={`a${sig}`} name={`CH${a}_${sig}`} from={stripPin(a, p)} to={`.${u} > .${WEST_PINS[i]}`} />)}
    {STRIP_SIGNALS.map(([sig, p], i) => <trace key={`b${sig}`} name={`CH${b}_${sig}`} from={stripPin(b, p)} to={`.${u} > .${EAST_PINS[i]}`} />)}
    <Adc u={adc.u} c={adc.c} x={(CH_X[a - 1] + CH_X[b - 1]) / 2} y={-11} addr={adc.addr}
      inputs={[
        { ain: "AIN2", from: `.CH${a} .FD${a} .pin2`, cf: adc.cf[0], cfx: -4.6 },
        { ain: "AIN1", from: `.CH${b} .FD${b} .pin2`, cf: adc.cf[1], cfx: 4.6 },
      ]} />
    <trace from={`.${adc.u} > .SDA`} to={`.${u} > .SDA`} />
    <trace from={`.${adc.u} > .SCL`} to={`.${u} > .SCK`} />
  </>
)

// ---- IO_RIGHT: strip 5 + TRANSPORT (5) + NAV (3) keys -> IOX3; fader 5 -> ADC3 -------------------------------------
export const Keys = ({ name, prefix, keys }: { name: string; prefix: string; keys: typeof TRANSPORT }) => (
  <>
    <group name={name} pcbX={0} pcbY={0}>
      {keys.map((t, i) => (
        <React.Fragment key={t.net}>
          <TallButton name={`${prefix}${i + 1}`} pcbX={t.x} pcbY={t.y} />
          <silkscreentext text={t.label} pcbX={t.x} pcbY={t.y - 4.4} fontSize={1} />
        </React.Fragment>
      ))}
    </group>
    {keys.map((_, i) => <trace key={i} from={`.${name} .${prefix}${i + 1} .pin3`} to="net.GND" />)}
  </>
)
export const RIGHT_LINES: [string, string, string][] = [
  ["SOLO5", ".CH5 .SWS5 .pin1", "GPA6"], ["MUTE5", ".CH5 .SWM5 .pin1", "GPA5"], ["ENC5_B", ".CH5 .ENC5 .pin3", "GPA4"],
  ["ENC5_A", ".CH5 .ENC5 .pin1", "GPA3"], ["ENC5_SW", ".CH5 .ENC5 .pin4", "GPA2"], ["BANK_L", ".NAV .SWN1 .pin1", "GPA0"],
  ["SHIFT", ".TRANSPORT .SWT5 .pin1", "GPB0"], ["PLAY", ".TRANSPORT .SWT4 .pin1", "GPB1"], ["STOP", ".TRANSPORT .SWT3 .pin1", "GPB2"],
  ["REC", ".TRANSPORT .SWT2 .pin1", "GPB3"], ["LOOP", ".TRANSPORT .SWT1 .pin1", "GPB4"], ["MODE", ".NAV .SWN3 .pin1", "GPB5"],
  ["BANK_R", ".NAV .SWN2 .pin1", "GPB6"],
]
export const RightZone = () => (
  <>
    <Strip n={5} x={CH_X[4]} />
    <Keys name="TRANSPORT" prefix="SWT" keys={TRANSPORT} />
    <Keys name="NAV" prefix="SWN" keys={NAV} />
    <Iox u="U10" c="C33" x={43} y={20} addr={2} />
    {RIGHT_LINES.map(([sig, from, pin]) => <trace key={sig} name={sig} from={from} to={`.U10 > .${pin}`} />)}
    <Adc u="U11" c="C34" x={43} y={8} addr="SCL" inputs={[{ ain: "AIN2", from: ".CH5 .FD5 .pin2", cf: "CF5", cfx: -4.6 }]} />
    <trace from=".U11 > .SDA" to=".U10 > .SDA" />
    <trace from=".U11 > .SCL" to=".U10 > .SCK" />
  </>
)

// 4-layer stack: inner1 = GND plane, inner2 = 3V3 plane (every through-hole pin passes through both)
export const Planes = () => (
  <>
    <net name="GND" isGroundNet nominalTraceWidth="0.3mm" />
    <net name="V3V3" isPowerNet nominalTraceWidth="0.3mm" />
    <copperpour connectsTo="net.GND" layer="inner1" clearance="0.3mm" unbroken />
    <copperpour connectsTo="net.V3V3" layer="inner2" clearance="0.3mm" unbroken />
  </>
)

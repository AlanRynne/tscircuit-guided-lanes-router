// Problem 3 with phases: 0-3 = strips 1-4 (one bus each), 4 = IO_RIGHT (strip 5, TRANSPORT, NAV buses), 5 = wipers,
// filter caps, I2C, display block, BANK_L (tscircuit's default router on top + bottom only), 7 = GND / 3V3 planes (no-op).
import React from "react"
import { MCP23017T_E_SS } from "./imports/MCP23017T_E_SS/MCP23017T_E_SS"
import { CC0603KRX7R9BB104 as C100n } from "./imports/CC0603KRX7R9BB104/CC0603KRX7R9BB104"
import { ADS1115IDGSR } from "./imports/ADS1115IDGSR/ADS1115IDGSR"
import { A_2_1825910_7 as TallButton } from "./imports/A_2_1825910_7/A_2_1825910_7"
import { XY_FPC_0_5_FB_40P } from "./imports/XY_FPC_0_5_FB_40P/XY_FPC_0_5_FB_40P"
import { PCA9554APW_118 } from "./imports/PCA9554APW_118/PCA9554APW_118"
import { A_0603WAF1002T5E as R10k } from "./imports/A_0603WAF1002T5E/A_0603WAF1002T5E"
import { CH_X, OUTLINE, TRANSPORT, NAV } from "./mech"
import { STRIP_SIGNALS, stripPin, WEST_PINS, EAST_PINS, RIGHT_LINES } from "./blocks/problem"
import { DISP_XY } from "./blocks/disp"
import { StripP, PlanesP } from "./p1"
import { twoLayerDefault } from "./twolayer"

const MISC = 5, PL = 7
const Iox = ({ u, c, x, y, addr }: { u: string; c: string; x: number; y: number; addr: number }) => (
  <>
    <MCP23017T_E_SS name={u} pcbX={x} pcbY={y} pcbRotation={90} />
    <C100n name={c} pcbX={x} pcbY={y + 7} />
    <trace from={`.${u} > .VDD`} to="net.V3V3" routingPhaseIndex={PL} />
    <trace from={`.${u} > .VSS`} to="net.GND" routingPhaseIndex={PL} />
    <trace from={`.${c} > .pin1`} to="net.V3V3" routingPhaseIndex={PL} />
    <trace from={`.${c} > .pin2`} to="net.GND" routingPhaseIndex={PL} />
    {["A0", "A1", "A2"].map((a, i) => <trace key={a} from={`.${u} > .${a}`} to={(addr >> i) & 1 ? "net.V3V3" : "net.GND"} routingPhaseIndex={PL} />)}
  </>
)
const Adc = ({ u, c, x, y, addr, i2c, inputs }: { u: string; c: string; x: number; y: number; addr: string; i2c: string; inputs: { ain: string; from: string; cf: string; cfx: number }[] }) => (
  <>
    <ADS1115IDGSR name={u} pcbX={x} pcbY={y} pcbRotation={90} />
    <C100n name={c} pcbX={x} pcbY={y - 3.6} />
    <trace from={`.${u} > .VDD`} to="net.V3V3" routingPhaseIndex={PL} />
    <trace from={`.${u} > .GND`} to="net.GND" routingPhaseIndex={PL} />
    <trace from={`.${c} > .pin1`} to="net.V3V3" routingPhaseIndex={PL} />
    <trace from={`.${c} > .pin2`} to="net.GND" routingPhaseIndex={PL} />
    {addr === "SCL" ? <trace from={`.${u} > .ADDR`} to={`.${u} > .SCL`} routingPhaseIndex={MISC} />
      : <trace from={`.${u} > .ADDR`} to={addr === "GND" ? "net.GND" : "net.V3V3"} routingPhaseIndex={PL} />}
    {inputs.map((i) => (
      <React.Fragment key={i.ain}>
        <C100n name={i.cf} pcbX={x + i.cfx} pcbY={y - 2.4} pcbRotation={90} />
        <trace from={i.from} to={`.${u} > .${i.ain}`} routingPhaseIndex={MISC} />
        <trace from={`.${i.cf} > .pin2`} to={`.${u} > .${i.ain}`} routingPhaseIndex={MISC} />
        <trace from={`.${i.cf} > .pin1`} to="net.GND" routingPhaseIndex={PL} />
      </React.Fragment>
    ))}
    <trace from={`.${u} > .SDA`} to={`.${i2c} > .SDA`} routingPhaseIndex={MISC} />
    <trace from={`.${u} > .SCL`} to={`.${i2c} > .SCK`} routingPhaseIndex={MISC} />
  </>
)
const strip = (n: number, u: string, pins: string[], phase: number) => (
  <>
    <StripP n={n} x={CH_X[n - 1]} plane={PL} />
    {STRIP_SIGNALS.map(([sig, p], i) => <trace key={sig} name={`CH${n}_${sig}`} from={stripPin(n, p)} to={`.${u} > .${pins[i]}`} routingPhaseIndex={phase} />)}
    <bus name={`CTRL${n}`} routingPhaseIndex={phase} pcbTraceWidth="0.2mm" connections={STRIP_SIGNALS.map(([s]) => `CH${n}_${s}`)} />
  </>
)
const PairZone = ({ a, b, u, c, ix, iy, addr, adc }: { a: number; b: number; u: string; c: string; ix: number; iy: number; addr: number; adc: { u: string; c: string; addr: string; cf: [string, string] } }) => (
  <>
    {strip(a, u, WEST_PINS, a - 1)}
    {strip(b, u, EAST_PINS, b - 1)}
    <Iox u={u} c={c} x={ix} y={iy} addr={addr} />
    <Adc u={adc.u} c={adc.c} x={(CH_X[a - 1] + CH_X[b - 1]) / 2} y={-11} addr={adc.addr} i2c={u}
      inputs={[{ ain: "AIN2", from: `.CH${a} .FD${a} .pin2`, cf: adc.cf[0], cfx: -4.6 }, { ain: "AIN1", from: `.CH${b} .FD${b} .pin2`, cf: adc.cf[1], cfx: 4.6 }]} />
  </>
)
const Keys = ({ name, prefix, keys }: { name: string; prefix: string; keys: typeof TRANSPORT }) => (
  <>
    <group name={name} pcbX={0} pcbY={0}>
      {keys.map((t, i) => <TallButton key={t.net} name={`${prefix}${i + 1}`} pcbX={t.x} pcbY={t.y} />)}
    </group>
    {keys.map((_, i) => <trace key={i} from={`.${name} .${prefix}${i + 1} .pin3`} to="net.GND" routingPhaseIndex={PL} />)}
  </>
)
export const RIGHT_BUSES: Record<string, string[]> = {
  CTRL5: ["ENC5_SW", "ENC5_B", "ENC5_A", "SOLO5", "MUTE5"],
  TP_BUS: ["SHIFT", "PLAY", "STOP", "REC", "LOOP"],
  NAV_BUS: ["MODE", "BANK_R"],
}
const RightZone = () => (
  <>
    <StripP n={5} x={CH_X[4]} plane={PL} />
    <Keys name="TRANSPORT" prefix="SWT" keys={TRANSPORT} />
    <Keys name="NAV" prefix="SWN" keys={NAV} />
    <Iox u="U10" c="C33" x={43} y={20} addr={2} />
    {RIGHT_LINES.map(([sig, from, pin]) => <trace key={sig} name={sig} from={from} to={`.U10 > .${pin}`} routingPhaseIndex={sig === "BANK_L" ? MISC : 4} />)}
    {Object.entries(RIGHT_BUSES).map(([b, c]) => <bus key={b} name={b} routingPhaseIndex={4} pcbTraceWidth="0.2mm" connections={c} />)}
    <Adc u="U11" c="C34" x={43} y={8} addr="SCL" i2c="U10" inputs={[{ ain: "AIN2", from: ".CH5 .FD5 .pin2", cf: "CF5", cfx: -4.6 }]} />
  </>
)
const Disp = () => (
  <group name="DISP" pcbX={DISP_XY[0]} pcbY={DISP_XY[1]}>
    <XY_FPC_0_5_FB_40P name="J2" pcbX={0} pcbY={0} pcbRotation={90} />
    <PCA9554APW_118 name="U4" pcbX={-9.0} pcbY={-5.15} pcbRotation={90} />
    <C100n name="C26" pcbX={-11.0} pcbY={-9.3} />
    <R10k name="R27" pcbX={-12.3} pcbY={0.6} pcbRotation={90} />
    <R10k name="R26" pcbX={-8.4} pcbY={2.4} />
    {[[".C26 > .pin1", ".U4 > .VDD"], [".U4 > .A0", ".U4 > .VDD"], [".U4 > .A1", ".U4 > .VDD"], [".U4 > .A2", ".U4 > .VDD"], [".U4 > .IO0", ".J2 > .pin6"], [".U4 > .IO1", ".J2 > .pin9"],
      [".U4 > .IO2", ".J2 > .pin10"], [".U4 > .IO3", ".J2 > .pin11"], [".R26 > .pin1", ".U4 > .IO3"], [".R27 > .pin1", ".U4 > .IO4"]].map(([f, t]) => <trace key={f + t} from={f} to={t} routingPhaseIndex={MISC} />)}
  </group>
)
export const P3_LINES = [1, 2, 3, 4].flatMap((n) => STRIP_SIGNALS.map(([s]) => `CH${n}_${s}`)).concat(RIGHT_LINES.map(([s]) => s))
export const p3Board = (lanes: React.ReactNode, routingDisabled = false) => (
  <board outline={OUTLINE} layers={4} solderMaskColor="black" silkscreenColor="white" routingDisabled={routingDisabled}>
    {lanes}
    <autoroutingphase name="misc" phaseIndex={MISC} algorithmFn={twoLayerDefault as any} />
    <PlanesP phase={PL} />
    <PairZone a={1} b={2} u="U2" c="C5" ix={CH_X[0] + 3.07} iy={44} addr={0} adc={{ u: "U3", c: "C7", addr: "GND", cf: ["CF1", "CF2"] }} />
    <PairZone a={3} b={4} u="U8" c="C31" ix={CH_X[2] - 1.5} iy={42} addr={1} adc={{ u: "U9", c: "C32", addr: "VDD", cf: ["CF3", "CF4"] }} />
    <RightZone />
    <Disp />
  </board>
)
export default () => p3Board(null, true)

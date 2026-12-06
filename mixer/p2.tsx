// Problem 2 with phases: 0 = strip 1's 5 lines -> U2 west, 1 = strip 2's -> U2 east, 2 = wipers, filter caps, I2C (default router), 3 = planes (no-op).
import React from "react"
import { MCP23017T_E_SS } from "./imports/MCP23017T_E_SS/MCP23017T_E_SS"
import { CC0603KRX7R9BB104 as C100n } from "./imports/CC0603KRX7R9BB104/CC0603KRX7R9BB104"
import { ADS1115IDGSR } from "./imports/ADS1115IDGSR/ADS1115IDGSR"
import { CH_X } from "./mech"
import { STRIP_SIGNALS, stripPin, WEST_PINS, EAST_PINS } from "./blocks/problem"
import { StripP, PlanesP } from "./p1"

const PL = 3
export const P2_LINES = [1, 2].flatMap((n) => STRIP_SIGNALS.map(([s]) => `CH${n}_${s}`))
const u = "U2", c = "C5", ix = -61.28 + 3.07, iy = 44
const adc = { u: "U3", c: "C7", x: (CH_X[0] + CH_X[1]) / 2, y: -11 }
const inputs = [
  { ain: "AIN2", from: `.CH1 .FD1 .pin2`, cf: "CF1", cfx: -4.6 },
  { ain: "AIN1", from: `.CH2 .FD2 .pin2`, cf: "CF2", cfx: 4.6 },
]
export const p2Board = (lanes: React.ReactNode) => (
  <board outline={[{ x: -76, y: -84 }, { x: -28, y: -84 }, { x: -28, y: 58 }, { x: -76, y: 58 }]} layers={4} solderMaskColor="black" silkscreenColor="white">
    {lanes}
    <autoroutingphase name="misc" phaseIndex={2} />
    <PlanesP phase={PL} />
    <StripP n={1} x={CH_X[0]} plane={PL} />
    <StripP n={2} x={CH_X[1]} plane={PL} />
    <MCP23017T_E_SS name={u} pcbX={ix} pcbY={iy} pcbRotation={90} />
    <C100n name={c} pcbX={ix} pcbY={iy + 7} />
    <trace from={`.${u} > .VDD`} to="net.V3V3" routingPhaseIndex={PL} />
    <trace from={`.${u} > .VSS`} to="net.GND" routingPhaseIndex={PL} />
    <trace from={`.${c} > .pin1`} to="net.V3V3" routingPhaseIndex={PL} />
    <trace from={`.${c} > .pin2`} to="net.GND" routingPhaseIndex={PL} />
    {["A0", "A1", "A2"].map((a) => <trace key={a} from={`.${u} > .${a}`} to="net.GND" routingPhaseIndex={PL} />)}
    <ADS1115IDGSR name={adc.u} pcbX={adc.x} pcbY={adc.y} pcbRotation={90} />
    <C100n name={adc.c} pcbX={adc.x} pcbY={adc.y - 3.6} />
    <trace from={`.${adc.u} > .VDD`} to="net.V3V3" routingPhaseIndex={PL} />
    <trace from={`.${adc.u} > .GND`} to="net.GND" routingPhaseIndex={PL} />
    <trace from={`.${adc.c} > .pin1`} to="net.V3V3" routingPhaseIndex={PL} />
    <trace from={`.${adc.c} > .pin2`} to="net.GND" routingPhaseIndex={PL} />
    <trace from={`.${adc.u} > .ADDR`} to="net.GND" routingPhaseIndex={PL} />
    {inputs.map((i) => (
      <React.Fragment key={i.ain}>
        <C100n name={i.cf} pcbX={adc.x + i.cfx} pcbY={adc.y - 2.4} pcbRotation={90} />
        <trace from={i.from} to={`.${adc.u} > .${i.ain}`} routingPhaseIndex={2} />
        <trace from={`.${i.cf} > .pin2`} to={`.${adc.u} > .${i.ain}`} routingPhaseIndex={2} />
        <trace from={`.${i.cf} > .pin1`} to="net.GND" routingPhaseIndex={PL} />
      </React.Fragment>
    ))}
    <trace from={`.${adc.u} > .SDA`} to={`.${u} > .SDA`} routingPhaseIndex={2} />
    <trace from={`.${adc.u} > .SCL`} to={`.${u} > .SCK`} routingPhaseIndex={2} />
    {STRIP_SIGNALS.map(([sig, p], i) => <trace key={`a${sig}`} name={`CH1_${sig}`} from={stripPin(1, p)} to={`.${u} > .${WEST_PINS[i]}`} routingPhaseIndex={0} />)}
    {STRIP_SIGNALS.map(([sig, p], i) => <trace key={`b${sig}`} name={`CH2_${sig}`} from={stripPin(2, p)} to={`.${u} > .${EAST_PINS[i]}`} routingPhaseIndex={1} />)}
    <bus name="CTRL1" routingPhaseIndex={0} pcbTraceWidth="0.2mm" connections={STRIP_SIGNALS.map(([s]) => `CH1_${s}`)} />
    <bus name="CTRL2" routingPhaseIndex={1} pcbTraceWidth="0.2mm" connections={STRIP_SIGNALS.map(([s]) => `CH2_${s}`)} />
  </board>
)
export default () => p2Board(null)

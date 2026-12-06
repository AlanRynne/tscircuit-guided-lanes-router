// IO_RIGHT v2: strip 5 + TRANSPORT + NAV keys -> IOX3 (0x22), fader 5 -> ADC3 (0x4B, ADDR strapped to SCL).
//
// Strip 5 is a one-off: IOX3 sits beside it (it also takes the 8 keys), so instead of the saved strip module its
// lines are routed together with the keys' in one KRT phase. That run (krt={true}, about 6 min) was saved once to
// saved/io-right-krt.json (a one-time copy: tsci saves no paths for custom routers) and the phase loads it: fixed copper.
// IOX3 map (unchanged from v0.11): left column -> strip 5 and BANK <; right column -> TRANSPORT (lowest pin = furthest
// key) and, above them, MODE / BANK >.
import React from "react"
import { createKiCadRoutingToolsAutorouter } from "@tscircuit/krt-wasm"
import { MCP23017T_E_SS } from "../imports/MCP23017T_E_SS/MCP23017T_E_SS"
import { CC0603KRX7R9BB104 as C100n } from "../imports/CC0603KRX7R9BB104/CC0603KRX7R9BB104"
import { ADS1115IDGSR } from "../imports/ADS1115IDGSR/ADS1115IDGSR"
import { A_2_1825910_7 as TallButton } from "../imports/A_2_1825910_7/A_2_1825910_7"
import { CH_X, TRANSPORT, NAV } from "../mech"
import { StripPlain } from "./stripkrt2"
import { PlaneCap } from "./zones2"
import saved from "../saved/io-right-krt.json"

const N = 5
export const IOX3 = { u: "U10", c: "C33", x: 43, y: 20, addr: 2 }
export const ADC3 = { u: "U11", c: "C34", cf: "CF5", x: 43, y: 8, ain: "AIN2" }
// [signal, from, IOX3 pin]
export const IOX3_LINES: [string, string, string][] = [
  ["SOLO5", `.CH${N} .SWS${N} .pin1`, "GPA6"], ["MUTE5", `.CH${N} .SWM${N} .pin1`, "GPA5"],
  ["ENC5_B", `.CH${N} .ENC${N} .pin3`, "GPA4"], ["ENC5_A", `.CH${N} .ENC${N} .pin1`, "GPA3"], ["ENC5_SW", `.CH${N} .ENC${N} .pin4`, "GPA2"],
  ["T_BANK_L", ".NAV .SWN1 .pin1", "GPA0"],
  ["T_SHIFT", ".TRANSPORT .SWT5 .pin1", "GPB0"], ["T_PLAY", ".TRANSPORT .SWT4 .pin1", "GPB1"], ["T_STOP", ".TRANSPORT .SWT3 .pin1", "GPB2"],
  ["T_REC", ".TRANSPORT .SWT2 .pin1", "GPB3"], ["T_LOOP", ".TRANSPORT .SWT1 .pin1", "GPB4"],
  ["T_MODE", ".NAV .SWN3 .pin1", "GPB5"], ["T_BANK_R", ".NAV .SWN2 .pin1", "GPB6"],
]
export const KRT_RIGHT = { gridStep: 0.05, clearance: 0.15, maxIterations: 4_000_000, viaCost: 500, turnCost: 4, layerCosts: [1, 50, 50, 20], busAttractionRadius: 1.5, busAttractionBonus: 5000 }

// a key column; each key's common (pin 3) goes to GND (routed by the GND pass: KRT ignores fixed vias)
const Keys = ({ name, prefix, keys }: { name: string; prefix: string; keys: typeof TRANSPORT }) => (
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

export const IoRight2 = ({ krt = false, phase = 0 }: { krt?: boolean; phase?: number }) => {
  const U = `.${IOX3.u}`
  const A = `.${ADC3.u}`
  return (
    <group name="IO_RIGHT" pcbX={0} pcbY={0}>
      <StripPlain n={N} x={CH_X[N - 1]} pinVias={false} />{/* KRT ignores fixed vias: the GND pass routes these */}
      <Keys name="TRANSPORT" prefix="SWT" keys={TRANSPORT} />
      <Keys name="NAV" prefix="SWN" keys={NAV} />

      {/* IOX3 + cap. Lines reach both its columns from every side, so VDD / VSS (address 2: A1 high) drop to the planes
          through vias under the chip body. In the chip's rot-90 frame: local x = board dy,
          local y = -(board dx). */}
      <MCP23017T_E_SS name={IOX3.u} pcbX={IOX3.x} pcbY={IOX3.y} pcbRotation={90} />
      <PlaneCap name={IOX3.c} x={IOX3.x} y={IOX3.y + 7} />
      <trace from={`${U} > .VDD`} to="net.V3V3" thickness={0.25} pcbPath={[{ x: 0.98, y: -1.6, via: true, fromLayer: "top", toLayer: "bottom" }]} />
      <trace from={`${U} > .VSS`} to="net.GND" thickness={0.25} pcbPath={[{ x: 2.0, y: -1.6, via: true, fromLayer: "top", toLayer: "bottom" }]} />
      {/* the address straps go straight OUT of the left column instead (BANK < runs down its inside), to staggered vias
          above strip 5's lines */}
      <trace from={`${U} > .A0`} to="net.GND" thickness={0.25} pcbPath={[{ x: 4.23, y: 5.3, via: true, fromLayer: "top", toLayer: "bottom" }]} />
      <trace from={`${U} > .A1`} to="net.V3V3" thickness={0.2} pcbPath={[{ x: 3.57, y: 6.1, via: true, fromLayer: "top", toLayer: "bottom" }]} />
      <trace from={`${U} > .A2`} to="net.GND" thickness={0.25} pcbPath={[{ x: 2.93, y: 5.3, via: true, fromLayer: "top", toLayer: "bottom" }]} />

      {/* ADC3: supply + GND through vias under the body (as in the other zones); ADDR -> SCL (0x4B) */}
      <ADS1115IDGSR name={ADC3.u} pcbX={ADC3.x} pcbY={ADC3.y} pcbRotation={90} />
      <PlaneCap name={ADC3.c} x={ADC3.x} y={ADC3.y - 3.6} />
      <trace from={`${A} > .VDD`} to="net.V3V3" thickness={0.25} pcbPath={[{ x: 0.4, y: 0.6, via: true, fromLayer: "top", toLayer: "bottom" }]} />
      <trace from={`${A} > .GND`} to="net.GND" thickness={0.25} pcbPath={[{ x: 0, y: -0.5, via: true, fromLayer: "top", toLayer: "bottom" }]} />
      <C100n name={ADC3.cf} pcbX={ADC3.x - 4.6} pcbY={ADC3.y - 2.4} pcbRotation={90} />
      <trace from={`.${ADC3.cf} > .pin1`} to="net.GND" thickness={0.3} pcbPath={[{ x: -1.8, y: 0, via: true, fromLayer: "top", toLayer: "bottom" }]} />

      {/* every IO_RIGHT signal line, routed together */}
      {IOX3_LINES.map(([sig, from, pin]) => <trace key={sig} name={sig} from={from} to={`${U} > .${pin}`} thickness={0.2} />)}
      <trace name="FADER5" from={`.CH${N} .FD${N} .pin2`} to={`${A} > .${ADC3.ain}`} thickness={0.2} />
      <trace name="CF5" from={`.${ADC3.cf} > .pin2`} to={`${A} > .${ADC3.ain}`} thickness={0.2} />
      {/* ADDR -> SCL: fixed, round the chip's bottom end (in the chip's rot-90 frame: local x = board dy,
          local y = -(board dx)), leaving the space under the body for the I2C pair's vias */}
      <trace name="ADC3_ADDR" from={`${A} > .ADDR`} to={`${A} > .SCL`} thickness={0.2}
        pcbPath={[{ x: -1, y: -2.9 }, { x: -1.9, y: -2.9 }, { x: -1.9, y: 2.9 }, { x: -1, y: 2.9 }]} />
      {/* ADC3's I2C is not linked to IOX3 here: IOX3's I2C pins are fenced in by the NAV and TRANSPORT lines, and
          the space under both chips holds their supply vias. Both chips join the board-level I2C bus instead. */}
      <bus name="S5" connections={IOX3_LINES.slice(0, 5).map(([s]) => s)} pcbTraceWidth="0.2mm" />
      <bus name="TR" connections={IOX3_LINES.slice(6, 11).map(([s]) => s)} pcbTraceWidth="0.2mm" />
      {krt ? (
        <autoroutingphase name="IO_RIGHT_KRT" phaseIndex={phase}
          connections={[...IOX3_LINES.map(([, , pin]) => `${IOX3.u}.${pin}`), `${ADC3.u}.${ADC3.ain}`]}
          autorouter={{ algorithmFn: createKiCadRoutingToolsAutorouter(KRT_RIGHT) }} />
      ) : (
        <autoroutingphase name="IO_RIGHT_LINES" phaseIndex={phase} pcbTracePaths={saved as any}
          connections={[...IOX3_LINES.map(([, , pin]) => `${IOX3.u}.${pin}`), `${ADC3.u}.${ADC3.ain}`]} />
      )}
    </group>
  )
}

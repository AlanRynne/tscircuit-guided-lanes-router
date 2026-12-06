// IO zones v2: saved-KRT strip modules + bus_lanes into the expander + an ADC between the zone's two faders.
//
//   strips:   StripKrt2 (blocks/stripkrt2.tsx) - fixed copper; 5 control lanes gathered on each strip's LEFT and
//             ending at its top edge (y 30); the wiper leaves sideways at the fader's top, toward the ADC.
//   expander: MCP23017 at rot 90, 3.07 mm right of the zone's west strip, above the strips (y 44).
//             WEST strip (left of the expander): its bundle rises west of the left column and turns east, so its
//               east-most lane (SW) takes the lowest pin.
//             EAST strip (right of it): its bundle rises east of the right column and turns west, so its west-most
//               lane (MUTE) takes the lowest pin.
//             one bus_lanes phase per strip; nothing crosses.
//   ADC:      ADS1115 in the gap between the two faders, just below the keys; wipers come in sideways, each through
//             a 100 nF filter cap at the ADC end. Its I2C goes up the gap between the strips to the expander.
// The zone is a plain <group>, not a subcircuit: a subcircuit routes only inside the box of its own copper, which
// leaves the outermost lane no room. Its bus phases still run on their own; the planes are the board's.
// Signal names: firmware reads IOX<k>_GP<pin> per the WEST / EAST tables.
import React from "react"
import { MCP23017T_E_SS } from "../imports/MCP23017T_E_SS/MCP23017T_E_SS"
import { CC0603KRX7R9BB104 as C100n } from "../imports/CC0603KRX7R9BB104/CC0603KRX7R9BB104"
import { ADS1115IDGSR } from "../imports/ADS1115IDGSR/ADS1115IDGSR"
import { StripKrt2, stripLines, stripWiper } from "./stripkrt2"

// lane order (innermost first): SW, B, A, SOLO, MUTE
export const WEST = ["GPA6", "GPA5", "GPA4", "GPA3", "GPA2"]
export const EAST = ["GPB4", "GPB3", "GPB2", "GPB1", "GPB0"]

export type Zone2 = {
  name: string
  strips: { n: number; x: number; side: "WEST" | "EAST"; wiper: "L" | "R" }[]
  iox: { name: string; u: string; c: string; x: number; y: number; addr: number }
  adc: { name: string; u: string; c: string; x: number; y: number; addr: "GND" | "VDD" | "SDA" | "SCL"; ain: [string, number, string][] } // [AIN, strip, filter cap]
  phaseBase?: number // first routing-phase index of this zone (2 strip phases + 1 I2C phase follow)
  i2cLayer?: "top" | "bottom" // the zone I2C bus's layer (default bottom)
  stitch?: [number, number][] // GND stitching vias owned by the zone (also widen its routing bounds past the outer lanes)
}

// a 0603 cap whose two pads each drop to a plane through their own via, just outboard of the pad
export const PlaneCap = ({ name, x, y, rot = 0 }: { name: string; x: number; y: number; rot?: number }) => {
  const d = rot === 90 ? { x: 0, y: 1.8 } : { x: 1.8, y: 0 }
  return (
    <>
      <C100n name={name} pcbX={x} pcbY={y} pcbRotation={rot} />
      <trace from={`.${name} > .pin1`} to="net.V3V3" thickness={0.3} pcbPath={[{ x: -d.x, y: -d.y, via: true, fromLayer: "top", toLayer: "bottom" }]} />
      <trace from={`.${name} > .pin2`} to="net.GND" thickness={0.3} pcbPath={[{ x: d.x, y: d.y, via: true, fromLayer: "top", toLayer: "bottom" }]} />
    </>
  )
}

export const IoZone2 = ({ z }: { z: Zone2 }) => {
  const U = `.${z.iox.u}`
  const A = `.${z.adc.u}`
  const lanes = z.strips.map((s, k) => {
    const pins = s.side === "WEST" ? WEST : EAST
    return { ...s, k, pins, lines: stripLines(s.n).map((l, i) => ({ ...l, name: `${z.iox.name}_${pins[i]}`, to: `${U} > .${pins[i]}` })) }
  })
  return (
    <group name={z.name} pcbX={0} pcbY={0}>
      {z.strips.map((s) => <StripKrt2 key={s.n} n={s.n} x={s.x} wiper={s.wiper} />)}
      {(z.stitch ?? []).map(([x, y]) => <via key={`${x},${y}`} pcbX={x} pcbY={y} holeDiameter="0.4mm" outerDiameter="0.8mm" connectsTo="net.GND" />)}

      {/* expander + its cap; supply pins and address straps to the planes */}
      <MCP23017T_E_SS name={z.iox.u} pcbX={z.iox.x} pcbY={z.iox.y} pcbRotation={90} />
      <PlaneCap name={z.iox.c} x={z.iox.x} y={z.iox.y + 7} />
      {/* VDD / VSS (right column, just above the GPB pins) drop to the planes through vias just outside the column,
          above the east strip's bundle and clear of the I2C pair: each runs straight out from its pin, the two vias
          staggered (a diagonal exit clips the neighbouring pads). The power router otherwise puts them under the chip,
          where it treats them as top-to-plane only and lands them on the bottom-layer I2C (tsci bug).
          pcbPath is in the chip's rot-90 frame: local x = board dy, local y = -(board dx). */}
      <trace from={`${U} > .VDD`} to="net.V3V3" thickness={0.3} pcbPath={[{ x: 0.98, y: -5.3, via: true, fromLayer: "top", toLayer: "bottom" }]} />
      <trace from={`${U} > .VSS`} to="net.GND" thickness={0.3} pcbPath={[{ x: 1.62, y: -6.1, via: true, fromLayer: "top", toLayer: "bottom" }]} />
      {["A0", "A1", "A2"].map((a, i) => <trace key={a} from={`${U} > .${a}`} to={(z.iox.addr >> i) & 1 ? "net.V3V3" : "net.GND"} />)}

      {/* control lines: one bus_lanes phase per strip */}
      {lanes.map((s) => (
        <React.Fragment key={s.n}>
          {s.lines.map((l) => <trace key={l.name} name={l.name} from={l.port} to={l.to} thickness={0.2} />)}
          <bus name={`${z.name}_S${s.n}`} connections={s.lines.map((l) => l.name)} pcbTraceWidth="0.2mm" pcbAllowedLayers={["top"]} />
          <autoroutingphase name={`${z.name}_S${s.n}_LANES`} phaseIndex={(z.phaseBase ?? 0) + s.k} autorouter="bus_lanes" connections={s.pins.map((p) => `${z.iox.u}.${p}`)} />
        </React.Fragment>
      ))}

      {/* ADC between the faders, at rot 90: AIN2 is its top-left pin and AIN1 its top-right, so the west strip's wiper
          comes straight in at AIN2 and the east strip's at AIN1. Filter caps sit below and outboard of those pins (clear of the wipers coming in from above); supply cap below. */}
      <ADS1115IDGSR name={z.adc.u} pcbX={z.adc.x} pcbY={z.adc.y} pcbRotation={90} />
      <PlaneCap name={z.adc.c} x={z.adc.x} y={z.adc.y - 3.6} />
      <trace from={`${A} > .VDD`} to="net.V3V3" thickness={0.25} pcbPath={[{ x: 0.4, y: 0.6, via: true, fromLayer: "top", toLayer: "bottom" }]} />{/* under the body too */}
      {/* VDD (below), GND and the address strap drop to the planes through vias under the chip body (the filter-cap traces close
          off the pins' outer side). pcbPath is in the chip's rot-90 frame: local x = board dy, local y = -(board dx). */}
      <trace from={`${A} > .GND`} to="net.GND" thickness={0.25} pcbPath={[{ x: 0, y: -0.5, via: true, fromLayer: "top", toLayer: "bottom" }]} />
      {z.adc.addr === "GND" || z.adc.addr === "VDD"
        ? <trace from={`${A} > .ADDR`} to={z.adc.addr === "GND" ? "net.GND" : "net.V3V3"} thickness={0.25} pcbPath={[{ x: -1.1, y: -0.5, via: true, fromLayer: "top", toLayer: "bottom" }]} />
        : <trace from={`${A} > .ADDR`} to={`${A} > .${z.adc.addr}`} thickness={0.2} pcbStraightLine />}{/* straight across under the chip body: ADDR and SCL face each other */}
      {z.adc.ain.map(([ain, n, cf], i) => (
        <React.Fragment key={ain}>
          <C100n name={cf} pcbX={z.adc.x + (i === 0 ? -4.6 : 4.6)} pcbY={z.adc.y - 2.4} pcbRotation={90} />
          <trace from={stripWiper(n)} to={`${A} > .${ain}`} thickness={0.2} />
          <trace from={`.${cf} > .pin2`} to={`${A} > .${ain}`} thickness={0.2} />
          <trace from={`.${cf} > .pin1`} to="net.GND" thickness={0.3} pcbPath={[{ x: -1.8, y: 0, via: true, fromLayer: "top", toLayer: "bottom" }]} />
        </React.Fragment>
      ))}
      {/* zone I2C: ADC <-> expander */}
      {/* zone I2C (ADC <-> expander) as a 2-line bus: bottom layer under the strips, or top layer up the gap between
          the strips and under the expander's body to its I2C pins' inner ends */}
      <trace name={`${z.name}_SDA`} from={`${A} > .SDA`} to={`${U} > .SDA`} thickness={0.2} />
      <trace name={`${z.name}_SCL`} from={`${A} > .SCL`} to={`${U} > .SCK`} thickness={0.2} />
      <bus name={`${z.name}_I2C`} connections={[`${z.name}_SDA`, `${z.name}_SCL`]} pcbTraceWidth="0.2mm" pcbAllowedLayers={[z.i2cLayer ?? "bottom"]} />
      <autoroutingphase name={`${z.name}_I2C`} phaseIndex={(z.phaseBase ?? 0) + 2} autorouter="bus_lanes" connections={[`${z.adc.u}.SDA`, `${z.adc.u}.SCL`]} />
    </group>
  )
}

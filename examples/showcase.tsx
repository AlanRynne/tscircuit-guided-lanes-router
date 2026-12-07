import type { ReactElement } from "react"
import { GuidedBus, GuidedPair, type BundleConfig, type GuidedLanesAlgorithm } from "../src"
import { PadRow, Pads, noRouting, unusedPhase, type Fixture } from "./lib"

/**
 * MIXED-4L, the showcase board: a small mixed-signal MCU board on JLCPCB's 4-layer stackup
 * (`fabricatorPreset="jlcpcb_standard"`, inner1 a solid GND plane), with every Phase 4 feature on one board
 * the way a designer would use them together:
 *
 * - U1, a QFN-64 0.4 mm MCU, escaped by tscircuit's own `<fanout>`. Its QSPI bus (6 lines) runs from the
 *   fanout exits to a display's 0.5 mm FPC connector (J4) at the top edge, matched by delay (`match: "delay"`).
 *   The bus turns 90° into the connector, which leaves its inner lanes up to 5.6 mm short: more than the stubs
 *   can take, so a tuning zone (`tune: { at: "auto" }`) meanders them on the long straight.
 * - USB 2.0 from a micro-USB connector (J1) to the MCU's USB pins, also escaped by the fanout: a 90 Ω pair,
 *   its width solved from the stackup. The gap is set so the pair's pitch equals the connector's 0.65 mm pin
 *   pitch (90 Ω at 0.206 mm / 0.444 mm on top): see the note on USB below.
 * - An ADC (U3, TSSOP-16) whose four analog inputs come from a header (J3) wired G A A G A A G: GND guard
 *   lanes at the bus's edges and between every two inputs (`guardLanes`), stitched into the inner1 plane.
 * - 3V3 from the LDO (U5) as one 0.4 mm guided lane to the ADC, the regulator's output cap, the ADC's and
 *   the MCU's decoupling caps tapped onto it (`tree.mergeNets`), the net itself on a phase that routes nothing.
 * - Everything else (VBUS, the LDO's enable, the ADC's SPI, the SWD header, the crystal and its load caps,
 *   every GND pin's via into the plane) is in the guided phase but in no bundle, so tscircuit's default
 *   autorouter routes it around the lanes (`unguided: "pass"`).
 *
 * USB note: at the solved 90 Ω coupling (gap = width) the pair's pitch is about 0.4 mm, against the
 * connector's 0.65 mm. Each line then jogs in by about 0.12 mm, a 45° segment of 0.17 mm, under the 0.28 mm
 * minimum segment, and the pair is refused (SEGMENT_TOO_SHORT). USB-ETH-4L gets round it with 1 mm pads;
 * here the pair is loosely coupled at the connector's own pitch instead, which still solves to 90 Ω.
 */

/** Part positions (mm, board centre at 0, 0). */
const U1 = { x: -8, y: 6 }
const J1 = { x: -41, y: 6.325 }
const J4 = { x: 28, y: 23 }
const U3 = { x: 14, y: -16.775 }
const J3 = { x: 38, y: -16.775 }
const U5 = { x: -16, y: -20 }
const J2 = { x: -30, y: 20 }

/** U1 is a QFN-64 0.4 mm: pins 1–16 down the left side, 17–32 along the bottom, 33–48 up the right, 49–64 along the top. */
const QSPI = ["QSPI_IO3", "QSPI_IO2", "QSPI_IO1", "QSPI_IO0", "QSPI_CS", "QSPI_CLK"]
const QSPI_PINS = [38, 39, 40, 41, 42, 43]

/** U3, the ADC, a TSSOP-16 (0.65 mm): pins 1–8 down the left column, 9–16 up the right. */
const tssop16 = (name: string, x: number, y: number) => (
  <Pads
    name={name}
    x={x}
    y={y}
    pads={Array.from({ length: 16 }, (_, i) => (i < 8 ? { x: -2.9, y: (3.5 - i) * 0.65, w: 1.5, h: 0.4 } : { x: 2.9, y: (i - 8 - 3.5) * 0.65, w: 1.5, h: 0.4 }))}
  />
)
const ANALOG = ["AIN0", "AIN1", "AIN2", "AIN3"]
/** J3 pins 1–7 and U3 pins 9–15, bottom to top: ground between every two inputs. */
const ANALOG_ROW = ["G", "AIN0", "AIN1", "G", "AIN2", "AIN3", "G"]

const at = (x: number, y: number) => ({ x, y })

export const showcaseBundles: BundleConfig[] = [
  { bus: "QSPI", entry: "fanout", path: [at(-1, 7.2), at(J4.x + 0.5, 7.2), at(J4.x + 0.5, 20)], match: "delay", tune: { at: "auto" } },
  { pair: "USB", entry: "fanout", path: [at(-15, 6), at(-36, 6)] },
  { bus: "P3V3", path: [at(-13, -19.05), at(9, -19.05)], entry: "taps", maxUncoupled: "24mm", tree: { planner: "guides", mergeNets: true } },
  { bus: "ANALOG", path: [at(35, -16.775), at(19.5, -16.775)], guardLanes: { net: "GND", every: 2, stitch: "4mm" } },
]

const gnd = (pins: string[]) => pins.map((p) => <trace key={`gnd-${p}`} from={p} to="net.GND" routingPhaseIndex={1} />)

export const showcaseBoard = (phase: ReactElement, lanes: GuidedLanesAlgorithm = unusedPhase()) => (
  <board width="90mm" height="56mm" layers={4} fabricatorPreset="jlcpcb_standard">
    {phase}
    <autoroutingphase name="ground-guards" phaseIndex={2} algorithmFn={noRouting} />
    <autoroutingphase name="power-joins" phaseIndex={3} algorithmFn={noRouting} />
    <net name="GND" routingPhaseIndex={2} />
    <net name="V3V3" routingPhaseIndex={3} />
    <copperpour layer="inner1" connectsTo="net.GND" unbroken />
    <trace name="V3V3_MCU" from=".C4 > .pin1" to=".U1 > .pin18" routingPhaseIndex={1} />
    {[at(-41, -24), at(41, -24), at(-41, 24), at(41, 24)].map((p, i) => (
      <hole key={i} diameter="3.2mm" pcbX={p.x} pcbY={p.y} />
    ))}

    {/* MCU behind tscircuit's fanout */}
    <fanout name="FO" pcbX={U1.x} pcbY={U1.y} padding="2.5mm" busFanoutDirections={{ QSPI: "rightside_center" }}>
      <chip name="U1" footprint="qfn64_p0.4mm_pw0.2mm_pl0.6mm" />
    </fanout>

    {/* QSPI display on a 0.5 mm FPC */}
    <PadRow name="J4" n={12} pitch={0.5} padLength={1.2} padWidth={0.3} x={J4.x} y={J4.y} rotation={90} />
    {QSPI.map((n, i) => (
      <trace key={n} name={n} from={`.U1 > .pin${QSPI_PINS[i]}`} to={`.J4 > .pin${i + 3}`} routingPhaseIndex={1} />
    ))}
    <GuidedBus phase={lanes} name="QSPI" routingPhaseIndex={1} pcbTraceWidth="0.15mm" pcbTraceSpacing="0.5mm" maxLengthSkew="0.1mm" connections={QSPI} />
    {gnd([".J4 > .pin1", ".J4 > .pin12"])}

    {/* micro-USB: 1 VBUS, 2 D−, 3 D+, 4 ID, 5 GND */}
    <PadRow name="J1" n={5} pitch={0.65} padLength={1.35} padWidth={0.4} x={J1.x} y={J1.y} />
    <trace name="USB_DP" from=".J1 > .pin3" to=".U1 > .pin8" routingPhaseIndex={1} />
    <trace name="USB_DM" from=".J1 > .pin2" to=".U1 > .pin9" routingPhaseIndex={1} />
    <GuidedPair phase={lanes} name="USB" positiveConnection="USB_DP" negativeConnection="USB_DM" targetDifferentialImpedance="90±9ohm" pcbTraceGap="0.444mm" maxLengthSkew="0.15mm" maxUncoupledLength="5mm" />
    {gnd([".J1 > .pin5"])}

    {/* ADC with guarded analog inputs from J3 */}
    {tssop16("U3", U3.x, U3.y)}
    <PadRow name="J3" n={7} pitch={1.27} padLength={1.5} padWidth={0.6} x={J3.x} y={J3.y} />
    {ANALOG_ROW.map((s, i) =>
      s === "G"
        ? [
            <trace key={`gj${i}`} from={`.J3 > .pin${i + 1}`} to="net.GND" routingPhaseIndex={2} />,
            <trace key={`gu${i}`} from={`.U3 > .pin${i + 9}`} to="net.GND" routingPhaseIndex={2} />,
          ]
        : <trace key={s} name={s} from={`.J3 > .pin${i + 1}`} to={`.U3 > .pin${i + 9}`} routingPhaseIndex={1} />,
    )}
    <GuidedBus phase={lanes} name="ANALOG" routingPhaseIndex={1} pcbTraceWidth="0.2mm" pcbTraceSpacing="0.65mm" connections={ANALOG} />
    {/* ADC SPI to the MCU's bottom pins */}
    {["ADC_CS", "ADC_SCLK", "ADC_DIN", "ADC_DOUT"].map((n, i) => (
      <trace key={n} name={n} from={`.U3 > .pin${i + 1}`} to={`.U1 > .pin${27 + i}`} routingPhaseIndex={1} />
    ))}
    {gnd([".U3 > .pin6"])}

    {/* Power: VBUS into the LDO; its 3V3 one guided lane with every 3V3 pad tapped on (mergeNets) */}
    <chip name="U5" footprint="sot23_5" pcbX={U5.x} pcbY={U5.y} />
    <capacitor name="C1" capacitance="1uF" footprint="0402" pcbX={U5.x - 5} pcbY={U5.y} />
    <capacitor name="C2" capacitance="1uF" footprint="0402" pcbX={U5.x + 6} pcbY={U5.y - 3.5} />
    <capacitor name="C3" capacitance="100nF" footprint="0402" pcbX={U3.x - 4} pcbY={U3.y - 6} />
    <capacitor name="C4" capacitance="100nF" footprint="0402" pcbX={U1.x - 2} pcbY={U1.y - 8.5} />
    <trace name="VBUS" from=".J1 > .pin1" to=".U5 > .pin1" routingPhaseIndex={1} />
    <trace name="VBUS_C" from=".C1 > .pin1" to=".U5 > .pin1" routingPhaseIndex={1} />
    <trace name="LDO_EN" from=".U5 > .pin3" to=".U5 > .pin1" routingPhaseIndex={1} />
    <trace name="V3V3_LANE" from=".U5 > .pin5" to=".U3 > .pin8" routingPhaseIndex={1} thickness="0.4mm" />
    <bus name="P3V3" routingPhaseIndex={1} connections={["V3V3_LANE"]} />
    {[".U5 > .pin5", ".C2 > .pin1", ".C3 > .pin1", ".C4 > .pin1", ".U3 > .pin8"].map((p) => (
      <trace key={p} from={p} to="net.V3V3" routingPhaseIndex={3} />
    ))}
    {gnd([".U5 > .pin2", ".C1 > .pin2", ".C2 > .pin2", ".C3 > .pin2", ".C4 > .pin2", ".U1 > .pin16"])}

    {/* SWD header: 1 NC, 2 SWDIO, 3 GND, 4 SWCLK, 5 NRST */}
    <PadRow name="J2" n={5} pitch={1.27} padLength={1.5} padWidth={0.6} x={J2.x} y={J2.y} />
    <trace name="SWDIO" from=".J2 > .pin2" to=".U1 > .pin60" routingPhaseIndex={1} />
    <trace name="SWCLK" from=".J2 > .pin4" to=".U1 > .pin61" routingPhaseIndex={1} />
    <trace name="NRST" from=".J2 > .pin5" to=".U1 > .pin62" routingPhaseIndex={1} />
    {gnd([".J2 > .pin3"])}

    {/* 8 MHz crystal and its load capacitors */}
    <Pads name="Y1" x={U1.x + 1} y={U1.y + 13} pads={[{ x: -1.1, y: 0, w: 1.4, h: 1.2 }, { x: 1.1, y: 0, w: 1.4, h: 1.2 }]} />
    <capacitor name="C5" capacitance="12pF" footprint="0402" pcbX={U1.x - 2.5} pcbY={U1.y + 16} />
    <capacitor name="C6" capacitance="12pF" footprint="0402" pcbX={U1.x + 4.5} pcbY={U1.y + 16} />
    <trace name="XIN" from=".Y1 > .pin1" to=".U1 > .pin55" routingPhaseIndex={1} />
    <trace name="XOUT" from=".Y1 > .pin2" to=".U1 > .pin54" routingPhaseIndex={1} />
    <trace name="XIN_C" from=".C5 > .pin1" to=".Y1 > .pin1" routingPhaseIndex={1} />
    <trace name="XOUT_C" from=".C6 > .pin1" to=".Y1 > .pin2" routingPhaseIndex={1} />
    {gnd([".C5 > .pin2", ".C6 > .pin2"])}
  </board>
)

export const showcaseFixture: Fixture = {
  id: "MIXED-4L",
  title: "Showcase: a mixed-signal MCU board on 4 layers: delay-matched QSPI behind a QFN fanout with a tuning zone, 90 Ω USB, GND-guarded ADC inputs, a 3V3 power lane, the rest by the default router",
  bundles: showcaseBundles,
  options: { unguided: "pass" },
  withCircuit: true,
  board: showcaseBoard,
}

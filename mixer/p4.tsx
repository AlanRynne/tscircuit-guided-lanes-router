// Problem 3b ("breakout"): all five strips' lines (SW, B, A, SOLO, MUTE, fader wiper) plus the TRANSPORT and NAV
// keys run to one row of breakout pads above strip 2, collected by a single tree. No expanders, ADCs or fader caps
// (they move to a separate submodule). Phases: 0 = the tree, 1 = display block (tscircuit, top + bottom),
// 2 = GND / 3V3 planes (no-op).
import React from "react"
import { A_2_1825910_7 as TallButton } from "./imports/A_2_1825910_7/A_2_1825910_7"
import { XY_FPC_0_5_FB_40P } from "./imports/XY_FPC_0_5_FB_40P/XY_FPC_0_5_FB_40P"
import { PCA9554APW_118 } from "./imports/PCA9554APW_118/PCA9554APW_118"
import { CC0603KRX7R9BB104 as C100n } from "./imports/CC0603KRX7R9BB104/CC0603KRX7R9BB104"
import { A_0603WAF1002T5E as R10k } from "./imports/A_0603WAF1002T5E/A_0603WAF1002T5E"
import { CH_X, OUTLINE, TRANSPORT, NAV } from "./mech"
import { stripPin } from "./blocks/problem"
// Encoder A and B swapped against the original (A on ENC pin3, B on pin1): neither has to thread past the other.
export const STRIP_SIGNALS: [string, string][] = [["SW", "ENC .pin4"], ["B", "ENC .pin1"], ["A", "ENC .pin3"], ["SOLO", "SWS .pin1"], ["MUTE", "SWM .pin1"]]
import { DISP_XY } from "./blocks/disp"
import { StripP, PlanesP } from "./p1"
import { twoLayerDefault } from "./twolayer"

const DISP = 1, PL = 2
export const BO = { x: CH_X[1], y: 52, pitch: 0.4 }
// every line: [name, from]
export const LINES: [string, string][] = [
  ...[1, 2, 3, 4, 5].flatMap((n) => [
    ...STRIP_SIGNALS.map(([s, p]) => [`CH${n}_${s}`, stripPin(n, p)] as [string, string]),
    [`CH${n}_WIPER`, `.CH${n} .FD${n} .pin2`] as [string, string],
  ]),
  ...TRANSPORT.map((t, i) => [t.net, `.TRANSPORT .SWT${i + 1} .pin1`] as [string, string]),
  ...NAV.map((t, i) => [t.net, `.NAV .SWN${i + 1} .pin1`] as [string, string]),
]
export const P4_LINES = LINES.map(([n]) => n).filter((n) => !process.env.ONLY || new RegExp(process.env.ONLY).test(n))
// breakout pad order, pin1 = leftmost: from BO_ORDER (comma list) or the listing order
const ORDER = process.env.BO_ORDER ? process.env.BO_ORDER.split(",") : P4_LINES
const N = ORDER.length
const padX = (i: number) => (i - (N - 1) / 2) * BO.pitch

const Keys = ({ name, prefix, keys }: { name: string; prefix: string; keys: typeof TRANSPORT }) => (
  <>
    <group name={name} pcbX={0} pcbY={0}>
      {keys.map((t, i) => <TallButton key={t.net} name={`${prefix}${i + 1}`} pcbX={t.x} pcbY={t.y} />)}
    </group>
    {keys.map((_, i) => <trace key={i} from={`.${name} .${prefix}${i + 1} .pin3`} to="net.GND" routingPhaseIndex={PL} />)}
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
      [".U4 > .IO2", ".J2 > .pin10"], [".U4 > .IO3", ".J2 > .pin11"], [".R26 > .pin1", ".U4 > .IO3"], [".R27 > .pin1", ".U4 > .IO4"]].map(([f, t]) => <trace key={f + t} from={f} to={t} routingPhaseIndex={DISP} />)}
  </group>
)
export const p4Board = (lanes: React.ReactNode, routingDisabled = false) => (
  <board outline={OUTLINE} layers={4} solderMaskColor="black" silkscreenColor="white" routingDisabled={routingDisabled}>
    {lanes}
    <autoroutingphase name="display" phaseIndex={DISP} algorithmFn={twoLayerDefault as any} />
    <PlanesP phase={PL} />
    {[1, 2, 3, 4, 5].map((n) => <StripP key={n} n={n} x={CH_X[n - 1]} plane={PL} />)}
    <Keys name="TRANSPORT" prefix="SWT" keys={TRANSPORT} />
    <Keys name="NAV" prefix="SWN" keys={NAV} />
    <Disp />
    <chip name="XB" pcbX={BO.x} pcbY={BO.y}
      footprint={<footprint>{ORDER.map((_, i) => (
        <smtpad key={i} shape="rect" width="0.2mm" height="0.8mm" pcbX={padX(i)} pcbY={0} portHints={[`pin${i + 1}`]} />
      ))}</footprint>} />
    {ORDER.map((name, i) => {
      const from = LINES.find(([n]) => n === name)![1]
      return <trace key={name} name={name} from={from} to={`.XB > .pin${i + 1}`} thickness={0.2} routingPhaseIndex={0} />
    })}
    <bus name="ALL" routingPhaseIndex={0} pcbTraceWidth="0.2mm" connections={P4_LINES} />
  </board>
)
export default () => p4Board(null, true)

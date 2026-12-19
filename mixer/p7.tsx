// Four strips plus the TRANSPORT and NAV key column (real positions): every strip signal (5 controls + the fader
// wiper each) and every key line routed by guided-lanes to one breakout row at the top centre. GND / 3V3 stay on the inner planes (no-op phase) unless GNDTRACE / V3TRACE route them as lanes.
import React from "react"
import { CH_X, TRANSPORT, NAV } from "./mech"
import { A_2_1825910_7 as TallButton } from "./imports/A_2_1825910_7/A_2_1825910_7"
import { STRIP_SIGNALS, stripPin } from "./blocks/problem"
import { StripP, PlanesP } from "./p1"

const PL = 1
export const SIGNALS: [string, string][] = [...STRIP_SIGNALS, ["WIPER", "FD .pin2"]]
/** GNDTRACE=1: GND is one more line to the breakout row (one extra XB pad) instead of staying on the inner planes alone. */
export const GNDTRACE = !!process.env.GNDTRACE
/** V3TRACE=1: 3V3 (the four fader FD pin3) likewise, one more XB pad. */
export const V3TRACE = !!process.env.V3TRACE
export const P7_ALL = [
  ...[1, 2, 3, 4].flatMap((n) => SIGNALS.map(([s, p]) => ({ name: `CH${n}_${s}`, pin: stripPin(n, p) }))),
  ...TRANSPORT.map((t, i) => ({ name: t.net, pin: `.TRANSPORT .SWT${i + 1} .pin1` })),
  ...NAV.map((t, i) => ({ name: t.net, pin: `.NAV .SWN${i + 1} .pin1` })),
  ...(GNDTRACE ? [{ name: "GND_LANE", pin: ".TRANSPORT .SWT1 .pin3" }] : []),
  ...(V3TRACE ? [{ name: "V3V3_LANE", pin: stripPin(1, "FD .pin3") }] : []),
]
/** Breakout order, pin1 rightmost: from BO_ORDER (comma-separated names), else the listing order. */
const ORDER: string[] = process.env.BO_ORDER ? process.env.BO_ORDER.split(",") : P7_ALL.map((l) => l.name)
export const P7_LINES = ORDER
const mid = (a: number, b: number) => Math.round(((CH_X[a]! + CH_X[b]!) / 2) * 100) / 100
/** The breakout row (top centre, between strips 2 and 3), the collecting run's height, and the pair gaps. */
export const BO = { x: Math.round((mid(1, 2) + +(process.env.BOXD ?? (V3TRACE ? 1 : 0))) * 100) / 100, y: +(process.env.BOY ?? 35.5), pitch: 0.4 }
export const RUN_Y = +(process.env.RUNY ?? 31)
export const GAP_X = [mid(0, 1), mid(2, 3)]
/** The guide down the left of the key column. */
export const KEY_GUIDE_X = +(process.env.KEYX ?? 47)
/** The NAV keys' guide, coming down into the right run clear of the key column's corner. */
export const NAV_GUIDE_X = +(process.env.NAVX ?? 41)
const padX = (i: number, n = ORDER.length) => ((n - 1) / 2 - i) * BO.pitch

const Keys = ({ name, prefix, keys }: { name: string; prefix: string; keys: typeof TRANSPORT }) => (
  <>
    <group name={name} pcbX={0} pcbY={0}>
      {keys.map((t, i) => <TallButton key={t.net} name={`${prefix}${i + 1}`} pcbX={t.x} pcbY={t.y} />)}
    </group>
    {keys.map((_, i) => <trace key={i} from={`.${name} .${prefix}${i + 1} .pin3`} to="net.GND" routingPhaseIndex={PL} />)}
  </>
)

/** `order`: the breakout row's wiring, pin1 first (default BO_ORDER, else the listing order). */
export const p7Board = (lanes: React.ReactNode, order: string[] = ORDER) => (
  <board outline={[{ x: -76, y: -84 }, { x: 63.5, y: -84 }, { x: 63.5, y: 66 }, { x: -76, y: 66 }]} layers={4} solderMaskColor="black" silkscreenColor="white">
    {lanes}
    <PlanesP phase={PL} />
    <StripP n={1} x={CH_X[0]!} plane={PL} />
    <StripP n={2} x={CH_X[1]!} plane={PL} />
    <StripP n={3} x={CH_X[2]!} plane={PL} />
    <StripP n={4} x={CH_X[3]!} plane={PL} />
    <Keys name="TRANSPORT" prefix="SWT" keys={TRANSPORT} />
    <Keys name="NAV" prefix="SWN" keys={NAV} />
    {/* The breakout row: one pad per line, the only stand-in part. */}
    <chip name="XB" pcbX={BO.x} pcbY={BO.y}
      footprint={<footprint>{order.map((sig, i) => (
        <smtpad key={sig} shape="rect" width="0.2mm" height="0.8mm" pcbX={padX(i, order.length)} pcbY={0} portHints={[`pin${i + 1}`]} />
      ))}</footprint>} />
    {order.map((name, i) => <trace key={name} name={name} from={`.XB > .pin${i + 1}`} to={P7_ALL.find((l) => l.name === name)!.pin} thickness={0.2} routingPhaseIndex={0} />)}
    <bus name="STRIPS" routingPhaseIndex={0} pcbTraceWidth="0.2mm" connections={order} />
  </board>
)
export default () => p7Board(null)

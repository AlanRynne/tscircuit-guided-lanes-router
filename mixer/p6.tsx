// Four strips, every strip signal (5 controls + the fader wiper each) routed by guided-lanes up between each pair
// and across the top to one breakout row at the centre, kept as low as it will route. GND / 3V3 stay on the inner planes (no-op phase) for now.
import React from "react"
import { CH_X } from "./mech"
import { STRIP_SIGNALS, stripPin } from "./blocks/problem"
import { StripP, PlanesP } from "./p1"

const PL = 1
export const SIGNALS: [string, string][] = [...STRIP_SIGNALS, ["WIPER", "FD .pin2"]]
const ALL = [1, 2, 3, 4].flatMap((n) => SIGNALS.map(([s, p]) => ({ name: `CH${n}_${s}`, pin: stripPin(n, p) })))
/** Breakout order, pin1 rightmost: from BO_ORDER (comma-separated names), else the listing order. */
const ORDER: string[] = process.env.BO_ORDER ? process.env.BO_ORDER.split(",") : ALL.map((l) => l.name)
export const P6_LINES = ORDER
const mid = (a: number, b: number) => Math.round(((CH_X[a]! + CH_X[b]!) / 2) * 100) / 100
/** The breakout row (top centre, between strips 2 and 3), the collecting run's height, and the pair gaps. */
export const BO = { x: mid(1, 2), y: +(process.env.BOY ?? 36), pitch: 0.4 }
export const RUN_Y = +(process.env.RUNY ?? 30)
export const GAP_X = [mid(0, 1), mid(2, 3)]
const padX = (i: number) => ((ORDER.length - 1) / 2 - i) * BO.pitch

export const p6Board = (lanes: React.ReactNode) => (
  <board outline={[{ x: -76, y: -84 }, { x: 16, y: -84 }, { x: 16, y: BO.y + 3 }, { x: -76, y: BO.y + 3 }]} layers={4} solderMaskColor="black" silkscreenColor="white">
    {lanes}
    <PlanesP phase={PL} />
    <StripP n={1} x={CH_X[0]!} plane={PL} />
    <StripP n={2} x={CH_X[1]!} plane={PL} />
    <StripP n={3} x={CH_X[2]!} plane={PL} />
    <StripP n={4} x={CH_X[3]!} plane={PL} />
    {/* The breakout row: one pad per line, the only stand-in part. */}
    <chip name="XB" pcbX={BO.x} pcbY={BO.y}
      footprint={<footprint>{ORDER.map((sig, i) => (
        <smtpad key={sig} shape="rect" width="0.2mm" height="0.8mm" pcbX={padX(i)} pcbY={0} portHints={[`pin${i + 1}`]} />
      ))}</footprint>} />
    {ORDER.map((name, i) => <trace key={name} name={name} from={`.XB > .pin${i + 1}`} to={ALL.find((l) => l.name === name)!.pin} thickness={0.2} routingPhaseIndex={0} />)}
    <bus name="STRIPS" routingPhaseIndex={0} pcbTraceWidth="0.2mm" connections={ORDER} />
  </board>
)
export default () => p6Board(null)

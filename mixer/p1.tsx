// Problem 1 with phases: 0 = the 5 control lines, 1 = wiper, 2 = GND / 3V3 (connected by the inner planes; no-op).
import React from "react"
import { PEC11L_4115F_S0020 } from "./imports/PEC11L_4115F_S0020/PEC11L_4115F_S0020"
import { A_2_1825910_7 as TallButton } from "./imports/A_2_1825910_7/A_2_1825910_7"
import { PTA6043_2015DPB103 } from "./imports/PTA6043_2015DPB103/PTA6043_2015DPB103"
import { FADER_Y, ENC_Y, BTN_Y, BTN_DX } from "./mech"
import { STRIP_SIGNALS, stripPin } from "./blocks/problem"
import { noRouting } from "../examples/lib"

const PITCH = 0.4
const laneX = (i: number) => -9.45 - i * PITCH
/** The strip's lines in breakout order (pin1 rightmost): the five controls, then the fader wiper. */
const P1_SIGNALS: [string, string][] = [...STRIP_SIGNALS, ["WIPER", "FD .pin2"]]
const ORDER: string[] = process.env.BO_ORDER ? process.env.BO_ORDER.split(",") : P1_SIGNALS.map(([s]) => s)
export const P1_LINES = ORDER.map((s) => `CH1_${s}`)

export const StripP = ({ n, x, plane }: { n: number; x: number; plane: number }) => (
  <>
    <group name={`CH${n}`} pcbX={x} pcbY={0}>
      <PTA6043_2015DPB103 name={`FD${n}`} pcbX={0} pcbY={FADER_Y} pcbRotation={270} />
      <TallButton name={`SWM${n}`} pcbX={-BTN_DX} pcbY={BTN_Y} />
      <TallButton name={`SWS${n}`} pcbX={BTN_DX} pcbY={BTN_Y} />
      <PEC11L_4115F_S0020 name={`ENC${n}`} pcbX={0} pcbY={ENC_Y} />
      <keepout shape="rect" pcbX={0} pcbY={ENC_Y + 0.45} width={8.8} height={11.6} layers={["top"]} allowPlacements />
      <keepout shape="rect" pcbX={0} pcbY={FADER_Y} width={9.4} height={60} layers={["top"]} allowPlacements />
    </group>
    {["FD .pin1", "FD .pin4", "ENC .pin2", "ENC .pin5", "ENC .pin8", "SWM .pin3", "SWS .pin3"].map((p) => {
      const [part, pin] = p.split(" ")
      return <trace key={p} from={`.CH${n} .${part}${n} ${pin}`} to="net.GND" routingPhaseIndex={plane} />
    })}
    <trace from={`.CH${n} .FD${n} .pin3`} to="net.V3V3" routingPhaseIndex={plane} />
  </>
)

export const PlanesP = ({ phase }: { phase: number }) => (
  <>
    <autoroutingphase name="planes" phaseIndex={phase} algorithmFn={noRouting} />
    <net name="GND" isGroundNet routingPhaseIndex={phase} />
    <net name="V3V3" isPowerNet routingPhaseIndex={phase} />
    <copperpour connectsTo="net.GND" layer="inner1" clearance="0.3mm" unbroken />
    <copperpour connectsTo="net.V3V3" layer="inner2" clearance="0.3mm" unbroken />
  </>
)

/** `lanes` is the phase-0 element (guided-lanes or a default router); the wiper gets the default router in phase 1. */
export const p1Board = (lanes: React.ReactNode) => (
  <board width={34} height={124} layers={4} solderMaskColor="black" silkscreenColor="white">
    {lanes}
    <PlanesP phase={2} />
    <group name="T" pcbX={1.5} pcbY={27}>
      <StripP n={1} x={0} plane={2} />
      {/* The breakout row: one pad per line, the only stand-in part (the strip's edge connector). */}
      <chip name="XR" pcbX={laneX(2.5)} pcbY={30}
        footprint={<footprint>{ORDER.map((sig, i) => (
          <smtpad key={sig} shape="rect" width="0.2mm" height="0.8mm" pcbX={laneX(i) - laneX(2.5)} pcbY={0} portHints={[`pin${i + 1}`]} />
        ))}</footprint>} />
      {ORDER.map((sig, i) => <trace key={sig} name={`CH1_${sig}`} from={`.XR > .pin${i + 1}`} to={stripPin(1, P1_SIGNALS.find(([s]) => s === sig)![1])} thickness={0.2} routingPhaseIndex={0} />)}
    </group>
    <bus name="CTRL1" routingPhaseIndex={0} pcbTraceWidth="0.2mm" connections={P1_LINES} />
  </board>
)

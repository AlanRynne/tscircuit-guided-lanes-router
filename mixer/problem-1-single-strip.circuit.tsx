// PROBLEM 1 — one channel strip, unrouted.
// Goal we used: gather the 5 control lines (SW, B, A, SOLO, MUTE) on the strip's LEFT as parallel lanes and run them
// straight up to the strip's top edge (y 30, about x -9.5 and outward); take the fader wiper (FD1 pin2) out sideways at
// the fader's top. The exit pads XR (5 lanes, 0.4 mm pitch) and XW (wiper) are only targets for the router.
import React from "react"
import { Strip, STRIP_SIGNALS, stripPin, Planes } from "./blocks/problem"

const PITCH = 0.4
const laneX = (i: number) => -9.45 - i * PITCH
export default () => (
  <board width={34} height={124} layers={4} solderMaskColor="black" silkscreenColor="white">
    <Planes />
    <group name="T" pcbX={1.5} pcbY={27}>
      <Strip n={1} x={0} />
      <chip name="XR" pcbX={laneX(2)} pcbY={30}
        footprint={<footprint>{STRIP_SIGNALS.map(([sig], i) => (
          <smtpad key={sig} shape="rect" width="0.2mm" height="0.8mm" pcbX={laneX(i) - laneX(2)} pcbY={0} portHints={[`pin${i + 1}`]} />
        ))}</footprint>} />
      <chip name="XW" pcbX={7} pcbY={-4.75}
        footprint={<footprint><smtpad shape="rect" width="0.8mm" height="0.2mm" pcbX={0} pcbY={0} portHints={["pin1"]} /></footprint>} />
      {STRIP_SIGNALS.map(([sig, p], i) => <trace key={sig} name={`CH1_${sig}`} from={`.XR > .pin${i + 1}`} to={stripPin(1, p)} thickness={0.2} />)}
      <trace name="CH1_WIPER" from=".XW > .pin1" to=".CH1 .FD1 .pin2" thickness={0.2} />
    </group>
  </board>
)

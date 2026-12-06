// TEST — IO_LEFT v2 on the main board's real outline (rest of the board not loaded): saved-KRT strips 1-2,
// bus_lanes into IOX1, ADC1 between faders 1 and 2.
import React from "react"
import { OUTLINE, CH_X } from "./mech"
import { IoZone2, type Zone2 } from "./blocks/zones2"

export const IO_LEFT2: Zone2 = {
  name: "IO_LEFT",
  strips: [
    { n: 1, x: CH_X[0], side: "WEST", wiper: "R" },
    { n: 2, x: CH_X[1], side: "EAST", wiper: "L" },
  ],
  iox: { name: "IOX1", u: "U2", c: "C5", x: CH_X[0] + 3.07, y: 44, addr: 0 },
  adc: { name: "ADC1", u: "U3", c: "C7", x: (CH_X[0] + CH_X[1]) / 2, y: -11, addr: "GND", ain: [["AIN2", 1, "CF1"], ["AIN1", 2, "CF2"]] },
  stitch: [[-73.6, 32], [-73.6, 44]],
}

export default () => (
  <board outline={OUTLINE} layers={4} solderMaskColor="black" silkscreenColor="white">
    {/* as on the main board: signals, then 3V3, then GND, each its own phase; inner1 = GND plane, inner2 = 3V3 plane */}
    <net name="V3V3" isPowerNet nominalTraceWidth="0.3mm" routingPhaseIndex={3} />
    <net name="GND" isGroundNet nominalTraceWidth="0.3mm" routingPhaseIndex={4} />
    <copperpour connectsTo="net.GND" layer="inner1" clearance="0.3mm" unbroken />
    <copperpour connectsTo="net.V3V3" layer="inner2" clearance="0.3mm" unbroken />
    <IoZone2 z={IO_LEFT2} />
  </board>
)

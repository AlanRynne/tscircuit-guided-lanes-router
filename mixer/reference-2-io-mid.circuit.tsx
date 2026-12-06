// TEST — IO_MID v2 on the main board's real outline, with the display block beside it (its parts must stay clear):
// saved-KRT strips 3-4, bus_lanes into IOX2, ADC2 between faders 3 and 4 (ADC2 0x49, VDD strap; v0.12 swap with ADC3).
// IOX2 sits 1.5 mm left of strip 3 and a little lower (y 42) than IOX1: strip 4's bundle then turns in below the screen-init
// expander U4, which has to stay beside display-connector pins 6-11.
import React from "react"
import { OUTLINE, CH_X } from "./mech"
import { IoZone2, type Zone2 } from "./blocks/zones2"
import { DisplayBlock } from "./blocks/disp"

export const IO_MID2: Zone2 = {
  name: "IO_MID",
  strips: [
    { n: 3, x: CH_X[2], side: "WEST", wiper: "R" },
    { n: 4, x: CH_X[3], side: "EAST", wiper: "L" },
  ],
  iox: { name: "IOX2", u: "U8", c: "C31", x: CH_X[2] - 1.5, y: 42, addr: 1 },
  adc: { name: "ADC2", u: "U9", c: "C32", x: (CH_X[2] + CH_X[3]) / 2, y: -11, addr: "VDD", ain: [["AIN2", 3, "CF3"], ["AIN1", 4, "CF4"]] },
}

export default () => (
  <board outline={OUTLINE} layers={4} solderMaskColor="black" silkscreenColor="white">
    <net name="V3V3" isPowerNet nominalTraceWidth="0.3mm" routingPhaseIndex={3} />
    <net name="GND" isGroundNet nominalTraceWidth="0.3mm" routingPhaseIndex={4} />
    <copperpour connectsTo="net.GND" layer="inner1" clearance="0.3mm" unbroken />
    <copperpour connectsTo="net.V3V3" layer="inner2" clearance="0.3mm" unbroken />
    <IoZone2 z={IO_MID2} />
    <DisplayBlock />
  </board>
)

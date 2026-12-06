// TEST — IO_RIGHT v2 on the main board's real outline: strip 5, the TRANSPORT and NAV key columns, IOX3 and ADC3,
// every signal line in one KRT phase.
import React from "react"
import { OUTLINE } from "./mech"
import { IoRight2 } from "./blocks/zoneright2"

export default () => (
  <board outline={OUTLINE} layers={4} solderMaskColor="black" silkscreenColor="white">
    <net name="V3V3" isPowerNet nominalTraceWidth="0.3mm" routingPhaseIndex={3} />
    <net name="GND" isGroundNet nominalTraceWidth="0.3mm" routingPhaseIndex={4} />
    <copperpour connectsTo="net.GND" layer="inner1" clearance="0.3mm" unbroken />
    <copperpour connectsTo="net.V3V3" layer="inner2" clearance="0.3mm" unbroken />
    <IoRight2 />
  </board>
)

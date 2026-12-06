// TEST — all three IO zones v2 together on the main board's real outline (CORE not loaded; the display block is, as
// IO_MID routes around it). Phases: IO_LEFT 0-2, IO_MID 3-5, IO_RIGHT 6, then 3V3 (7), GND (8), the rest.
import React from "react"
import { OUTLINE } from "./mech"
import { IoZone2 } from "./blocks/zones2"
import { IoRight2 } from "./blocks/zoneright2"
import { DisplayBlock } from "./blocks/disp"
import { IO_LEFT2 } from "./reference-2-io-left.circuit"
import { IO_MID2 } from "./reference-2-io-mid.circuit"

export default () => (
  <board outline={OUTLINE} layers={4} solderMaskColor="black" silkscreenColor="white">
    <net name="V3V3" isPowerNet nominalTraceWidth="0.3mm" routingPhaseIndex={7} />
    <net name="GND" isGroundNet nominalTraceWidth="0.3mm" routingPhaseIndex={8} />
    <copperpour connectsTo="net.GND" layer="inner1" clearance="0.3mm" unbroken />
    <copperpour connectsTo="net.V3V3" layer="inner2" clearance="0.3mm" unbroken />
    <IoZone2 z={{ ...IO_LEFT2, phaseBase: 0 }} />
    <IoZone2 z={{ ...IO_MID2, phaseBase: 3 }} />
    <IoRight2 phase={6} />
    <DisplayBlock />
  </board>
)

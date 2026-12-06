// PROBLEM 3 — all five strips + TRANSPORT and NAV keys, unrouted, on the main board's real outline.
//   IO_LEFT:  strips 1-2 -> U2 (0x20), faders -> ADC1 U3 (0x48) between faders 1 and 2
//   IO_MID:   strips 3-4 -> U8 (0x21), faders -> ADC2 U9 (0x49) between faders 3 and 4
//   IO_RIGHT: strip 5 + 5 TRANSPORT + 3 NAV keys -> U10 (0x22), fader 5 -> ADC3 U11 (0x4B)
// The display block (FPC connector J2 + screen-init expander U4 and its parts) is included: it sits under the screen,
// right where IO_MID's lines arrive, and U8 is placed around it.
import React from "react"
import { OUTLINE, CH_X } from "./mech"
import { PairZone, RightZone, Planes } from "./blocks/problem"
import { DisplayBlock } from "./blocks/disp"

export default () => (
  <board outline={OUTLINE} layers={4} solderMaskColor="black" silkscreenColor="white">
    <Planes />
    <PairZone a={1} b={2} u="U2" c="C5" ix={CH_X[0] + 3.07} iy={44} addr={0} adc={{ u: "U3", c: "C7", addr: "GND", cf: ["CF1", "CF2"] }} />
    <PairZone a={3} b={4} u="U8" c="C31" ix={CH_X[2] - 1.5} iy={42} addr={1} adc={{ u: "U9", c: "C32", addr: "VDD", cf: ["CF3", "CF4"] }} />
    <RightZone />
    <DisplayBlock />
  </board>
)

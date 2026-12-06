// PROBLEM 2 — two strips into one expander, unrouted (the main board's IO_LEFT zone, main-board coordinates).
// Strip 1 (left of the expander) -> GPA6..GPA2, strip 2 (right of it) -> GPB4..GPB0, in SW, B, A, SOLO, MUTE order.
// Faders 1 and 2 -> ADC1 between them (AIN2 / AIN1, each with a 100 nF filter cap at the ADC); ADC1 I2C -> U2.
import React from "react"
import { PairZone, Planes } from "./blocks/problem"

export default () => (
  <board outline={[{ x: -76, y: -84 }, { x: -28, y: -84 }, { x: -28, y: 58 }, { x: -76, y: 58 }]} layers={4} solderMaskColor="black" silkscreenColor="white">
    <Planes />
    <PairZone a={1} b={2} u="U2" c="C5" ix={-61.28 + 3.07} iy={44} addr={0} adc={{ u: "U3", c: "C7", addr: "GND", cf: ["CF1", "CF2"] }} />
  </board>
)

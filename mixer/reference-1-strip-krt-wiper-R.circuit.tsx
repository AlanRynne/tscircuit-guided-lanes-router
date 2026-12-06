// AUTHORING RUN for StripKrtModule v2 (wiper exit R): KRT routes the strip once; the result is saved to
// saved/strip-krt-v2-R.json (one-time copy of --autorouter-dump-srj output; tsci saves no paths for custom routers).
import React from "react"
import { createKiCadRoutingToolsAutorouter } from "@tscircuit/krt-wasm"
import { StripAuthor, LANES, part } from "./blocks/stripauthor"
const KRT = { gridStep: 0.05, clearance: 0.1, maxIterations: 4_000_000, viaCost: 2000, layerCosts: [1, 1000, 1000, 200], turnCost: 10, busAttractionRadius: 4, busAttractionBonus: 20000 }
const name = (i: number) => `CH1_${LANES[i][0]}`
export default () => (
  <board width={34} height={124} layers={4} solderMaskColor="black" silkscreenColor="white">
    <net name="GND" isGroundNet />
    <net name="V3V3" isPowerNet />
    <copperpour connectsTo="net.GND" layer="inner1" clearance="0.3mm" unbroken />
    <copperpour connectsTo="net.V3V3" layer="inner2" clearance="0.3mm" unbroken />
    <group name="T" pcbX={1.5} pcbY={27}>
      <StripAuthor n={1} wiper="R" />
      {LANES.map(([sig, pin], i) => <trace key={sig} name={name(i)} from={`.XR1 > .pin${i + 1}`} to={part(pin, 1)} thickness={0.2} />)}
      <trace name="CH1_WIPER" from=".XW1 > .pin1" to=".FD1 > .pin2" thickness={0.2} />
      <bus name="S1" connections={LANES.map((_, i) => name(i))} pcbTraceWidth="0.2mm" />
      <autoroutingphase name="S1_KRT" phaseIndex={0} connections={[...LANES.map((_, i) => `XR1.pin${i + 1}`), "XW1.pin1"]}
        autorouter={{ algorithmFn: createKiCadRoutingToolsAutorouter(KRT) }} />
    </group>
  </board>
)

import type { BundleConfig } from "../src"
import { busBoard, type Fixture } from "./lib"

/**
 * Relaxing the guide (src/pipeline.ts, on by default): the same hand-drawn guide routed with `relax: false`
 * and with relaxing on. The guide is drawn the quick way, a boxy loop well clear of a mounting hole between
 * the connectors; relaxing pulls it taut round the hole, with 45° runs, and keeps the result only if it
 * still routes cleanly with less copper and no more bends.
 */
const loop = [
  { x: -25, y: 0 },
  { x: -15, y: 0 },
  { x: -15, y: 10 },
  { x: 15, y: 10 },
  { x: 15, y: 0 },
  { x: 25, y: 0 },
]
const relaxBoard = busBoard({ n: 8, h: 40, extra: [<hole key="h" diameter="3.2mm" pcbX={0} pcbY={0} />] })
const bundle = (relax: boolean): BundleConfig => ({ bus: "BUS", relax, path: loop })

export const relaxFixtures: Fixture[] = [
  { id: "RELAX-OFF", title: "Relaxing off: an 8-line bus follows a quickly drawn loop round a mounting hole (relax: false)", bundles: [bundle(false)], board: relaxBoard },
  { id: "RELAX-ON", title: "Relaxing on (the default): the same guide pulled taut round the hole", bundles: [bundle(true)], board: relaxBoard },
]

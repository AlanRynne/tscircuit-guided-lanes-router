import type { ReactElement } from "react"
import type { BundleConfig } from "../src"
import { PadRow, laneNames, laneTraces, type Fixture } from "./lib"

/**
 * T ends (`tee`): a 16-pin 2.54 mm header column (J1) whose bus leaves square from its middle towards a
 * 0.6 mm-pitch connector (J2). With its usual stubs (TEE-OFF) the lines fan in as a V: every lane leaves its pin
 * and jogs straight into its slot, so the fan's triangle beside the header is copper nobody else can cross. As a
 * T (TEE), the two middle pins run straight in, the others run along the header close to its pins on tapered
 * arms and turn in beside them: the area beside J1 drops by about 40% for about 4% more copper. TEE-BOTH has a
 * header column at each end and makes both ends T's.
 */
export const TEE_N = 16
const J1X = -30
const pinRow = (name: string, x: number) => <PadRow name={name} n={TEE_N} pitch={2.54} padLength={1.7} padWidth={1.7} x={x} y={0} />
export const teeBoard = (far: "fine" | "header") => (phase: ReactElement) => (
  <board width="90mm" height="70mm">
    {phase}
    {pinRow("J1", J1X)}
    {far === "fine" ? <PadRow name="J2" n={TEE_N} pitch={0.6} padLength={1.2} padWidth={0.3} x={30} y={0} /> : <PadRow name="J2" n={TEE_N} pitch={2.54} padLength={1.7} padWidth={1.7} x={30} y={0} rotation={180} />}
    {laneTraces("L", TEE_N, "J1", "J2", (k) => (far === "fine" ? k : TEE_N + 1 - k), 1)}
    <bus name="BUS" routingPhaseIndex={1} pcbTraceWidth="0.2mm" connections={laneNames("L", TEE_N)} />
  </board>
)
/** A straight guide from 3 mm off J1's pin centres (1.85 mm past the pads' copper) towards J2. */
export const teeBundles = (far: "fine" | "header", extra: Partial<BundleConfig> = {}): BundleConfig[] => [
  { bus: "BUS", path: [{ x: J1X + 3, y: 0 }, { x: far === "fine" ? 27 : 27, y: 0 }], maxUncoupled: "30mm", ...extra },
]

/** The TEE-BOTH guide through bottom in the middle: the lanes drop in a via row at x = -10 and rise at x = 10. */
export const TEE_VIA_PATH = [{ x: J1X + 3, y: 0 }, { x: -10, y: 0, layer: "bottom" }, { x: 10, y: 0, layer: "top" }, { x: 27, y: 0 }]

export const teeFixtures: Fixture[] = [
  { id: "TEE-OFF", title: "A header column's middle, usual stubs: the lines fan in as a V", bundles: teeBundles("fine"), board: teeBoard("fine") },
  { id: "TEE", title: 'T end (tee: "start"): middle pins straight in, the rest on tapered arms along the header', bundles: teeBundles("fine", { tee: "start" }), board: teeBoard("fine") },
  { id: "TEE-BOTH", title: "T at both ends (tee: true): header column to header column", bundles: teeBundles("header", { tee: true }), board: teeBoard("header") },
  {
    id: "TEE-VIAS",
    title: "T at both ends of a bus that runs on bottom in the middle (two via rows)",
    bundles: teeBundles("header", { tee: true, path: TEE_VIA_PATH }),
    board: teeBoard("header"),
  },
]

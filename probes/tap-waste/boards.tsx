import type { ReactElement } from "react"
import { PadRow, laneTraces, laneNames } from "../../examples/lib"
import type { BundleConfig } from "../../src"

/** A long 2.54 mm header column (J1, 16 pins, pin1 at the bottom) wired to a fine-pitch connector J2. */
export const N = 16
export const J1X = -30
export const board =
  (o: { j2: { x: number; y: number; rotation?: number } }) =>
  (phase: ReactElement) => (
    <board width="90mm" height="70mm">
      {phase}
      <PadRow name="J1" n={N} pitch={2.54} padLength={1.7} padWidth={1.7} x={J1X} y={0} />
      <PadRow name="J2" n={N} pitch={0.6} padLength={1.2} padWidth={0.3} x={o.j2.x} y={o.j2.y} rotation={o.j2.rotation} />
      {laneTraces("L", N, "J1", "J2", (k) => k, 1)}
      <bus name="BUS" routingPhaseIndex={1} pcbTraceWidth="0.2mm" connections={laneNames("L", N)} />
    </board>
  )

export interface Case { id: string; title: string; board: (p: ReactElement) => ReactElement; bundles: BundleConfig[] }

// SIDE: the bus leaves the column along its length (up), then turns right to J2 above-right.
// The trunk is drawn 4 mm off the pins (the stand-off a square exit + 45° jog needs).
const SIDE_J2 = { x: 30, y: 28 }
const MID_J2 = { x: 30, y: 0 }
const side = (so: number): Case => ({
  id: `SIDE-GUIDE-${so}`,
  title: `Column exits along its length: drawn trunk ${so} mm off the pins`,
  board: board({ j2: SIDE_J2 }),
  bundles: [{ bus: "BUS", entry: "taps", path: [{ x: J1X + so, y: -21 }, { x: J1X + so, y: 28 }, { x: 27, y: 28 }], tree: { planner: "guides" }, maxUncoupled: "14mm" }],
})
const midT = (so: number): Case => ({
  id: `MID-T-${so}`,
  title: `Column exits square from its middle: T guide, arms ${so} mm off the pins`,
  board: board({ j2: MID_J2 }),
  bundles: [{ bus: "BUS", entry: "taps", path: [{ x: J1X + so, y: 0 }, { x: 27, y: 0 }], branches: [[{ x: J1X + so, y: 20 }, { x: J1X + so, y: 0 }], [{ x: J1X + so, y: -20 }, { x: J1X + so, y: 0 }]], tree: { planner: "guides" }, maxUncoupled: "14mm" }],
})
export const cases: Case[] = [
  {
    id: "MID-AUTO45",
    title: "Column exits square from its middle: tree auto, 45° runs",
    board: board({ j2: MID_J2 }),
    bundles: [{ bus: "BUS", entry: "taps", path: [{ x: J1X + 4, y: 0 }, { x: 27, y: 0 }], tree: { planner: "search", runs: "45" }, maxUncoupled: "30mm" }],
  },
  {
    id: "MID-V",
    title: "Column exits square from its middle: V guide (two 45° arms into the trunk)",
    board: board({ j2: MID_J2 }),
    bundles: [{ bus: "BUS", entry: "taps", path: [{ x: J1X + 3, y: 20 }, { x: J1X + 3, y: 19 }, { x: J1X + 22, y: 0 }, { x: 27, y: 0 }], branches: [[{ x: J1X + 3, y: -20 }, { x: J1X + 3, y: -19 }, { x: J1X + 22, y: 0 }]], tree: { planner: "guides" }, maxUncoupled: "14mm" }],
  },
  {
    id: "MID-DIRECT",
    title: "Column exits square from its middle: plain bus (entry direct)",
    board: board({ j2: MID_J2 }),
    bundles: [{ bus: "BUS", path: [{ x: J1X + 3, y: 0 }, { x: 27, y: 0 }], maxUncoupled: "30mm" }],
  },
  midT(4), midT(6), midT(8), midT(10),
  side(5), side(6), side(7), side(8), side(10),
  {
    id: "SIDE-GUIDE",
    title: "Column exits along its length: drawn trunk 4 mm off the pins",
    board: board({ j2: SIDE_J2 }),
    bundles: [{ bus: "BUS", entry: "taps", path: [{ x: J1X + 4, y: -21 }, { x: J1X + 4, y: 28 }, { x: 27, y: 28 }], tree: { planner: "guides" }, maxUncoupled: "14mm" }],
  },
  {
    id: "SIDE-AUTO",
    title: "Column exits along its length: tree auto",
    board: board({ j2: SIDE_J2 }),
    bundles: [{ bus: "BUS", entry: "taps", path: [{ x: J1X + 4, y: 28 }, { x: 20, y: 28 }, { x: 27, y: 28 }], tree: "auto", maxUncoupled: "30mm" }],
  },
  {
    id: "MID-GUIDE",
    title: "Column exits square from its middle: drawn trunk",
    board: board({ j2: MID_J2 }),
    bundles: [{ bus: "BUS", entry: "taps", path: [{ x: J1X + 2, y: 0 }, { x: 27, y: 0 }], tree: { planner: "guides" }, maxUncoupled: "30mm" }],
  },
  {
    id: "MID-AUTO",
    title: "Column exits square from its middle: tree auto",
    board: board({ j2: MID_J2 }),
    bundles: [{ bus: "BUS", entry: "taps", path: [{ x: J1X + 4, y: 0 }, { x: 27, y: 0 }], tree: "auto", maxUncoupled: "30mm" }],
  },
]

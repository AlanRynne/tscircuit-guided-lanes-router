import type { ReactElement } from "react"
import { GuidedBus, type GuidedLanesAlgorithm } from "../src"
import { PadRow, laneNames, noRouting, unusedPhase, type Fixture } from "./lib"

/**
 * Guard lanes (Phase 4 P, src/guard.ts): GND lanes inside a bus, routed pad to pad on the connectors' GND pins
 * at the bus pitch, with stitching vias into a GND plane. The GND net is in a phase that routes nothing: the
 * guards are its traces, and an unbroken pour on the bottom (the plane) joins its pins through the stitching vias.
 */

/** A connector: GND pins at `gnd` (1-based), signal pins on the rest, in order. */
const signalPins = (n: number, gnd: number[]) => Array.from({ length: n }, (_, i) => i + 1).filter((k) => !gnd.includes(k))

const GUARD_PHASE = 2

const guardBoard =
  (o: { pins: number; gnd: number[]; y1?: number; pourOutline?: { x: number; y: number }[]; pour?: boolean; extra?: ReactElement[]; to?: (k: number) => number }) =>
  (phase: ReactElement, lanes: GuidedLanesAlgorithm = unusedPhase()) => {
    const sig = signalPins(o.pins, o.gnd)
    const names = laneNames("D", sig.length)
    return (
      <board width="70mm" height="30mm">
        {phase}
        <autoroutingphase name="ground" phaseIndex={GUARD_PHASE} algorithmFn={noRouting} />
        <PadRow name="J1" n={o.pins} x={-28} y={0} />
        <PadRow name="J2" n={o.pins} x={28} y={o.y1 ?? 6} />
        {sig.map((k, i) => (
          <trace key={k} name={names[i]} from={`.J1 > .pin${k}`} to={`.J2 > .pin${o.to ? o.to(k) : k}`} routingPhaseIndex={1} />
        ))}
        <net name="GND" routingPhaseIndex={GUARD_PHASE} />
        {o.gnd.flatMap((k) => [
          <trace key={`g1-${k}`} from={`.J1 > .pin${k}`} to="net.GND" routingPhaseIndex={GUARD_PHASE} />,
          <trace key={`g2-${k}`} from={`.J2 > .pin${k}`} to="net.GND" routingPhaseIndex={GUARD_PHASE} />,
        ])}
        {o.pour === false ? null : <copperpour layer="bottom" connectsTo="net.GND" unbroken outline={o.pourOutline} />}
        <GuidedBus phase={lanes} name="DATA" routingPhaseIndex={1} pcbTraceWidth="0.2mm" pcbTraceSpacing="0.8mm" connections={names} />
        {o.extra}
      </board>
    )
  }

const path = [{ x: -25, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 6 }, { x: 25, y: 6 }]

/** A notch cut out of the bottom plane under the bus's vertical run: the plane check warns, it doesn't refuse. */
const notched = [
  { x: -35, y: -15 }, { x: -3, y: -15 }, { x: -3, y: 2 }, { x: 3, y: 2 }, { x: 3, y: -15 }, { x: 35, y: -15 },
  { x: 35, y: 15 }, { x: -35, y: 15 },
]

export const guardFixtures: Fixture[] = [
  {
    id: "GUARD1",
    title: "Guard lanes: 8-line bus with GND guards at its edges, stitched every 5 mm into a bottom GND plane",
    bundles: [{ bus: "DATA", path, guardLanes: { net: "GND", stitch: "5mm" } }],
    board: guardBoard({ pins: 10, gnd: [1, 10] }),
  },
  {
    id: "GUARD2",
    title: "Guard lanes: GND at the edges and after every 4 lanes (connector pinout G S S S S G S S S S G)",
    bundles: [{ bus: "DATA", path, guardLanes: { net: "GND", every: 4, stitch: "5mm" } }],
    board: guardBoard({ pins: 11, gnd: [1, 6, 11] }),
  },
  {
    id: "GUARD3",
    title: "Reference plane: the bus crosses a notch in the bottom GND plane (a warning in the report)",
    bundles: [{ bus: "DATA", path, guardLanes: { net: "GND", stitch: "5mm" } }],
    board: guardBoard({ pins: 10, gnd: [1, 10], pourOutline: notched }),
  },
  {
    id: "SWAP-GUARD",
    title: "Lane swaps with guard lanes: each group between GND guards is wired reversed at the far end, and swaps on its own",
    bundles: [{ bus: "DATA", path, guardLanes: { net: "GND", every: 4, stitch: "5mm" } }],
    board: guardBoard({ pins: 11, gnd: [1, 6, 11], to: (k) => (k < 6 ? 7 - k : 17 - k) }),
  },
  {
    id: "E13",
    title: "Error SWAP_ACROSS_GUARD: a signal is wired into the group on the other side of a GND guard",
    bundles: [{ bus: "DATA", path, guardLanes: { net: "GND", every: 4, stitch: "5mm" } }],
    board: guardBoard({ pins: 11, gnd: [1, 6, 11], to: (k) => (k === 5 ? 7 : k === 7 ? 5 : k) }),
    expect: "SWAP_ACROSS_GUARD",
  },
]

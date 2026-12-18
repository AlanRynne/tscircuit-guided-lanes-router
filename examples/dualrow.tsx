import type { ReactElement } from "react"
import type { BundleConfig, FarRowConfig } from "../src"
import { PadRow, Pads, laneNames, laneTraces, type Fixture } from "./lib"

/**
 * Two-row entry (`farRow`): a 16-line bus from a one-row header into a 2x8 SMD connector at 0.5 mm pitch.
 * Its pads are 0.3 mm wide, 0.2 mm apart: no trace fits between two pads, so the far row can't be reached on
 * top past the near row. Row A (pins 1-8) faces the bus; row B (pins 9-16) sits behind it.
 * The far row's lanes run beside row A's on top, dip to the bottom just before the connector, pass under row A
 * and come back up through an escape via next to their pad (src/dualrow.ts).
 */
export const ROW2_N = 8
export const ROW2_PITCH = 0.5
export const row2Board =
  (o: { rowGap?: number } = {}) =>
  (phase: ReactElement) => {
    const ROW = o.rowGap ?? 3.0
    const pads = Array.from({ length: 2 * ROW2_N }, (_, i) => ({ x: i < ROW2_N ? -ROW / 2 : ROW / 2, y: ((i % ROW2_N) - (ROW2_N - 1) / 2) * ROW2_PITCH, w: 1.0, h: 0.3 }))
    return (
      <board width="50mm" height="20mm">
        {phase}
        <PadRow name="J1" n={2 * ROW2_N} pitch={ROW2_PITCH} padLength={1.2} padWidth={0.3} x={-20} y={0} />
        <Pads name="J2" x={15} y={0} pads={pads} />
        {laneTraces("D", 2 * ROW2_N, "J1", "J2")}
        <bus name="DATA" routingPhaseIndex={1} pcbTraceWidth="0.15mm" connections={laneNames("D", 2 * ROW2_N)} />
      </board>
    )
  }
export const row2Bundle = (farRow?: true | FarRowConfig): BundleConfig => ({ bus: "DATA", pcbTraceSpacing: `${ROW2_PITCH}mm`, path: [{ x: -17, y: 0 }, { x: 12, y: 0 }], ...(farRow ? { farRow } : {}) })

export const dualRowFixtures: (Fixture & { expect?: string })[] = [
  {
    id: "ROW2-IN",
    title: "Two-row connector: the far row dips under the near row and comes up between the rows (farRow, default)",
    bundles: [row2Bundle(true)],
    board: row2Board(),
  },
  {
    id: "ROW2-STAGGER",
    title: "Two-row connector, 0.6 mm escape vias: they stagger in two columns between the rows",
    bundles: [row2Bundle({ viaDiameter: 0.6, viaHoleDiameter: 0.3 })],
    board: row2Board(),
  },
  {
    id: "ROW2-OUT",
    title: 'Two-row connector, farRow.escape "outside": the far row comes up behind its pads',
    bundles: [row2Bundle({ escape: "outside", viaDiameter: 0.6, viaHoleDiameter: 0.3 })],
    board: row2Board(),
  },
  {
    id: "ROW2-AUTO",
    title: 'Two-row connector with path: "auto": the planner plans the guide, the far row dips under the near row on it',
    bundles: [{ bus: "DATA", pcbTraceSpacing: `${ROW2_PITCH}mm`, path: "auto", farRow: true }],
    board: row2Board(),
  },
  {
    id: "ROW2-PLAIN",
    title: "The same connector without farRow: the router refuses it",
    expect: "LANE_ORDER_MISMATCH",
    bundles: [{ ...row2Bundle(), swaps: "off" }],
    board: row2Board(),
  },
  {
    id: "ROW2-CLOSE",
    title: "Rows too close for 0.6 mm escape vias between them: ROWS_TOO_CLOSE (outside still fits)",
    expect: "ROWS_TOO_CLOSE",
    bundles: [row2Bundle({ viaDiameter: 0.6, viaHoleDiameter: 0.3 })],
    board: row2Board({ rowGap: 1.8 }),
  },
]

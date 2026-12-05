import type { ReactElement } from "react"
import type { Fixture } from "./lib"

/**
 * A 4 × 4 key matrix on two layers, collected into the MCU by one guided bundle.
 *
 * - Rows run on the top layer: switch → diode, then diode to diode across the row.
 * - Columns run on the bottom layer, switch to switch down the column.
 * - The bundle (phase 1, guided-lanes, `entry: "taps"`) picks every line up where it is:
 *   each column rises from its top switch on the bottom layer to a via above the keyboard and
 *   joins the bundle on top; each row joins from the row's last diode as the bundle runs down
 *   the keyboard's right edge. The bundle then carries all 8 lines into U1, the MCU stand-in.
 */
const ROWS = 4
const COLS = 4
const PITCH = 19.05 // standard key spacing
const sx = (c: number) => -62 + c * PITCH
const sy = (r: number) => 28 - r * PITCH
const k = (r: number, c: number) => r * COLS + c + 1

// MX-style switch: two plated pins and the three locating holes.
const PIN1 = { x: -3.81, y: 2.54 }
const PIN2 = { x: 2.54, y: 5.08 }
const Switch = (p: { name: string; x: number; y: number }) => (
  <chip
    name={p.name}
    pcbX={p.x}
    pcbY={p.y}
    footprint={
      <footprint>
        <platedhole portHints={["pin1"]} pcbX={PIN1.x} pcbY={PIN1.y} shape="circle" holeDiameter="1.5mm" outerDiameter="2.2mm" />
        <platedhole portHints={["pin2"]} pcbX={PIN2.x} pcbY={PIN2.y} shape="circle" holeDiameter="1.5mm" outerDiameter="2.2mm" />
        <hole pcbX={0} pcbY={0} diameter="4mm" />
        <hole pcbX={-5.08} pcbY={0} diameter="1.7mm" />
        <hole pcbX={5.08} pcbY={0} diameter="1.7mm" />
      </footprint>
    }
  />
)

/** Where each column comes up to the top layer, above the top row of keys. */
const VIA_Y = 39
export const columnVias = Array.from({ length: COLS }, (_, c) => ({ x: sx(c) + PIN1.x, y: VIA_Y }))

const matrix: ReactElement[] = []
for (let r = 0; r < ROWS; r++)
  for (let c = 0; c < COLS; c++) {
    const n = k(r, c)
    matrix.push(
      <Switch key={`sw${n}`} name={`SW${n}`} x={sx(c)} y={sy(r)} />,
      // Diode under the switch's pin 2: pin 1 on top, pin 2 below, on the row line.
      <diode key={`d${n}`} name={`D${n}`} footprint="0603" pcbX={sx(c) + PIN2.x} pcbY={sy(r) - 4.5} pcbRotation={-90} />,
      <trace key={`a${n}`} from={`.SW${n} > .pin2`} to={`.D${n} > .pin1`} routingPhaseIndex={0} />,
    )
  }
// Rows: diode to diode, left to right, on top. Columns: switch to switch, top to bottom, on the bottom layer.
// Every link is its own trace (no nets), so nothing can bypass the bundle.
for (let r = 0; r < ROWS; r++)
  for (let c = 0; c < COLS - 1; c++)
    matrix.push(<trace key={`r${r}-${c}`} from={`.D${k(r, c)} > .pin2`} to={`.D${k(r, c + 1)} > .pin2`} routingPhaseIndex={0} />)
for (let c = 0; c < COLS; c++)
  for (let r = 0; r < ROWS - 1; r++)
    matrix.push(<trace key={`c${c}-${r}`} from={`.SW${k(r, c)} > .pin1`} to={`.SW${k(r + 1, c)} > .pin1`} routingPhaseIndex={0} />)

/**
 * Phase 0: the links inside the matrix are straight lines between their pads, a stand-in for hand
 * routing so the example is fully deterministic. A link between two through-hole pins (a column)
 * goes on the bottom; anything touching an SMD pad (the diodes, so the rows) stays on top.
 * (The routing data names connections `source_trace_N`, so the layer can't come from the trace name.)
 */
const straightLinks = async (srj: any) => {
  const listeners: Record<string, ((e: any) => void)[]> = {}
  const padLayers = (q: any) => srj.obstacles.find((o: any) => o.circuitJsonMetadata?.pcb_port_id === q.pcb_port_id)?.layers ?? [q.layer]
  const traces = srj.connections.map((c: any) => {
    const layer = c.pointsToConnect.every((q: any) => padLayers(q).includes("bottom")) ? "bottom" : "top"
    return {
      type: "pcb_trace",
      pcb_trace_id: `${c.name}_link`,
      connection_name: c.name,
      route: c.pointsToConnect.map((q: any) => ({ route_type: "wire", x: q.x, y: q.y, width: 0.25, layer })),
    }
  })
  return {
    input: srj,
    isRouting: false,
    start: () => setTimeout(() => (listeners.complete ?? []).forEach((cb) => cb({ type: "complete", traces })), 0),
    stop: () => {},
    on: (ev: string, cb: (e: any) => void) => void (listeners[ev] ??= []).push(cb),
    solveSync: () => traces,
  }
}

// The bundle's members: SOIC-16 pins 1–4 take the columns, 5–8 the rows.
const links = [
  ...Array.from({ length: COLS }, (_, c) => (
    <trace key={`lc${c}`} name={`L_COL${c + 1}`} from={`.SW${k(0, c)} > .pin1`} to={`.U1 > .pin${c + 1}`} routingPhaseIndex={1} />
  )),
  ...Array.from({ length: ROWS }, (_, r) => (
    <trace key={`lr${r}`} name={`L_ROW${r + 1}`} from={`.D${k(r, COLS - 1)} > .pin2`} to={`.U1 > .pin${COLS + r + 1}`} routingPhaseIndex={1} />
  )),
]
const linkNames = [...Array.from({ length: COLS }, (_, c) => `L_COL${c + 1}`), ...Array.from({ length: ROWS }, (_, r) => `L_ROW${r + 1}`)]

export const matrixFixture: Fixture = {
  id: "MATRIX",
  title: "4 × 4 key matrix: rows on top, columns on the bottom, collected into the MCU",
  bundles: [
    {
      bus: "MATRIX",
      entry: "taps",
      vias: columnVias,
      maxUncoupled: "20mm",
      // Along the top of the keyboard (collecting the column vias), down its right edge (collecting
      // the rows), then into U1.
      path: [{ x: -72, y: 45 }, { x: 10, y: 45 }, { x: 10, y: -44 }, { x: 30, y: -44 }],
    },
  ],
  board: (phase) => (
    <board width="170mm" height="110mm">
      <autoroutingphase name="matrix-links" phaseIndex={0} algorithmFn={straightLinks} />
      {phase}
      {matrix}
      <chip name="U1" footprint="soic16" pcbX={36} pcbY={-44} />
      {links}
      <bus name="MATRIX" routingPhaseIndex={1} pcbTraceWidth="0.2mm" connections={linkNames} />
    </board>
  ),
}

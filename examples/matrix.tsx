import type { ReactElement } from "react"
import { PadRow, Pads, laneNames, type Fixture } from "./lib"

/**
 * A 4 × 4 key matrix with diodes. Inside the matrix, the switch-to-switch row and column chains are
 * left to tscircuit's normal autorouter (no phase). The 8 lines gather at a pad row on the matrix
 * edge (J1), and guided-lanes carries them to the MCU as one bundle at an exact pitch.
 */
const ROWS = 4
const COLS = 4
const PITCH = 19.05 // standard key spacing
const sx = (c: number) => -62 + c * PITCH
const sy = (r: number) => 24 - r * PITCH

const k = (r: number, c: number) => r * COLS + c + 1
const matrix: ReactElement[] = []
for (let r = 0; r < ROWS; r++)
  for (let c = 0; c < COLS; c++) {
    const n = k(r, c)
    matrix.push(
      <Pads key={`sw${n}`} name={`SW${n}`} x={sx(c)} y={sy(r)} pads={[{ x: -3.8, y: 2.5, w: 2, h: 2 }, { x: 2.5, y: 5, w: 2, h: 2 }]} />,
      <diode key={`d${n}`} name={`D${n}`} footprint="0603" pcbX={sx(c) + 5} pcbY={sy(r) - 4} pcbRotation={90} />,
      <trace key={`a${n}`} from={`.SW${n} > .pin2`} to={`.D${n} > .pin1`} />,
    )
  }

// Every link is its own explicit trace (no nets): a net would let the autorouter join a key
// straight to the MCU pin and bypass the bundle.
// Rows chain diode to diode, left to right, ending at the matrix edge pad J1.pin(1–4).
for (let r = 0; r < ROWS; r++) {
  for (let c = 0; c < COLS - 1; c++)
    matrix.push(<trace key={`r${r}-${c}`} from={`.D${k(r, c)} > .pin2`} to={`.D${k(r, c + 1)} > .pin2`} />)
  matrix.push(<trace key={`re${r}`} from={`.D${k(r, COLS - 1)} > .pin2`} to={`.J1 > .pin${ROWS - r}`} />)
}
// Columns chain switch to switch, top to bottom, ending at J1.pin(5–8).
for (let c = 0; c < COLS; c++) {
  for (let r = 0; r < ROWS - 1; r++)
    matrix.push(<trace key={`c${c}-${r}`} from={`.SW${k(r, c)} > .pin1`} to={`.SW${k(r + 1, c)} > .pin1`} />)
  matrix.push(<trace key={`ce${c}`} from={`.SW${k(ROWS - 1, c)} > .pin1`} to={`.J1 > .pin${ROWS + COLS - c}`} />)
}

const edgeNets = [...Array.from({ length: ROWS }, (_, i) => `ROW${ROWS - i}`), ...Array.from({ length: COLS }, (_, i) => `COL${COLS - i}`)]

// The bundle: each link declared as its own trace, J1 → MCU, in the lanes phase.
// SOIC-16 pins 1–8 run down its left side, so J1's bottom pin goes to pin 8.
const links = edgeNets.map((n, i) => <trace key={`l${i}`} name={`L_${n}`} from={`.J1 > .pin${i + 1}`} to={`.U1 > .pin${8 - i}`} />)

export const matrixFixture: Fixture = {
  id: "MATRIX",
  title: "4 × 4 key matrix: edge-to-MCU bundle",
  bundles: [{ bus: "MATRIX", path: [{ x: 16, y: -5 }, { x: 34, y: -5 }, { x: 34, y: 14 }, { x: 52, y: 14 }] }],
  board: (phase) => (
    <board width="160mm" height="90mm">
      {phase}
      {matrix}
      <PadRow name="J1" n={8} x={12} y={-5} />
      <chip name="U1" footprint="soic16" pcbX={57} pcbY={14} />
      {links}
      <bus name="MATRIX" routingPhaseIndex={1} pcbTraceWidth="0.2mm" connections={edgeNets.map((n) => `L_${n}`)} />
    </board>
  ),
}

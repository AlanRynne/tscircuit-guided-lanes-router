import type { ReactElement } from "react"
import { GroundPad, groundPour, type Fixture } from "./lib"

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
export const ROWS = 4
export const COLS = 4
const PITCH = 19.05 // standard key spacing
export const sx = (c: number) => -62 + c * PITCH
export const sy = (r: number) => 28 - r * PITCH
export const k = (r: number, c: number) => r * COLS + c + 1

// MX-style switch: two plated pins and the three locating holes.
export const PIN1 = { x: -3.81, y: 2.54 }
export const PIN2 = { x: 2.54, y: 5.08 }
export const Switch = (p: { name: string; x: number; y: number }) => (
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
export const straightLinks = async (srj: any) => {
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

/**
 * The bundles into U1, the MCU stand-in. Columns always come up through a via above the keyboard,
 * and rows always leave from their last (right-hand) diode.
 * - "bottom-right": U1 below the keyboard's right edge. One bundle runs along the top (columns), down
 *   the right edge (rows) and into U1.
 * - "top-right": U1 beside the top-right corner. Columns and rows arrive from different directions,
 *   so each gets its own bundle: columns along the top into pins 1–4, rows up the right edge into
 *   pins 5–8, one bundle tucked under the other.
 * Within a bundle, lines join in order along its path; the first to join runs farthest from the pads.
 */
type Corner = "bottom-right" | "top-right" | "gap"
interface MatrixBundle {
  bus: string
  /** U1 pin order, pin 1 first. */
  members: string[]
  path: { x: number; y: number }[]
  vias?: ({ x: number; y: number } | { x: number; y: number }[])[] | "auto"
  maxUncoupled?: string
  approach?: { x: number; y: number }[][]
}
const COL_NAMES = Array.from({ length: COLS }, (_, c) => `COL${c + 1}`)
const ROW_NAMES = Array.from({ length: ROWS }, (_, r) => `ROW${r + 1}`)
/**
 * "gap": everything collected between the first and second rows of keys, into U1 on the right.
 * - Columns already cross the gap on the bottom layer. With `vias: "auto"` the router sees that and
 *   gives each a via on its column line, just below the bundle, where it rises in (the lane starts at the row-2 switch, so its short bottom run lies
 *   along the column link it belongs to).
 * - Row 1 sits just above the gap and drops straight into the bundle from above.
 * - Rows 2–4 stay on top: out of their last diode, up just right of the keyboard (where the top layer
 *   is free), and into the bundle from below.
 */
const GAP_Y = 19
const GAP_JOIN_Y = 15.6 // where rows 2–4 turn in towards the bundle
const gapRowX = (r: number) => 2.5 + (r - 1) * 1.27
const rowY = (r: number) => sy(r) - 4.5 - 0.825 // the row line, through each diode's pin 2 (0603 pins sit 0.825 mm off centre)

const layouts: Record<Corner, { u1: { x: number; y: number }; bundles: MatrixBundle[]; colStartRow?: number }> = {
  gap: {
    u1: { x: 36, y: GAP_Y },
    colStartRow: 1,
    bundles: [
      {
        bus: "MATRIX",
        // North to south at U1: row 1 (joins from above), then the right-hand joiners in joining order.
        members: ["ROW1", ...COL_NAMES, "ROW2", "ROW3", "ROW4"],
        path: [{ x: -75, y: GAP_Y }, { x: 30, y: GAP_Y }],
        // The router places the column vias: their nets run on the bottom layer.
        vias: "auto",
        approach: [1, 2, 3].map((r) => [{ x: gapRowX(r), y: rowY(r) }, { x: gapRowX(r), y: GAP_JOIN_Y }]),
        // Row 4 runs ~55 mm up the right edge before it joins.
        maxUncoupled: "60mm",
      },
    ],
  },
  "bottom-right": {
    u1: { x: 36, y: -44 },
    bundles: [
      {
        bus: "MATRIX",
        members: [...COL_NAMES, ...ROW_NAMES],
        path: [{ x: -72, y: 45 }, { x: 10, y: 45 }, { x: 10, y: -44 }, { x: 30, y: -44 }],
        vias: columnVias,
      },
    ],
  },
  "top-right": {
    u1: { x: 36, y: 45 },
    bundles: [
      // Centred on U1's pins 1–4 and 5–8.
      { bus: "COLS", members: COL_NAMES, path: [{ x: -72, y: 47.54 }, { x: 30, y: 47.54 }], vias: columnVias },
      { bus: "ROWS", members: ROW_NAMES, path: [{ x: 10, y: -38 }, { x: 10, y: 42.46 }, { x: 30, y: 42.46 }] },
    ],
  },
}

const makeMatrixFixture = (id: string, corner: Corner): Fixture => {
  const L = layouts[corner]
  const order = L.bundles.flatMap((b) => b.members)
  const pin = (n: string) => order.indexOf(n) + 1
  const from = (n: string) => {
    const i = Number(n.slice(3)) - 1
    return n.startsWith("COL") ? `.SW${k(L.colStartRow ?? 0, i)} > .pin1` : `.D${k(i, COLS - 1)} > .pin2`
  }
  const links = order.map((n) => <trace key={n} name={`L_${n}`} from={from(n)} to={`.U1 > .pin${pin(n)}`} routingPhaseIndex={1} />)
  return {
    id,
    title: `4 × 4 key matrix: rows on top, columns on the bottom, collected into the MCU (${corner})`,
    bundles: L.bundles.map((b) => ({ bus: b.bus, entry: "taps" as const, vias: b.vias, maxUncoupled: b.maxUncoupled ?? "20mm", path: b.path, approach: b.approach })),
    board: (phase) => (
      <board width="170mm" height="110mm">
        <autoroutingphase name="matrix-links" phaseIndex={0} algorithmFn={straightLinks} />
        {phase}
        {matrix}
        <chip name="U1" footprint="soic16" pcbX={L.u1.x} pcbY={L.u1.y} />
        {/* Ground: J1 (the board's ground entry) and a pour on the bottom layer. */}
        <GroundPad name="J1" x={L.u1.x + 12} y={L.u1.y} />
        {groundPour([".J1 > .pin1"])}
        {links}
        {L.bundles.map((b) => (
          <bus key={b.bus} name={b.bus} routingPhaseIndex={1} pcbTraceWidth="0.2mm" connections={b.members.map((n) => `L_${n}`)} />
        ))}
      </board>
    ),
  }
}

export const matrixFixture = makeMatrixFixture("MATRIX", "bottom-right")
export const matrixTopRightFixture = makeMatrixFixture("MATRIX-TR", "top-right")
export const matrixGapFixture = makeMatrixFixture("MATRIX-GAP", "gap")

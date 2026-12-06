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

/** The switches, diodes and links; diodes on `diodeLayer` (on the bottom, the whole matrix can go there). */
function buildMatrix(diodeLayer: "top" | "bottom" = "top") {
  const matrix: ReactElement[] = []
  for (let r = 0; r < ROWS; r++)
    for (let c = 0; c < COLS; c++) {
      const n = k(r, c)
      matrix.push(
        <Switch key={`sw${n}`} name={`SW${n}`} x={sx(c)} y={sy(r)} />,
        // Diode under the switch's pin 2: pin 1 above, pin 2 below, on the row line (a bottom diode is
        // mirrored, so it turns the other way to keep that).
        <diode key={`d${n}`} name={`D${n}`} footprint="0603" pcbX={sx(c) + PIN2.x} pcbY={sy(r) - 4.5} pcbRotation={diodeLayer === "bottom" ? 90 : -90} layer={diodeLayer} />,
        <trace key={`a${n}`} from={`.SW${n} > .pin2`} to={`.D${n} > .pin1`} routingPhaseIndex={0} />,
      )
    }
  // Rows: diode to diode, left to right. Columns: switch to switch, top to bottom.
  // Every link is its own trace (no nets), so nothing can bypass the bundle.
  for (let r = 0; r < ROWS; r++)
    for (let c = 0; c < COLS - 1; c++)
      matrix.push(<trace key={`r${r}-${c}`} from={`.D${k(r, c)} > .pin2`} to={`.D${k(r, c + 1)} > .pin2`} routingPhaseIndex={0} />)
  for (let c = 0; c < COLS; c++)
    for (let r = 0; r < ROWS - 1; r++)
      matrix.push(<trace key={`c${c}-${r}`} from={`.SW${k(r, c)} > .pin1`} to={`.SW${k(r + 1, c)} > .pin1`} routingPhaseIndex={0} />)
  return matrix
}

/**
 * Phase 0: the links inside the matrix are straight lines between their pads, a stand-in for hand
 * routing so the example is fully deterministic. A link between two through-hole pins (a column)
 * goes on the bottom; anything touching an SMD pad (the diodes, so the rows) stays on top.
 * (The routing data names connections `source_trace_N`, so the layer can't come from the trace name.)
 */
export const straightLinks = (opts: { jump?: number } = {}) => async (srj: any) => {
  const listeners: Record<string, ((e: any) => void)[]> = {}
  const padLayers = (q: any) => srj.obstacles.find((o: any) => o.circuitJsonMetadata?.pcb_port_id === q.pcb_port_id)?.layers ?? [q.layer]
  const links = srj.connections.map((c: any) => ({
    name: c.name,
    pts: c.pointsToConnect as any[],
    layer: c.pointsToConnect.every((q: any) => padLayers(q).includes("bottom")) ? "bottom" : "top",
  }))
  const wire = (q: any, layer: string) => ({ route_type: "wire", x: q.x, y: q.y, width: 0.25, layer })
  const traces = links.map((l: any) => {
    const [a, b] = l.pts
    let route: any[] = l.pts.map((q: any) => wire(q, l.layer))
    // With a jump length: a horizontal link that crosses a vertical one on its layer hops over it on
    // the other layer, through two vias `jump` apart, centred on the crossing.
    if (opts.jump && l.pts.length === 2 && Math.abs(a.y - b.y) < 1e-6) {
      const other = l.layer === "top" ? "bottom" : "top"
      const xs = links
        .filter((m: any) => m !== l && m.layer === l.layer && m.pts.length === 2 && Math.abs(m.pts[0].x - m.pts[1].x) < 1e-6)
        .filter((m: any) => (m.pts[0].x - a.x) * (m.pts[0].x - b.x) < 0 && (m.pts[0].y - a.y) * (m.pts[1].y - a.y) < 0)
        .map((m: any) => m.pts[0].x)
        .sort((u: number, v: number) => (u - v) * Math.sign(b.x - a.x))
      if (xs.length) {
        const s = Math.sign(b.x - a.x)
        route = [wire(a, l.layer)]
        for (const x of xs) {
          const v1 = { x: x - (s * opts.jump) / 2, y: a.y }
          const v2 = { x: x + (s * opts.jump) / 2, y: a.y }
          route.push(wire(v1, l.layer), { route_type: "via", x: v1.x, y: v1.y, from_layer: l.layer, to_layer: other }, wire(v1, other))
          route.push(wire(v2, other), { route_type: "via", x: v2.x, y: v2.y, from_layer: other, to_layer: l.layer }, wire(v2, l.layer))
        }
        route.push(wire(b, l.layer))
      }
    }
    return { type: "pcb_trace", pcb_trace_id: `${l.name}_link`, connection_name: l.name, route }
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
type Corner = "bottom-right" | "top-right" | "gap" | "sketch" | "auto"
interface MatrixBundle {
  bus: string
  /** U1 pin order, pin 1 first. */
  members: string[]
  path: { x: number; y: number }[]
  vias?: ({ x: number; y: number } | { x: number; y: number }[])[] | "auto"
  maxUncoupled?: string
  approach?: { x: number; y: number }[][]
  branches?: { x: number; y: number }[][]
  tree?: "auto"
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

/**
 * "sketch": the hand-sketched tree from DIRECT-SKETCH, used as drawn, on the matrix: the trunk through
 * the gap, a run under row 2 that turns up a channel, a run under row 3 that turns up the next one, and
 * a climb up the last channel. On top the tree would cross every row, so the whole matrix moves to the
 * bottom (diodes too) and each row hops over the columns it crosses through two vias; the top is left
 * to the bundle, the bottom pour fills in around the matrix and through the hops.
 * Every line comes up through a via where it leaves for the tree: columns onto the trunk (as in
 * "gap"), row 1 into it from above, rows 2–4 from the diode nearest a branch: row 2 (column 1) into
 * the first climb, row 3 (column 2) into the second, row 4 (column 3) into the last.
 */
const SKETCH_BRANCHES = [
  [{ x: -75, y: -3.5 }, { x: -53.5, y: -3.5 }, { x: -53.5, y: GAP_Y }],
  [{ x: -72, y: -22 }, { x: -35, y: -22 }, { x: -35, y: GAP_Y }],
  // 4 mm longer than drawn: row 4's line runs below the sketch's end, and its diodes can't exit upwards
  // (each sits right under its switch's pin 2).
  [{ x: -16, y: -36 }, { x: -16, y: GAP_Y }],
]
/** Length of a row's hop over a column (matrix on the bottom): room for the pour between via and column. */
const JUMP = 3
const SKETCH_ROW_START = [COLS - 1, 0, 1, 2] // the diode (column) each row leaves from

interface Layout {
  u1: { x: number; y: number }
  bundles: MatrixBundle[]
  colStartRow?: number
  rowStartCol?: number[]
  /** The whole matrix on the bottom (diodes too), each row hopping over the columns it crosses. */
  matrixOnBottom?: boolean
}
const layouts: Record<Corner, Layout> = {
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
  auto: {
    u1: { x: 36, y: GAP_Y },
    colStartRow: 1,
    bundles: [
      {
        bus: "MATRIX",
        members: ["ROW1", ...COL_NAMES, "ROW2", "ROW3", "ROW4"],
        // One guide line through the gap; the planner finds the tree, and each column's via on its own copper.
        path: [{ x: -75, y: GAP_Y }, { x: 30, y: GAP_Y }],
        tree: "auto",
        vias: "auto",
        maxUncoupled: "20mm",
      },
    ],
  },
  sketch: {
    u1: { x: 36, y: GAP_Y },
    matrixOnBottom: true,
    colStartRow: 1,
    rowStartCol: SKETCH_ROW_START,
    bundles: [
      {
        bus: "MATRIX",
        // U1 wired in the order the tree delivers: each row's branch merges between two columns' vias.
        members: ["ROW1", "COL1", "ROW2", "COL2", "ROW3", "COL3", "ROW4", "COL4"],
        path: [{ x: -75, y: GAP_Y }, { x: 30, y: GAP_Y }],
        branches: SKETCH_BRANCHES,
        vias: "auto",
        maxUncoupled: "10mm",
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
    return n.startsWith("COL") ? `.SW${k(L.colStartRow ?? 0, i)} > .pin1` : `.D${k(i, L.rowStartCol?.[i] ?? COLS - 1)} > .pin2`
  }
  const links = order.map((n) => <trace key={n} name={`L_${n}`} from={from(n)} to={`.U1 > .pin${pin(n)}`} routingPhaseIndex={1} />)
  return {
    id,
    title: L.matrixOnBottom
      ? `4 × 4 key matrix all on the bottom, rows hopping the columns, collected on top into the MCU (${corner})`
      : `4 × 4 key matrix: rows on top, columns on the bottom, collected into the MCU (${corner})`,
    bundles: L.bundles.map((b) => ({ bus: b.bus, entry: "taps" as const, vias: b.vias, maxUncoupled: b.maxUncoupled ?? "20mm", path: b.path, approach: b.approach, branches: b.branches, tree: b.tree })),
    board: (phase) => (
      <board width="170mm" height="110mm">
        <autoroutingphase name="matrix-links" phaseIndex={0} algorithmFn={straightLinks({ jump: L.matrixOnBottom ? JUMP : undefined })} />
        {phase}
        {buildMatrix(L.matrixOnBottom ? "bottom" : "top")}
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
export const matrixSketchFixture = makeMatrixFixture("MATRIX-SKETCH", "sketch")
export const matrixAutoFixture = makeMatrixFixture("MATRIX-AUTO", "auto")

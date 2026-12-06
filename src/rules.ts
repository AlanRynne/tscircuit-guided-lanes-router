import { type Pt, segSegDist } from "./geometry"
import type { SimpleRouteJsonInput } from "./types"

/**
 * Design rules, read from tscircuit. Rule: zero drift. Wherever tscircuit has a value the router uses
 * exactly it, and where the routing data leaves a rule unset the router falls back to the default that
 * @tscircuit/checks (the DRC) applies, so a route the router accepts is a route the DRC accepts.
 * `tests/drift.test.tsx` measures each rule against the DRC on every fixture.
 */

/**
 * The defaults @tscircuit/checks 0.0.286 applies when the board leaves a rule unset (its `jlcMinTolerances`,
 * which tscircuit core also writes onto every `<board>`), in mm.
 */
export const DRC_DEFAULTS = {
  traceToPad: 0.1,
  traceToHole: 0.2,
  padToPad: 0.1,
  boardEdge: 0.2,
  viaHoleToViaHole: 0.1,
  viaPadDiameter: 0.3,
  viaHoleDiameter: 0.2,
} as const

/** Every rule the router routes by, resolved for one routing phase. Lengths in mm. */
export interface BoardRules {
  /** Trace to another net's trace, edge to edge. tscircuit has no board rule of its own: the DRC uses the trace-to-pad clearance. */
  traceToTrace: number
  /** Trace to another net's pad, edge to edge (`minTraceToPadEdgeClearance`). */
  traceToPad: number
  /** Trace to a non-plated hole's edge (`minTraceToHoleEdgeClearance`). */
  traceToHole: number
  /** Via to another net's trace: the DRC uses the trace-to-pad clearance. */
  viaToTrace: number
  /** Via to another net's pad (`minViaEdgeToPadEdgeClearance`, else `minPadEdgeToPadEdgeClearance`). */
  viaToPad: number
  /** Via copper to another net's via copper (`minPadEdgeToPadEdgeClearance`). */
  viaToVia: number
  /** Via hole edge to via hole edge (`minViaHoleEdgeToViaHoleEdgeClearance`). */
  viaHoleToViaHole: number
  /** Copper to the board edge (`minBoardEdgeClearance`). */
  boardEdge: number
  /** Smallest via pad and hole (`minViaPadDiameter`, `minViaHoleDiameter`): the size of every via the router places unless the config asks for larger. */
  viaPadDiameter: number
  viaHoleDiameter: number
  /** Diameter assumed for an earlier phase's via that doesn't state one (as tscircuit core assumes). */
  existingViaDiameter: number
  /** The board outline, counter-clockwise or clockwise; the routing bounds when tscircuit sends none (it omits a rectangle equal to them). */
  outline: Pt[]
  layerCount: number
  allowViaInPad: boolean
}

/** The routing data's rule fields, including those `SimpleRouteJsonInput` leaves out. */
type SrjRules = SimpleRouteJsonInput & {
  minViaEdgeToPadEdgeClearance?: number
  minViaHoleEdgeToViaHoleEdgeClearance?: number
  minPadEdgeToPadEdgeClearance?: number
  minBoardEdgeClearance?: number
  minViaPadDiameter?: number
  minViaDiameter?: number
  minViaHoleDiameter?: number
  allowViaInPad?: boolean
  outline?: Pt[]
}

/** The rules of one routing phase, from its routing data, with the DRC's defaults where a rule is unset. */
export function boardRules(srj: SimpleRouteJsonInput): BoardRules {
  const s = srj as SrjRules
  const traceToPad = s.minTraceToPadEdgeClearance ?? DRC_DEFAULTS.traceToPad
  const padToPad = s.minPadEdgeToPadEdgeClearance ?? DRC_DEFAULTS.padToPad
  const b = s.bounds
  return {
    traceToTrace: traceToPad,
    traceToPad,
    traceToHole: s.minTraceToHoleEdgeClearance ?? DRC_DEFAULTS.traceToHole,
    viaToTrace: traceToPad,
    viaToPad: s.minViaEdgeToPadEdgeClearance ?? padToPad,
    viaToVia: padToPad,
    viaHoleToViaHole: s.minViaHoleEdgeToViaHoleEdgeClearance ?? DRC_DEFAULTS.viaHoleToViaHole,
    boardEdge: s.minBoardEdgeClearance ?? DRC_DEFAULTS.boardEdge,
    viaPadDiameter: s.minViaPadDiameter ?? s.minViaDiameter ?? DRC_DEFAULTS.viaPadDiameter,
    viaHoleDiameter: s.minViaHoleDiameter ?? DRC_DEFAULTS.viaHoleDiameter,
    existingViaDiameter: s.minViaPadDiameter ?? s.minViaDiameter ?? 0.6,
    outline: s.outline && s.outline.length >= 3
      ? s.outline.map((q) => ({ x: q.x, y: q.y }))
      : [{ x: b.minX, y: b.minY }, { x: b.maxX, y: b.minY }, { x: b.maxX, y: b.maxY }, { x: b.minX, y: b.maxY }],
    layerCount: s.layerCount,
    allowViaInPad: s.allowViaInPad ?? false,
  }
}

/** Whether `p` lies inside the polygon (even-odd rule). */
export function pointInPolygon(p: Pt, poly: Pt[]): boolean {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!
    const b = poly[j]!
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside
  }
  return inside
}

/**
 * How far copper centred on segment a-b, of the given width, keeps from the board edge: negative when
 * any of it is outside the outline. Measured as @tscircuit/checks does, from the centreline to each edge.
 */
export function edgeClearance(a: Pt, b: Pt, width: number, outline: Pt[]): number {
  let d = Infinity
  for (let i = 0; i < outline.length; i++) d = Math.min(d, segSegDist(a, b, outline[i]!, outline[(i + 1) % outline.length]!))
  const inside = pointInPolygon(a, outline) && pointInPolygon(b, outline)
  return inside ? d - width / 2 : -(d + width / 2)
}

/** The bounding box of an outline. */
export const outlineBox = (outline: Pt[]) => ({
  minX: Math.min(...outline.map((q) => q.x)),
  maxX: Math.max(...outline.map((q) => q.x)),
  minY: Math.min(...outline.map((q) => q.y)),
  maxY: Math.max(...outline.map((q) => q.y)),
})

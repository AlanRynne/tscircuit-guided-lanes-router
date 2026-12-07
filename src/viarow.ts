import { type Pt, add, dist, mul, norm, perpLeft, pointSegDist, segSegDist } from "./geometry"
import type { GuidedLanesReport, GuidedPt } from "./types"
import { type Stackup, viaBarrelLength } from "./stackup"

/**
 * Via rows: where a bundle changes copper layer, every lane drops through its own via, in one row across
 * the bundle, or in a staggered pattern of two or three rows when the pitch is tighter than a via needs.
 * A staggered row widens the bundle locally: the lanes fan out with 45° jogs (outermost first), pass the
 * vias, and fan back in to their exact pitch. Lane order never changes.
 *
 * This file is Phase 3's shared contract (brief H): stage 1 (src/router.ts), split bundles (I) and the
 * layer-aware planners (K) all place rows through `placeViaRow`, so they agree on the geometry.
 */

export interface ViaRowInput {
  /** The layer-change vertex (on the bundle's centreline) and the path direction there. */
  at: Pt
  dir: Pt
  /** Lane offsets from the centreline (+ left of `dir`), in lane order, `pitch` apart. */
  lanes: { name: string; offset: number }[]
  pitch: number
  /** Via pad and hole diameters, from the board's rules (zero drift: `ResolvedBundle.viaDiameter`/`viaHoleDiameter`). */
  via: { pad: number; hole: number }
  /** Edge-to-edge clearances from the board's rules (`BoardRules.viaToVia`, `viaHoleToViaHole`, `viaToTrace`). */
  clearance: { viaToVia: number; holeToHole: number; viaToTrace: number }
  /** The layers the row changes from and to. */
  from: string
  to: string
  /** The lanes' trace width. */
  width: number
  /** Least trace-to-trace gap inside the bundle, edge to edge. Default `clearance.viaToTrace`. */
  traceGap?: number
  /** Least segment length (stage 1's `minSegmentLength(width)`). Default max(1.5·width, 0.2). */
  minSegment?: number
}

export interface ViaRowLane {
  lane: string
  /**
   * The lane across the row, from where it leaves its offset line to where it rejoins it: `pts[0]` lies
   * `length / 2` before `at` along `dir`, the last point as far after it. `pts[via]` is the via; segments
   * before it run on `from`, after it on `to`. Consecutive points are distinct; collinear ends are kept.
   */
  pts: Pt[]
  via: number
}

export interface ViaRow {
  /** One per lane, in lane order. */
  vias: { lane: string; at: Pt }[]
  /** 1, or 2 / 3 staggered rows when the pitch is under via pad + viaToVia (or a trace can't pass a via at it). */
  rows: 1 | 2 | 3
  /** Path length the row takes along `dir`: fan-out, the rows, fan-in. Centred on `at`. */
  length: number
  /** The bundle's half width across the row, copper edge from the centreline (for the fit check and the relax envelope). */
  halfWidth: number
  /** Lateral lane pitch inside the row (the bundle's pitch when it isn't widened). */
  rowPitch: number
  /** Each lane's polyline across the row. */
  lanes: ViaRowLane[]
}

const EPS = 1e-9

/** The copper layer names of an n-layer board, top to bottom, as tscircuit names them. */
export const copperLayers = (n: number): string[] =>
  Array.from({ length: Math.max(1, n) }, (_, i) => (i === 0 ? "top" : i === n - 1 ? "bottom" : `inner${i}`))

/** One layer change of a guide: the vertex, its index in the polyline, and the layers either side. */
export interface LayerChange {
  at: Pt
  index: number
  from: string
  to: string
}

/**
 * The layer of each vertex of a guide (shared contract: a vertex's `layer` holds until the next vertex that
 * names another; the first vertex's is `base` unless it names one), and where it changes.
 */
export function layerChanges(path: readonly GuidedPt[], base: string): { layers: string[]; changes: LayerChange[] } {
  const layers: string[] = []
  const changes: LayerChange[] = []
  path.forEach((p, i) => {
    const prev = i === 0 ? base : layers[i - 1]!
    const here = p.layer ?? prev
    layers.push(here)
    if (i > 0 && here !== prev) changes.push({ at: { x: p.x, y: p.y }, index: i, from: prev, to: here })
  })
  return { layers, changes }
}

/**
 * Place a via row (see the file comment). Rows: one when pitch ≥ pad + viaToVia (and hole + holeToHole) and a
 * trace may pass a via at the pitch; otherwise the lanes are spread to a row pitch P at which a trace passes a
 * via (pad/2 + width/2 + viaToTrace, centre to centre) and the vias take 2 or 3 staggered rows, the smallest
 * count r with r·P ≥ pad + viaToVia. Lane i's via sits in row i mod r. Every gap inside the row is checked
 * before it is returned, and the margins grow until all hold.
 */
export function placeViaRow(input: ViaRowInput): ViaRow {
  const u = norm(input.dir)
  const n = perpLeft(u)
  const w = input.width
  const { pad, hole } = input.via
  const { viaToVia, holeToHole, viaToTrace } = input.clearance
  const traceGap = input.traceGap ?? viaToTrace
  const lmin = input.minSegment ?? Math.max(1.5 * w, 0.2)
  const N = input.lanes.length
  const p = input.pitch
  /** Centre to centre: via to via, via to a passing trace, and two traces jogging side by side at 45°. */
  const viaGap = Math.max(pad + viaToVia, hole + holeToHole)
  const passGap = pad / 2 + w / 2 + viaToTrace
  const centre = N ? input.lanes.reduce((s, l) => s + l.offset, 0) / N : 0

  let rows: 1 | 2 | 3 = 1
  let P = p
  if (N > 1 && (p < viaGap - EPS || p < passGap - EPS)) {
    P = Math.max(p, passGap)
    rows = 2 * P >= viaGap - EPS ? 2 : 3
    if (rows * P < viaGap - EPS) P = viaGap / rows
    if (P > p + EPS) {
      // Spread lanes jog at 45°: side by side they are P/√2 apart, and the shortest jog must be a whole segment.
      P = Math.max(P, Math.SQRT2 * (w + traceGap), p + (N % 2 === 0 ? Math.SQRT2 * lmin : lmin / Math.SQRT2))
    }
    // Spreading for the jogs can leave room for the vias side by side: then one row is shortest.
    if (P >= viaGap - EPS) rows = 1
  }
  const spread = P > p + EPS
  const D = input.lanes.map((_, i) => centre + (i - (N - 1) / 2) * P)
  const d = input.lanes.map((l) => l.offset)
  const fan = spread ? Math.max(...D.map((x, i) => Math.abs(x - d[i]!))) : 0
  // Rows along u: neighbouring lanes sit in neighbouring rows, P apart across, s apart along.
  let s = rows > 1 ? Math.sqrt(Math.max(0, viaGap * viaGap - P * P)) : 0
  let m = spread ? lmin : Math.max(lmin, pad / 2 + viaToTrace)

  const build = () => {
    const span = (rows - 1) * s
    const tRow = (k: number) => -span / 2 + k * s
    const tA = tRow(0) - m
    const tB = tRow(rows - 1) + m
    const T0 = tA - fan
    const T1 = tB + fan
    const at = (t: number, y: number) => add(input.at, add(mul(u, t), mul(n, y)))
    const lanes: ViaRowLane[] = input.lanes.map((l, i) => {
      const dd = d[i]!
      const DD = D[i]!
      const shift = Math.abs(DD - dd)
      const tv = tRow(i % rows)
      const raw: Pt[] =
        shift > EPS
          ? [at(T0, dd), at(tA - shift, dd), at(tA, DD), at(tv, DD), at(tB, DD), at(tB + shift, dd), at(T1, dd)]
          : [at(T0, dd), at(tv, dd), at(T1, dd)]
      const via = raw[shift > EPS ? 3 : 1]!
      const pts = raw.filter((q, k) => k === 0 || dist(q, raw[k - 1]!) > 1e-9)
      return { lane: l.name, pts, via: pts.indexOf(via) }
    })
    return { lanes, length: T1 - T0 }
  }

  /** The first gap inside the row that breaks a rule, or undefined. */
  const broken = (lanes: ViaRowLane[]): "row" | "margin" | undefined => {
    const vias = lanes.map((l) => l.pts[l.via]!)
    for (let i = 0; i < N; i++)
      for (let k = i + 1; k < N; k++) if (dist(vias[i]!, vias[k]!) < viaGap - 1e-7) return "row"
    const segs = lanes.map((l) => l.pts.slice(0, -1).map((a, j) => ({ a, b: l.pts[j + 1]!, layer: j < l.via ? input.from : input.to })))
    for (let i = 0; i < N; i++)
      for (let k = 0; k < N; k++) {
        if (i === k) continue
        for (const sg of segs[k]!) if (pointSegDist(vias[i]!, sg.a, sg.b) < passGap - 1e-7) return "margin"
        if (k < i) continue
        for (const a of segs[i]!)
          for (const b of segs[k]!) if (a.layer === b.layer && segSegDist(a.a, a.b, b.a, b.b) < w + traceGap - 1e-7) return "margin"
      }
    return undefined
  }

  let out = build()
  for (let tries = 0; tries < 200; tries++) {
    const why = broken(out.lanes)
    if (!why) break
    if (why === "row") s += 0.05
    else m += 0.05
    out = build()
  }
  const reach = Math.max(pad, w) / 2
  const halfWidth = N ? Math.max(...D.map((x) => Math.abs(x) + reach), ...d.map((x) => Math.abs(x) + w / 2)) : 0
  return {
    vias: out.lanes.map((l) => ({ lane: l.lane, at: l.pts[l.via]! })),
    rows,
    length: out.length,
    halfWidth,
    rowPitch: P,
    lanes: out.lanes,
  }
}

/**
 * With a stackup: each lane's via barrels (`LaneReport.viaLength`), and the bundle's skew with them added
 * (`BundleReport.skewWithVias`). `length` stays planar; `skew` counts each via as tscircuit's DRC does (a fixed DRC_VIA_LENGTH).
 */
export function addViaLengths(report: GuidedLanesReport, stackup: Stackup | undefined): void {
  if (!stackup) return
  for (const b of report.bundles) {
    if (!b.lanes.some((l) => l.vias?.length)) continue
    for (const l of b.lanes) l.viaLength = (l.vias ?? []).reduce((s, v) => s + viaBarrelLength(stackup, v.from, v.to), 0)
    const total = b.lanes.map((l) => l.length + (l.viaLength ?? 0))
    b.skewWithVias = Math.max(...total) - Math.min(...total)
  }
}

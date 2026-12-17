import { type Pt, add, dir, dist, dot, mul, perpLeft, pointSegDist, polylineLength, sub } from "./geometry"
import { fail, fmt, type ResolvedBundle } from "./bundle"
import { placeViaRow, type LayerChange, type ViaRow } from "./viarow"
import type { LineChange } from "./line-layers"

/**
 * Stage 1's via-row pass (refactor step C): at each layer change of a line (the trunk or a branch), every lane
 * running on that line there drops through its via (src/viarow.ts), spliced into its straight. A lane that joins
 * the line later (a tap past the row) starts on the line's new layer, so it takes no via; it must not join within
 * the row. Splices into each lane's `core` in place, as stage 1 did inline.
 */

/** What the pass needs of a lane: its name and its core polyline (spliced in place). */
export interface RowLane {
  name: string
  core: Pt[]
}

/** One line of the tree as the pass sees it. */
export interface RowLine {
  /** The line's (virtual) centreline the lanes are offset from. */
  centre: Pt[]
  /** The lanes the line carries, in order across it. */
  block: string[]
  /** A lane's offset from the centreline (+ left), given its place in the block. */
  offset: (name: string, inBlock: number) => number
}

export interface ViaRowsInput {
  rb: ResolvedBundle
  /** Every layer change to place a row at, with its line (0 = the trunk). */
  changes: { ni: number; ch: LayerChange | LineChange }[]
  line: (ni: number) => RowLine
  lanes: RowLane[]
  pitch: number
  width: number
  minSegment: number
}

export interface ViaRowsResult {
  rows: (ViaRow & LayerChange & { node: number })[]
  /** Each lane's row vias, in order along it. */
  rowVias: Map<string, LayerChange[]>
  /** Each lane's extra length from its row's jogs (by lane index). */
  rowExtra: number[]
}

export function placeViaRows(input: ViaRowsInput): ViaRowsResult {
  const { rb, lanes: built, pitch: p, width: w, minSegment: lmin } = input
  const rows: ViaRowsResult["rows"] = []
  const rowVias = new Map<string, LayerChange[]>(built.map((x) => [x.name, []]))
  const rowExtra = built.map(() => 0)
  const builtIx = new Map(built.map((x, li) => [x.name, li]))
  for (const { ni, ch } of input.changes) {
    const at = ni === 0 ? `via row at ${fmt(ch.at)}` : `via row on branch ${ni - 1} at ${fmt(ch.at)}`
    const { centre: V, block, offset } = input.line(ni)
    const k = V.findIndex((a, i) => i < V.length - 1 && pointSegDist(ch.at, a, V[i + 1]!) < 1e-6)
    if (k < 0) fail("SEGMENT_TOO_SHORT", rb, `the layer change at ${fmt(ch.at)} falls inside a corner cut; move it onto a straight`, at)
    const u = dir(V[k]!, V[k + 1]!)
    const n = perpLeft(u)
    // Lanes on this line at the change: their cores pass the change's cross-section at their offset.
    const here = block
      .map((name, bi) => ({ name, offset: offset(name, bi) }))
      .filter((l) => {
        const x = built[builtIx.get(l.name)!]!
        const P = add(ch.at, mul(n, l.offset))
        return x.core.some((a, i) => i < x.core.length - 1 && pointSegDist(P, a, x.core[i + 1]!) < 1e-6 && dist(P, x.core[0]!) > 1e-6)
      })
    if (!here.length) fail("SEGMENT_TOO_SHORT", rb, `no lane runs on the line at the layer change at ${fmt(ch.at)}: the lanes join the line after it or have left it for their pads before it (taps, or the stubs at a direct end); move it along the path to where the lanes run`, at)
    const row = placeViaRow({
      at: ch.at,
      dir: u,
      lanes: here,
      pitch: p,
      via: { pad: rb.viaDiameter, hole: rb.viaHoleDiameter },
      clearance: { viaToVia: rb.rules.viaToVia, holeToHole: rb.rules.viaHoleToViaHole, viaToTrace: rb.rules.viaToTrace },
      from: ch.from,
      to: ch.to,
      width: w,
      traceGap: rb.clearance,
      minSegment: lmin,
    })
    rows.push({ ...row, ...ch, node: ni })
    // The lanes' cores before this row is spliced into them (the search below reads them).
    const cores0 = new Map(here.map((l) => [l.name, [...built[builtIx.get(l.name)!]!.core]]))
    // Lanes that join this line after the change: where they join (along the line), if beside the row.
    const joins = block.flatMap((name) => {
      if (here.some((l) => l.name === name)) return []
      const x = built[builtIx.get(name)!]!
      return Math.abs(dot(sub(x.core[0]!, ch.at), n)) < (block.length * p) / 2 + p ? [{ name, t: dot(sub(x.core[0]!, ch.at), u) }] : []
    })
    const clash = (c: number, t: number) => t > c - row.length / 2 - lmin && t < c + row.length / 2 + lmin
    // Where along this straight the row would fit (brief D-019): every lane running here straight for the row's
    // length plus the minimum either side, and no lane joining beside it. The nearest such spot becomes a
    // mechanical fix (the layer change moves there); with none, the refusal says the row fits nowhere here.
    const refuse = (detail: string): never => {
      const lim = [dot(sub(V[k]!, ch.at), u), dot(sub(V[k + 1]!, ch.at), u)]
      let lo = Math.min(...lim)
      let hi = Math.max(...lim)
      for (const l of here) {
        const core = cores0.get(l.name)!
        const P = add(ch.at, mul(n, l.offset))
        const i = core.findIndex((a, j) => j < core.length - 1 && pointSegDist(P, a, core[j + 1]!) < 1e-6)
        if (i < 0) {
          lo = hi
          break
        }
        const ts = [dot(sub(core[i]!, ch.at), u), dot(sub(core[i + 1]!, ch.at), u)]
        lo = Math.max(lo, Math.min(...ts))
        hi = Math.min(hi, Math.max(...ts))
      }
      const need = row.length + 2 * lmin
      const half = need / 2 + 0.01
      let to: number | undefined
      for (let step = 0; hi > lo && step * 0.05 <= Math.max(Math.abs(lo), Math.abs(hi)); step++)
        for (const c of step ? [step * 0.05, -step * 0.05] : [0]) {
          if (to !== undefined || c - half < lo || c + half > hi || joins.some((j) => clash(c, j.t))) continue
          to = c
        }
      const free = Math.max(0, hi - lo)
      if (to !== undefined && Math.abs(to) < 1e-9) fail("SEGMENT_TOO_SHORT", rb, `${detail}. Move the layer change along the straight, or lengthen it`, at)
      if (to === undefined) {
        const why = free < need ? `the lanes run straight together for ${free.toFixed(3)} mm at most here, and the row needs ${need.toFixed(3)} mm` : `lanes join the line all along the ${free.toFixed(3)} mm where the others run straight`
        fail("SEGMENT_TOO_SHORT", rb, `${detail}. It fits nowhere on this straight: ${why}; put the layer change on a longer straight`, at)
      }
      const c = to!
      const P = add(ch.at, mul(u, c))
      fail("SEGMENT_TOO_SHORT", rb, `${detail}. It fits ${Math.abs(c).toFixed(2)} mm ${c > 0 ? "further along" : "back along"} the guide, at ${fmt(P)}`, at, {
        guideEdit: { why: `move the layer change ${Math.abs(c).toFixed(2)} mm ${c > 0 ? "along" : "back along"} the guide to ${fmt(P)}, where every lane runs straight for the via row`, moves: [{ from: ch.at, to: P }] },
      })
      throw new Error("unreachable")
    }
    // A lane that joins this line after the change must join clear of the row.
    for (const j of joins)
      if (clash(0, j.t)) refuse(`lane ${j.name} joins within the via row (${row.length.toFixed(3)} mm, plus ${lmin.toFixed(3)} mm either side); move its tap or the layer change`)
    here.forEach((l, ri) => {
      const li = builtIx.get(l.name)!
      const x = built[li]!
      const rl = row.lanes[ri]!
      const A = rl.pts[0]!
      const B = rl.pts[rl.pts.length - 1]!
      const j = x.core.findIndex((a, i) => i < x.core.length - 1 && pointSegDist(A, a, x.core[i + 1]!) < 1e-6 && pointSegDist(B, a, x.core[i + 1]!) < 1e-6)
      const room = j < 0 ? -1 : Math.min(dist(x.core[j]!, A), dist(B, x.core[j + 1]!))
      if (room < lmin - 1e-9)
        refuse(`the via row needs ${row.length.toFixed(3)} mm of straight on every lane${row.rows > 1 ? ` (${row.rows} staggered rows)` : ""}, plus ${lmin.toFixed(3)} mm either side; lane ${x.name} ${j < 0 ? "bends, joins or ends within it" : `has ${Math.max(0, room).toFixed(3)} mm to spare`}`)
      x.core.splice(j + 1, 0, ...rl.pts)
      rowVias.get(x.name)!.push({ ...ch, at: rl.pts[rl.via]! })
      rowExtra[li]! += polylineLength(rl.pts) - row.length
    })
  }
  // Each lane's row vias in order along it (a branch's rows come before the trunk's).
  for (const x of built) {
    const pos = (v: LayerChange) => x.core.findIndex((q) => dist(q, v.at) < 1e-9)
    rowVias.get(x.name)!.sort((a, b) => pos(a) - pos(b))
  }
  return { rows, rowVias, rowExtra }
}

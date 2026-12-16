import { type Pt, add, dir, dist, dot, mul, perpLeft, polylineLength, sub } from "./geometry"
import { fail, type CopperSeg, type Pad, type ResolvedBundle } from "./bundle"
import { along } from "./order"
import { isGuard } from "./guard"
import { SwapLayoutError, cutAcross, groupSections, placePairCross, placeSwapBlock } from "./swap"
import type { LayerChange } from "./viarow"
import type { SwapOptions, SwapReport } from "./types"

/**
 * Stage 1's lane-swap pass (refactor step C). The lanes were built in the start's order to virtual ends. Each
 * line of the tree, leaves first, now sorts the lanes it carries into the far end's order with a swap block
 * (src/swap.ts) on its first straight with room after its last joiner; a line without room passes them on and
 * its parent sorts them. A block cuts every lane of its line square across one straight and splices in the
 * block's lanes: the lane arriving in slot i leaves in slot target[i], on the tail of the lane that was built
 * there. Splices each lane's `core`, `eStub`, real end and the `rowVias`/`rowExtra` it is given in place, as
 * stage 1 did inline.
 */

/** What the pass needs of a lane. */
export interface SwapLane<S> {
  name: string
  core: Pt[]
  eStub: S
  lane: { end: Pad; endPads: Pad[] }
}

/** Where the far end is wired: each lane's real end pad(s), and the connections in slot order there. */
export interface SwapEnds {
  real: Map<string, { end: Pad; endPads: Pad[] }>
  endOrder: string[]
}

export interface SwapPassInput<S, L extends SwapLane<S>> {
  rb: ResolvedBundle
  ends: SwapEnds
  options: SwapOptions
  /** The lanes in the start's order (built to virtual ends), and the order's names. */
  lanes: L[]
  startOrder: string[]
  /** The tree, or undefined for a straight bus (one line). */
  tree?: {
    /** Lanes of each line in its natural order (0 = the trunk). */
    nodeOrder: string[][]
    parentOf: number[]
    /** Each line as drawn (a branch's last point lies on its parent). */
    nodeLines: Pt[][]
    /** Where each lane's tap joins: its line and distance along it. */
    tapOf: Map<string, { node: number; s: number }>
  }
  /** A line's (virtual) centreline, its length for swaps, and its layer before any via row. */
  centre: (ni: number) => Pt[]
  length: (ni: number) => number
  baseLayer: (ni: number) => string
  /** The via rows already placed, by line. */
  rows: { node: number; at: Pt; length: number; to: string }[]
  rowVias: Map<string, LayerChange[]>
  rowExtra: number[]
  boardLayers: string[]
  width: number
  minSegment: number
  /** True when the copper keeps clear of pads, holes and earlier copper. */
  clear: (copper: CopperSeg[]) => boolean
  /** Throws on a lane segment under the minimum. */
  checkCores: (cores: Pt[][]) => void
}

export interface SwapPassResult {
  swaps: SwapReport[]
  /** Who runs in each trunk slot after each block, by distance along the trunk: for the bend skew report. */
  trunkMoves: { s: number; occ: Map<string, string> }[]
}

export function placeSwaps<S, L extends SwapLane<S>>(input: SwapPassInput<S, L>): SwapPassResult {
  const { rb, ends: swapEnds, options: swapCfg, lanes: built, startOrder, tree, rows, rowVias, rowExtra, boardLayers } = input
  const { width: w, minSegment: lmin, centre } = input
  const swapsReport: SwapReport[] = []
  const trunkMoves: SwapPassResult["trunkMoves"] = []
  const centerline = centre(0)
  // A pair crosses over nearest its far end unless told otherwise; a bus sorts nearest the leaves.
  const late = swapCfg.place === "late" || (rb.kind === "pair" && swapCfg.place === undefined)
  const endIdx = new Map(swapEnds.endOrder.map((k, i) => [k, i]))
  /** Natural lane (whose geometry a slot is) -> the connection now running in it. */
  const occ = new Map(startOrder.map((k) => [k, k]))
  const cur = new Map(built.map((x) => [x.name, x.core.slice()]))
  const swapVias = new Map<string, LayerChange[]>(built.map((x) => [x.name, []]))
  const lineNames = tree ? tree.nodeOrder : [startOrder]
  const parentOf = tree?.parentOf ?? []
  const depth = (ni: number): number => (ni === 0 ? 0 : 1 + depth(parentOf[ni]!))
  const nodes = lineNames.map((_, ni) => ni).sort((a, b) => depth(b) - depth(a) || a - b)
  /** A line's via rows along its (virtual) line: no block inside one, and the layer changes at each. */
  const rowSpansOf = (ni: number, V: Pt[]) =>
    rows
      .filter((r) => r.node === ni)
      .map((r) => {
        const c = along(V, r.at).s
        return { lo: c - r.length / 2 - lmin, hi: c + r.length / 2 + lmin, at: c, to: r.to }
      })
  type Hit = { P: Pt; cuts: { j: number; A: Pt; B: Pt }[]; blk: ReturnType<typeof placeSwapBlock>; order: number[]; target: number[]; under: string }
  let swapNeed = 0
  /** Sort `names` (lanes of line ni, in its natural order) with one block between lo and hi along the line. */
  const sortLine = (ni: number, names: string[], lo: number, hi: number): "sorted" | "no-room" => {
    const occupants = names.map((k) => occ.get(k)!)
    const rank = [...occupants].sort((a, b) => endIdx.get(a)! - endIdx.get(b)!)
    if (occupants.every((x, i) => rank[i] === x)) return "sorted"
    const rankOf = new Map(rank.map((x, i) => [x, i]))
    // Guard lanes stay where they are, straight on the bundle's layer: each group of signals between two
    // guards sorts on its own, and a signal wired into another group would cross under a guard.
    const groupOf = (i: number) => names.slice(0, i + 1).filter((k) => isGuard(k)).length
    const across = names.flatMap((k, i) => (!isGuard(k) && groupOf(i) !== groupOf(rankOf.get(occupants[i]!)!) ? [occupants[i]!] : []))
    if (across.length)
      fail(
        "SWAP_ACROSS_GUARD",
        rb,
        `the far end is wired in another order than the lanes arrive in, and ${across.join(", ")} would have to cross under a guard lane into another group: a swap keeps each signal between the same two guards`,
      )
    const V = centre(ni)
    const rowSpans = rowSpansOf(ni, V)
    const layerAt = (sx: number) => rowSpans.reduce((l, r) => (sx > r.at ? r.to : l), input.baseLayer(ni))
    let found: Hit | undefined
    const segs = V.slice(0, -1).map((a, i) => ({ a, b: V[i + 1]!, s0: polylineLength(V.slice(0, i + 1)) }))
    if (late) segs.reverse()
    const blockCache = new Map<string, ReturnType<typeof placeSwapBlock> | null>()
    search: for (const sg of segs) {
      const L = dist(sg.a, sg.b)
      const u = dir(sg.a, sg.b)
      const n = perpLeft(u)
      const tries: number[] = []
      for (let t = lmin; t <= L - lmin + 1e-9; t += 0.25) tries.push(t)
      if (late) tries.reverse()
      for (const t of tries) {
        const sx = sg.s0 + t
        if (sx < lo - 1e-9 || sx > hi + 1e-9) continue
        if (rowSpans.some((r) => sx >= r.lo && sx <= r.hi)) continue
        const P = add(sg.a, mul(u, t))
        // Each lane's place across the line here: the block's slots, right to left.
        const first = names.map((k) => cutAcross(cur.get(occ.get(k)!)!, P, u, 0, lmin))
        if (first.some((c) => !c)) continue
        const lat = first.map((c) => dot(sub(c!.A, P), n))
        const order = names.map((_, i) => i).sort((x, y) => lat[x]! - lat[y]!)
        const slots = order.map((i) => lat[i]!)
        // names[i] is the lane at natural index i, and natural index i takes rank i: the block takes slot k
        // (lane names[order[k]]) to the slot of the natural index its occupant ranks at.
        const target = order.map((i) => order.indexOf(rankOf.get(occupants[i]!)!))
        const layer = layerAt(sx)
        const under = swapCfg.layer ?? (layer === "top" ? boardLayers[boardLayers.length - 1]! : "top")
        if (!boardLayers.includes(under)) fail("UNKNOWN_LAYER", rb, `swaps.layer "${under}" isn't one of the board's layers (${boardLayers.join(", ")})`)
        if (under === layer) fail("UNKNOWN_LAYER", rb, `swaps.layer "${under}" is the layer the lanes already run on there`)
        const key = `${u.x.toFixed(6)},${u.y.toFixed(6)}|${slots.map((v) => v.toFixed(6)).join(",")}|${target.join(",")}|${layer}`
        let blk = blockCache.get(key)
        if (blk === undefined) {
          const sections = rb.guards ? groupSections(target, order.map((i) => isGuard(names[i]!))) : undefined
          try {
            blk = (rb.kind === "pair" ? placePairCross : placeSwapBlock)({
              ...(sections ? { sections } : {}),
              at: { x: 0, y: 0 }, dir: u, slots, target, layer, under, width: w, traceGap: rb.clearance,
              via: { pad: rb.viaDiameter, hole: rb.viaHoleDiameter },
              clearance: { viaToVia: rb.rules.viaToVia, holeToHole: rb.rules.viaHoleToViaHole, viaToTrace: rb.rules.viaToTrace },
              minSegment: lmin,
            })
          } catch (e) {
            // A block that can't be laid out here (its slots, say) isn't an internal error: try elsewhere, and
            // with nowhere left the bundle is refused with SWAP_NO_ROOM.
            if (!(e instanceof SwapLayoutError)) throw e
            blk = null
          }
          blockCache.set(key, blk)
        }
        if (!blk) continue
        swapNeed = Math.max(swapNeed, blk.length)
        if (sx + blk.length > hi + 1e-9 || rowSpans.some((r) => sx + blk!.length >= r.lo && sx <= r.hi)) continue
        const cuts = names.map((k) => cutAcross(cur.get(occ.get(k)!)!, P, u, blk!.length, lmin))
        if (cuts.some((c) => !c)) continue
        // The block's copper keeps clear of pads, holes and earlier copper.
        const copper: CopperSeg[] = []
        blk.lanes.forEach((bl, bi) => {
          const conn = occupants[order[bi]!]!
          bl.pts.forEach((q, k) => {
            if (k > 0) copper.push({ a: add(P, bl.pts[k - 1]!), b: add(P, q), width: w, layer: bl.layers[k - 1]!, connection: conn, bundle: rb.label, role: "lane" })
            if (bl.vias.includes(k)) for (const ly of boardLayers) copper.push({ a: add(P, q), b: add(P, q), width: rb.viaDiameter, layer: ly, connection: conn, bundle: rb.label, role: "via", viaRow: true })
          })
        })
        if (!input.clear(copper)) continue
        found = { P, cuts: cuts as { j: number; A: Pt; B: Pt }[], blk, order, target, under }
        break search
      }
    }
    if (!found) return "no-room"
    const { P, cuts, blk, order, target } = found
    if (process.env.DBG) console.error("DBGFOUND", JSON.stringify({ P, len: blk.length, cuts, lanes: blk.lanes.map((l) => l.pts.map((q) => add(P, q))) }))
    // Splice: heads up to the cut, the block, then the tails of the slots the lanes move to.
    const heads = cuts.map((c, i) => [...cur.get(occupants[i]!)!.slice(0, c.j + 1), c.A])
    const tails = cuts.map((c, i) => [c.B, ...cur.get(occupants[i]!)!.slice(c.j + 1)])
    const moved: string[] = []
    blk.lanes.forEach((bl, bi) => {
      const i = order[bi]!
      const dest = order[target[bi]!]!
      const conn = occupants[i]!
      const pts = bl.pts.map((q) => add(P, q))
      cur.set(conn, [...heads[i]!, ...pts.slice(1, -1), ...tails[dest]!])
      bl.vias.forEach((k) => swapVias.get(conn)!.push({ at: pts[k]!, index: 0, from: bl.layers[k - 1]!, to: bl.layers[k]! }))
      occ.set(names[dest]!, conn)
      if (dest !== i) moved.push(conn)
    })
    if (ni === 0) trunkMoves.push({ s: along(centerline, P).s, occ: new Map(occ) })
    swapsReport.push({ at: P, length: blk.length, line: ni, sections: blk.sections.length, vias: blk.viaCount, under: found.under, lanes: moved })
    return "sorted"
  }
  for (const ni of nodes) {
    if (late && ni !== 0) continue
    const names = lineNames[ni]!
    // Joiners in order along the line: its own taps, and the branches that end on it. After each one, the
    // lanes there so far get sorted between it and the next; a join with no room leaves it to a later one.
    const events: { s: number; lanes: string[] }[] = []
    if (tree) {
      for (const k of names) {
        const t = tree.tapOf.get(k)
        if (t && t.node === ni) events.push({ s: t.s, lanes: [k] })
      }
      for (let c = 1; c < tree.nodeLines.length; c++)
        if (parentOf[c] === ni) {
          const bp = tree.nodeLines[c]!
          events.push({ s: along(tree.nodeLines[ni]!, bp[bp.length - 1]!).s, lanes: tree.nodeOrder[c]! })
        }
    }
    if (!events.length) events.push({ s: 0, lanes: names })
    events.sort((a, b) => a.s - b.s)
    const sMax = input.length(ni)
    const present = new Set<string>()
    let state = "sorted" as "sorted" | "no-room"
    events.forEach((ev, e) => {
      ev.lanes.forEach((k) => present.add(k))
      const lastEv = e === events.length - 1
      if (late && !lastEv) return
      const hi = lastEv ? sMax : events[e + 1]!.s - lmin
      state = sortLine(ni, names.filter((k) => present.has(k)), ev.s, hi)
    })
    if (state === "no-room" && ni === 0)
      fail(
        "SWAP_NO_ROOM",
        rb,
        `the far end is wired in another order than the lanes arrive in (${swapEnds.endOrder.join(", ")} against ${startOrder.join(", ")}), and the trunk has no straight${tree ? " after its last joiner" : ""} with room for the swap block${swapNeed ? ` (${swapNeed.toFixed(2)} mm of straight, plus ${lmin.toFixed(2)} mm either side, clear of pads, other copper and via rows)` : ""}`,
        "trunk",
      )
  }
  // Every slot at the far end now carries the connection wired to it.
  startOrder.forEach((k, li) => {
    if (occ.get(k) !== swapEnds.endOrder[li]) throw new Error(`guided-lanes: lane swaps left ${occ.get(k)} in ${swapEnds.endOrder[li]}'s slot`)
  })
  const eStubs = built.map((x) => x.eStub)
  const slotOfConn = new Map([...occ].map(([k, conn]) => [conn, startOrder.indexOf(k)]))
  const allRowVias = [...rowVias.values()].flat()
  built.forEach((x, li) => {
    const core = cur.get(x.name)!
    rowExtra[li]! += polylineLength(core) - polylineLength(x.core)
    x.core = core
    x.eStub = eStubs[slotOfConn.get(x.name)!]!
    Object.assign(x.lane, swapEnds.real.get(x.name)!)
    // Layer changes in order along the lane: via rows and swap vias. A block before a row hands a lane
    // another slot's tail, and with it that slot's row via, so row vias go by where they now lie.
    const mine = allRowVias.filter((v) => core.some((q) => dist(q, v.at) < 1e-9))
    const all = [...mine, ...swapVias.get(x.name)!]
    const pos = (v: LayerChange) => core.findIndex((q) => dist(q, v.at) < 1e-9)
    rowVias.set(x.name, all.sort((a, b) => pos(a) - pos(b)))
  })
  input.checkCores(built.map((x) => x.core))
  return { swaps: swapsReport, trunkMoves }
}

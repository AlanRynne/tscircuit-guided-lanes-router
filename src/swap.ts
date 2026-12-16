import { stage } from "./perf"
import { type Pt, add, dist, mul, norm, perpLeft, pointSegDist, segSegDist } from "./geometry"

/**
 * Lane swaps (prototype): reorder a bundle's lanes on a straight, so a far end can be wired in any order.
 *
 * On one layer two lanes can't cross, so a swap block borrows a second layer. A block is made of
 * sections. In one section every lane moves from its slot to a new slot with 45° jogs, and the lanes split
 * into two sets that each keep their order: one set stays on the bundle's layer, the other drops through a
 * via, crosses under, and comes back up. A section can therefore do any "riffle" (an interleaving of two
 * ordered sets), and a permutation whose lanes form r rising sequences needs ceil(log2 r) sections: one for
 * an adjacent swap, two for a swap across other lanes, a few for any order at all.
 *
 * Only lanes that actually cross another lane change layer; in each group of lanes that cross each other,
 * the smaller side goes under. Lanes that stay in their slot and cross nothing don't move at all.
 */

/** One section: each lane (by id) from a slot to a slot, and whether it crosses on the other layer. */
export interface SwapSection {
  from: number[]
  to: number[]
  under: boolean[]
}

/**
 * A swap of lanes a and b through a spare slot just outside the bundle (next to b): a crosses under everything
 * to the spare slot, then b crosses under the lanes between to a's slot while a steps in to b's. Only the two
 * lanes move; the bundle is one pitch wider for the length of the block. `n` lanes; the spare slot is index n.
 */
export function bypassSections(n: number, a: number, b: number): SwapSection[] {
  if (b !== n - 1) throw new Error("bypassSections: b must be the edge lane next to the spare slot (n - 1)")
  const id = Array.from({ length: n }, (_, i) => i)
  const s1to = id.map((i) => (i === a ? n : i))
  const s2to = id.map((i) => (i === a ? b : i === b ? a : i))
  return [
    { from: id, to: s1to, under: id.map((i) => i === a) },
    { from: s1to, to: s2to, under: id.map((i) => i === b) },
  ]
}

/** Sections that take lane i (at slot i) to slot target[i]. */
export function planSwapSections(target: number[]): SwapSection[] {
  const n = target.length
  if ([...target].sort((a, b) => a - b).some((v, i) => v !== i)) throw new Error("planSwapSections: target must be a permutation of 0..n-1")
  const sections: SwapSection[] = []
  let slotOf = target.map((_, i) => i)
  let prevUnder = target.map(() => false)
  for (let guard = 0; guard < 32; guard++) {
    const laneAt = new Array<number>(n)
    slotOf.forEach((s, id) => (laneAt[s] = id))
    const side = new Array<number>(n).fill(0)
    let to = new Array<number>(n)
    // Two increasing chains cover the lanes (no three in falling order): one section sorts them all, each
    // chain keeping its order on its own layer. Two sorted bundles meeting at a join are always this case.
    const chainEnds: number[] = []
    const chainOf = new Array<number>(n)
    for (const id of laneAt) {
      const v = target[id]!
      let best = -1
      chainEnds.forEach((e, ci) => {
        if (e < v && (best < 0 || e > chainEnds[best]!)) best = ci
      })
      if (best < 0) best = chainEnds.push(v) - 1
      else chainEnds[best] = v
      chainOf[id] = best
    }
    if (chainEnds.length === 1) break
    if (chainEnds.length === 2) {
      for (let id = 0; id < n; id++) side[id] = chainOf[id]!
      to = [...target]
    } else {
      // Rising sequences, by target value: value v+1 starts a new packet when it sits left of value v.
      const byValue = new Array<number>(n)
      target.forEach((v, id) => (byValue[v] = id))
      const packet = new Array<number>(n)
      let r = 0
      byValue.forEach((id, v) => {
        if (v > 0 && slotOf[id]! < slotOf[byValue[v - 1]!]!) r++
        packet[id] = r
      })
      // Merge packets pairwise: 2j and 2j+1 become one sorted run. X = even packets, Y = odd ones; each keeps its order.
      for (let id = 0; id < n; id++) side[id] = packet[id]! % 2
      const X = laneAt.filter((id) => packet[id]! % 2 === 0)
      const Y = laneAt.filter((id) => packet[id]! % 2 === 1)
      const leftInPacket = new Map<number, number>()
      for (const id of X) leftInPacket.set(packet[id]!, (leftInPacket.get(packet[id]!) ?? 0) + 1)
      const out: number[] = []
      let ix = 0
      let iy = 0
      while (out.length < n) {
        const x = X[ix]
        const y = Y[iy]
        const yOk = y !== undefined && !(leftInPacket.get(packet[y]! - 1) ?? 0)
        const takeY = y !== undefined && yOk && (x === undefined || slotOf[y]! < slotOf[x]!)
        if (takeY || x === undefined) {
          out.push(y!)
          iy++
        } else {
          out.push(x)
          leftInPacket.set(packet[x]!, leftInPacket.get(packet[x]!)! - 1)
          ix++
        }
      }
      out.forEach((id, s) => (to[id] = s))
    }
    // Who crosses whom: only an X lane and a Y lane can. In each group that crosses, the smaller side goes under.
    const cross = (a: number, b: number) => (slotOf[a]! - slotOf[b]!) * (to[a]! - to[b]!) < 0
    const comp = new Array<number>(n).fill(-1)
    let nc = 0
    for (let a = 0; a < n; a++) {
      if (comp[a]! >= 0) continue
      const stack = [a]
      comp[a] = nc
      while (stack.length) {
        const c = stack.pop()!
        for (let b = 0; b < n; b++) if (comp[b]! < 0 && cross(c, b)) (comp[b] = nc), stack.push(b)
      }
      nc++
    }
    const under = new Array<boolean>(n).fill(false)
    for (let c = 0; c < nc; c++) {
      const members = [...Array(n).keys()].filter((id) => comp[id] === c)
      if (members.length < 2) continue
      const xs = members.filter((id) => side[id] === 0)
      const ys = members.filter((id) => side[id] === 1)
      // Each new run under costs a via pair; a lane already under from the last section can stay there.
      const cost = (side: number[]) => side.filter((id) => !prevUnder[id]).length * 2 + side.length * 0.01
      for (const id of cost(xs) <= cost(ys) ? xs : ys) under[id] = true
    }
    sections.push({ from: [...slotOf], to, under })
    prevUnder = under
    slotOf = to
  }
  return sections
}

/**
 * Sections for a bundle with fixed slots (guard lanes): `fixed[k]` slots stay put, straight on the bundle's
 * layer, and each group of slots between them sorts on its own (target must keep every lane in its group).
 * The groups' sections run side by side, section i of each group together; a group that needs fewer sections
 * holds its lanes straight for the rest. A lane that crosses under in a group passes no fixed slot.
 */
export function groupSections(target: number[], fixed: boolean[]): SwapSection[] {
  const n = target.length
  const groups: number[][] = []
  let cur: number[] = []
  for (let k = 0; k < n; k++) {
    if (fixed[k]) {
      if (target[k] !== k) throw new Error("groupSections: a fixed slot must keep its lane")
      if (cur.length) groups.push(cur)
      cur = []
    } else cur.push(k)
  }
  if (cur.length) groups.push(cur)
  const plans = groups.map((g) => {
    const lo = g[0]!
    const sub = g.map((k) => target[k]! - lo)
    if (sub.some((v) => v < 0 || v >= g.length)) throw new Error("groupSections: a lane leaves its group")
    return { lo, g, secs: planSwapSections(sub) }
  })
  const count = Math.max(0, ...plans.map((p) => p.secs.length))
  const id = Array.from({ length: n }, (_, i) => i)
  const out: SwapSection[] = []
  for (let s = 0; s < count; s++) {
    const from = [...(s ? out[s - 1]!.to : id)]
    const to = [...from]
    const under = id.map(() => false)
    for (const p of plans) {
      const sec = p.secs[s]
      if (!sec) continue
      p.g.forEach((k, j) => {
        from[k] = sec.from[j]! + p.lo
        to[k] = sec.to[j]! + p.lo
        under[k] = sec.under[j]!
      })
    }
    out.push({ from, to, under })
  }
  return out
}

export interface SwapBlockInput {
  /** Where the block starts, on the centreline, and the path direction. */
  at: Pt
  dir: Pt
  /** Slot offsets (+ left of dir), index = slot. Lane i starts in slot i. */
  slots: number[]
  /** Final slot of each lane. */
  target: number[]
  /** The bundle's layer and the layer lanes cross under on. */
  layer: string
  under: string
  width: number
  traceGap: number
  via: { pad: number; hole: number }
  clearance: { viaToVia: number; holeToHole: number; viaToTrace: number }
  minSegment: number
  /** Sections to lay out instead of planSwapSections(target) (e.g. a bypass through an extra slot). */
  sections?: SwapSection[]
}

export interface SwapLane {
  /** Points from the block's start to its end; `layers[k]` is the layer of segment k; vias at `vias` (point indices). */
  pts: Pt[]
  layers: string[]
  vias: number[]
}

export interface SwapBlock {
  sections: SwapSection[]
  lanes: SwapLane[]
  length: number
  viaCount: number
}

/** Lay out every section of a swap block, one after another along `dir`. */
export function placeSwapBlock(input: SwapBlockInput): SwapBlock {
  return stage("swaps", () => placeSwapBlockTimed(input))
}

/** A swap block that can't be laid out (its gaps never all hold); the caller tries another place or refuses. */
export class SwapLayoutError extends Error {}

function placeSwapBlockTimed(input: SwapBlockInput): SwapBlock {
  const spread = spreadSlots(input)
  return spread ? placeSpread(input, spread) : placeBlock(input)
}

/**
 * Slots for a block whose bundle is too tight for it, or undefined when the slots will do. A via sits on its
 * lane's slot, so a neighbouring lane passes it one slot gap away: under pad/2 + width/2 + viaToTrace, no timing
 * of the section can keep that gap, at any order. The slots then spread about their middle (as a via row's lanes
 * do), far enough that every lane that moves jogs a whole segment at 45° and two jogging side by side keep the
 * trace gap.
 */
function spreadSlots(input: SwapBlockInput): number[] | undefined {
  const { width: w, traceGap, minSegment: lmin } = input
  const passGap = input.via.pad / 2 + w / 2 + input.clearance.viaToTrace
  const ys = [...input.slots].sort((a, b) => a - b)
  if (ys.length < 2) return undefined
  const p = Math.min(...ys.slice(1).map((y, i) => y - ys[i]!))
  if (p >= passGap - 1e-9) return undefined
  const c = (ys[0]! + ys[ys.length - 1]!) / 2
  let P = Math.max(passGap, Math.SQRT2 * (w + traceGap))
  for (let i = 0; i < 400; i++, P += 0.01) {
    const D = input.slots.map((y) => c + ((y - c) * P) / p)
    const shifts = D.map((x, k) => Math.abs(x - input.slots[k]!))
    if (shifts.every((sh) => sh < 1e-9 || sh * Math.SQRT2 >= lmin - 1e-9)) return D
  }
  throw new SwapLayoutError("placeSwapBlock: no spread of the slots gives every jog a whole segment")
}

/** The block on spread slots, with 45° fans out of the bundle's slots before it and back in after. */
function placeSpread(input: SwapBlockInput, D: number[]): SwapBlock {
  const u = norm(input.dir)
  const nrm = perpLeft(u)
  const at = (t: number, y: number) => add(input.at, add(mul(u, t), mul(nrm, y)))
  const { width: w, traceGap, minSegment: lmin } = input
  const { pad, hole } = input.via
  const viaGap = Math.max(pad + input.clearance.viaToVia, hole + input.clearance.holeToHole)
  const passGap = pad / 2 + w / 2 + input.clearance.viaToTrace
  const d = input.slots
  const n = input.target.length
  const shift = (k: number) => Math.abs(D[k]! - d[k]!)
  const fan = Math.max(...D.map((_, k) => shift(k)))
  const F = lmin + fan
  const ok = (lanes: SwapLane[]) => {
    const segs = lanes.map((l) => l.pts.slice(0, -1).map((a, k) => ({ a, b: l.pts[k + 1]!, layer: l.layers[k]! })))
    const vias = lanes.map((l) => l.vias.map((k) => l.pts[k]!))
    for (let i = 0; i < n; i++)
      for (let k = 0; k < n; k++) {
        if (i === k) continue
        for (const v of vias[i]!) {
          if (segs[k]!.some((s) => pointSegDist(v, s.a, s.b) < passGap - 1e-7)) return false
          if (vias[k]!.some((v2) => dist(v, v2) < viaGap - 1e-7)) return false
        }
        if (k > i) for (const a of segs[i]!) for (const b of segs[k]!) if (a.layer === b.layer && segSegDist(a.a, a.b, b.a, b.b) < w + traceGap - 1e-7) return false
      }
    return true
  }
  for (let g = 0; g < 10; g += 0.05) {
    const t0 = F + g
    const core = placeBlock({ ...input, at: at(t0, 0), slots: D })
    const t1 = t0 + core.length + g
    const L = t1 + fan + lmin
    const lanes: SwapLane[] = core.lanes.map((cl, i) => {
      const j = input.target[i]!
      const pts = [at(0, d[i]!), at(F - shift(i), d[i]!), at(F, D[i]!), ...cl.pts, at(t1, D[j]!), at(t1 + shift(j), d[j]!), at(L, d[j]!)]
      const layers = [input.layer, input.layer, input.layer, ...cl.layers, input.layer, input.layer, input.layer]
      const l: SwapLane = { pts, layers, vias: cl.vias.map((k) => k + 3) }
      mergeCollinear(l)
      return l
    })
    if (ok(lanes)) return { sections: core.sections, lanes, length: L, viaCount: core.viaCount }
  }
  throw new SwapLayoutError("placeSwapBlock: the fans into the spread block never clear its vias")
}

function placeBlock(input: SwapBlockInput): SwapBlock {
  const sections = input.sections ?? planSwapSections(input.target)
  const u = norm(input.dir)
  const nrm = perpLeft(u)
  const n = input.target.length
  const lanes: SwapLane[] = Array.from({ length: n }, () => ({ pts: [input.at], layers: [], vias: [] }))
  const P = (t: number, y: number) => add(input.at, add(mul(u, t), mul(nrm, y)))
  // Lane i starts at its slot.
  lanes.forEach((l, i) => (l.pts[0] = P(0, input.slots[i]!)))
  let T = 0
  let vias = 0
  for (const sec of sections) {
    const res = placeSection(input, sec, T)
    res.forEach((g, id) => {
      const l = lanes[id]!
      for (let k = 0; k < g.pts.length; k++) {
        const q = P(g.pts[k]!.t, g.pts[k]!.y)
        if (k === 0) continue
        l.pts.push(q)
        l.layers.push(g.layers[k - 1]!)
        if (g.viaAfter.includes(k)) l.vias.push(l.pts.length - 1)
      }
      vias += g.viaAfter.length
    })
    T = Math.max(...res.map((g) => g.pts[g.pts.length - 1]!.t))
    // Align every lane's end at T.
    res.forEach((g, id) => {
      const l = lanes[id]!
      const last = g.pts[g.pts.length - 1]!
      if (last.t < T - 1e-9) {
        l.pts.push(P(T, last.y))
        l.layers.push(input.layer)
      }
    })
  }
  lanes.forEach(mergeCollinear)
  // A lane that rises at the end of one section and drops again at the start of the next only ran a straight
  // on the bundle's layer in between: keep it under instead and drop both vias, when the straight under clears
  // every other lane's copper there.
  const gap = input.width + input.traceGap
  const underSegs = (skip: number) =>
    lanes.flatMap((l, li) => (li === skip ? [] : l.pts.slice(0, -1).flatMap((a, k) => (l.layers[k] === input.under ? [{ a, b: l.pts[k + 1]! }] : []))))
  lanes.forEach((l, li) => {
    for (let v = 0; v + 1 < l.vias.length; v++) {
      const i = l.vias[v]!
      const j = l.vias[v + 1]!
      if (l.layers[i - 1] !== input.under || l.layers[j] !== input.under) continue
      if (!l.layers.slice(i, j).every((x) => x === input.layer)) continue
      const run = l.pts.slice(i, j + 1)
      const others = underSegs(li)
      const clear = run.slice(0, -1).every((a, k) => others.every((o) => segSegDist(a, run[k + 1]!, o.a, o.b) >= gap - 1e-7))
      if (!clear) continue
      for (let k = i; k < j; k++) l.layers[k] = input.under
      l.vias.splice(v, 2)
      v--
    }
    mergeCollinear(l)
  })
  vias = lanes.reduce((s, l) => s + l.vias.length, 0)
  return { sections, lanes, length: T, viaCount: vias }
}

/** Merge collinear points on one layer, keeping vias as vertices. */
function mergeCollinear(l: SwapLane) {
  const viaSet = new Set(l.vias.map((k) => l.pts[k]!))
  const pts = [l.pts[0]!]
  const layers: string[] = []
  for (let k = 1; k < l.pts.length; k++) {
    const a = pts[pts.length - 1]!
    const b = l.pts[k]!
    if (dist(a, b) < 1e-9) continue
    const prev = pts.length >= 2 ? pts[pts.length - 2]! : undefined
    const lay = l.layers[k - 1]!
    if (prev && layers[layers.length - 1] === lay && !viaSet.has(a) && Math.abs((a.x - prev.x) * (b.y - a.y) - (a.y - prev.y) * (b.x - a.x)) < 1e-9) pts[pts.length - 1] = b
    else {
      pts.push(b)
      layers.push(lay)
    }
  }
  l.vias = [...viaSet].map((v) => pts.indexOf(v)).filter((k) => k >= 0).sort((a, b) => a - b)
  l.pts = pts
  l.layers = layers
}

interface SectionLane {
  pts: { t: number; y: number }[]
  layers: string[]
  /** Indices k of points that are vias. */
  viaAfter: number[]
}

/** One section, starting at T: timing found by pushing lanes along until every gap holds. */
function placeSection(input: SwapBlockInput, sec: SwapSection, T: number): SectionLane[] {
  const n = sec.from.length
  const { width: w, traceGap, minSegment: lmin } = input
  const { pad, hole } = input.via
  const { viaToVia, holeToHole, viaToTrace } = input.clearance
  const viaGap = Math.max(pad + viaToVia, hole + holeToHole)
  const passGap = pad / 2 + w / 2 + viaToTrace
  const m = Math.max(lmin, pad / 2 + viaToTrace + w / 2)
  const yf = sec.from.map((s) => input.slots[s]!)
  const yt = sec.to.map((s) => input.slots[s]!)
  // Per lane: a = where it leaves its slot (top: the jog starts; under: the drop via), b = rise via (under only).
  const a = new Array<number>(n).fill(T + lmin)
  const b = new Array<number>(n).fill(0)
  const fixB = (i: number) => (b[i] = Math.max(b[i]!, a[i]! + m + Math.abs(yt[i]! - yf[i]!) + m))
  for (let i = 0; i < n; i++) if (sec.under[i]) fixB(i)
  const moves = (i: number) => Math.abs(yt[i]! - yf[i]!) > 1e-9 || sec.under[i]

  const build = (i: number): SectionLane => {
    const s = Math.abs(yt[i]! - yf[i]!)
    if (!moves(i)) return { pts: [{ t: T, y: yf[i]! }, { t: T + lmin, y: yf[i]! }], layers: [input.layer], viaAfter: [] }
    if (!sec.under[i]) {
      return {
        pts: [{ t: T, y: yf[i]! }, { t: a[i]!, y: yf[i]! }, { t: a[i]! + s, y: yt[i]! }, { t: a[i]! + s + lmin, y: yt[i]! }],
        layers: [input.layer, input.layer, input.layer],
        viaAfter: [],
      }
    }
    const c = a[i]! + m
    return {
      pts: [{ t: T, y: yf[i]! }, { t: a[i]!, y: yf[i]! }, { t: c, y: yf[i]! }, { t: c + s, y: yt[i]! }, { t: b[i]!, y: yt[i]! }, { t: b[i]! + lmin, y: yt[i]! }],
      layers: [input.layer, input.under, input.under, input.under, input.layer],
      viaAfter: [1, 4],
    }
  }

  type Seg = { a: { t: number; y: number }; b: { t: number; y: number }; layer: string }
  const D = (p: { t: number; y: number }) => ({ x: p.t, y: p.y })
  for (let iter = 0; iter < 40000; iter++) {
    const L = Array.from({ length: n }, (_, i) => build(i))
    // Extend every lane to the section's end so later lanes are checked against the full straight.
    const end = Math.max(...L.map((l) => l.pts[l.pts.length - 1]!.t))
    const segs: Seg[][] = L.map((l) => {
      const pts = [...l.pts]
      const last = pts[pts.length - 1]!
      if (last.t < end) pts.push({ t: end, y: last.y })
      return pts.slice(0, -1).map((p, k) => ({ a: p, b: pts[k + 1]!, layer: l.layers[Math.min(k, l.layers.length - 1)]! }))
    })
    const viasOf = (i: number) => L[i]!.viaAfter.map((k) => ({ p: L[i]!.pts[k]!, drop: k === 1 }))
    let fixed = false
    outer: for (let i = 0; i < n && !fixed; i++) {
      for (let k = 0; k < n; k++) {
        if (i === k) continue
        // Same-layer traces.
        if (k > i)
          for (const [j1, s1] of segs[i]!.entries())
            for (const [j2, s2] of segs[k]!.entries())
              if (s1.layer === s2.layer && segSegDist(D(s1.a), D(s1.b), D(s2.a), D(s2.b)) < w + traceGap - 1e-7) {
                // A lane back up from under hits a lane still moving: it rises later.
                const risen = (x: number, j: number) => sec.under[x] && j >= 4
                if (risen(i, j1) !== risen(k, j2)) {
                  const x = risen(i, j1) ? i : k
                  b[x]! += 0.05
                  fixed = true
                  break outer
                }
                // Push the lane behind (relative to its direction of travel), or the later starter.
                const dirI = Math.sign(yt[i]! - yf[i]!)
                const dirK = Math.sign(yt[k]! - yf[k]!)
                const d = dirI || dirK
                let behind = d ? ((yf[i]! - yf[k]!) * d < 0 ? i : k) : a[i]! >= a[k]! ? i : k
                // A lane still waiting in its first slot can't make room by waiting longer: the lane moving
                // into it waits instead (two lanes trading slots in opposite directions).
                if ((j1 === 0) !== (j2 === 0)) behind = j1 === 0 ? k : i
                if (!moves(behind)) behind = behind === i ? k : i
                a[behind]! += 0.05
                if (sec.under[behind]) fixB(behind)
                fixed = true
                break outer
              }
        // Via to another lane's trace (through via: every layer).
        for (const v of viasOf(i))
          for (const s2 of segs[k]!)
            if (pointSegDist(D(v.p), D(s2.a), D(s2.b)) < passGap - 1e-7) {
              if (v.drop && moves(k)) {
                a[k]! += 0.05
                if (sec.under[k]) fixB(k)
              } else {
                b[i]! += 0.05
              }
              fixed = true
              break outer
            }
        for (const v of viasOf(i))
          for (const v2 of viasOf(k))
            if (k > i && dist(D(v.p), D(v2.p)) < viaGap - 1e-7) {
              if (!v2.drop) b[k]! += 0.05
              else if (!v.drop) b[i]! += 0.05
              else {
                // Both drop: the lane behind (relative to travel) drops later, as the trace rule above does.
                // Always pushing k could fight that rule forever, each push undoing the other.
                const d = Math.sign(yt[i]! - yf[i]!) || Math.sign(yt[k]! - yf[k]!)
                let behind = d ? ((yf[i]! - yf[k]!) * d < 0 ? i : k) : k
                if (!moves(behind)) behind = behind === i ? k : i
                a[behind]! += 0.05
                fixB(behind)
              }
              fixed = true
              break outer
            }
      }
    }
    if (!fixed) {
      return L.map((l) => ({ ...l, pts: l.pts.map((p) => ({ ...p })) }))
    }
  }
  throw new SwapLayoutError("placeSwapBlock: a section's gaps never all held")
}

/**
 * Where a lane's polyline crosses the line square to `u` through P, on a straight that runs along `u` and
 * has room for `len` past the crossing (and `margin` either side): the segment index and both cut points.
 * Of several such straights, the one nearest P sideways.
 */
export function cutAcross(core: Pt[], P: Pt, u: Pt, len: number, margin: number): { j: number; A: Pt; B: Pt } | undefined {
  const n = perpLeft(u)
  let best: { j: number; A: Pt; B: Pt; lat: number } | undefined
  for (let j = 0; j < core.length - 1; j++) {
    const a = core[j]!
    const b = core[j + 1]!
    const L = dist(a, b)
    if (L < 1e-9) continue
    const d = mul({ x: b.x - a.x, y: b.y - a.y }, 1 / L)
    if (d.x * u.x + d.y * u.y < 1 - 1e-9) continue
    const t = (P.x - a.x) * u.x + (P.y - a.y) * u.y
    if (t < margin - 1e-9 || t + len > L - margin + 1e-9) continue
    const lat = Math.abs((a.x - P.x) * n.x + (a.y - P.y) * n.y)
    if (!best || lat < best.lat) best = { j, A: add(a, mul(u, t)), B: add(a, mul(u, t + len)), lat }
  }
  return best && { j: best.j, A: best.A, B: best.B }
}

/**
 * A differential pair's P/N crossover: both lines spread just enough to clear a via, cross in a symmetric X with
 * the left line (slot 1) dropping to `under` for the diagonal, and close back to the pair's pitch. Both lines run
 * the same planar length; the one that crosses under has two vias, which the router's skew correction balances.
 * Same input and output as placeSwapBlock; `target` must be [1, 0] (the two lines trade sides).
 *
 *   slot 1 ──╮   ╭── slot 0        H: half the spread, so the via clears the other line's diagonal
 *            ●╲ ╱                  (√2·H ≥ via/2 + width/2 + viaToTrace) and the two vias each other.
 *              ╳
 *            ╱ ╲●
 *   slot 0 ──╯   ╰── slot 1
 */
export function placePairCross(input: SwapBlockInput): SwapBlock {
  return stage("swaps", () => placePairCrossTimed(input))
}

function placePairCrossTimed(input: SwapBlockInput): SwapBlock {
  if (input.target.length !== 2 || input.target[0] !== 1 || input.target[1] !== 0) throw new Error("placePairCross: target must be [1, 0]")
  const u = norm(input.dir)
  const nrm = perpLeft(u)
  const [s0, s1] = input.slots as [number, number]
  const mid = (s0 + s1) / 2
  const h = Math.abs(s1 - s0) / 2
  const r = input.via.pad / 2
  const H = Math.max(
    (r + input.width / 2 + input.clearance.viaToTrace) / Math.SQRT2,
    (input.via.pad + input.clearance.viaToVia) / (2 * Math.SQRT2),
    h + input.minSegment / Math.SQRT2,
  )
  const d = H - h
  const P = (t: number, y: number) => add(input.at, add(mul(u, t), mul(nrm, mid + y)))
  const L = 2 * d + 2 * H
  // Slot 0 is the lower offset (right of dir); it rises across on the bundle's layer.
  const lo = s0 <= s1 ? 0 : 1
  const hi = 1 - lo
  const lanes: SwapLane[] = []
  lanes[lo] = { pts: [P(0, -h), P(d, -H), P(d + 2 * H, H), P(L, h)], layers: [input.layer, input.layer, input.layer], vias: [] }
  lanes[hi] = { pts: [P(0, h), P(d, H), P(d + 2 * H, -H), P(L, -h)], layers: [input.layer, input.under, input.layer], vias: [1, 2] }
  return { sections: [{ from: [0, 1], to: [1, 0], under: [lo !== 0, lo === 0] }], lanes, length: L, viaCount: 2 }
}

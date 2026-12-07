import { type Pt, dist, dir, dot, perpLeft, pointSegDist, sub } from "./geometry"

/**
 * How a tap bundle's lanes are ordered across a tree of paths. Stage 1 (`routeBundle`) routes with
 * this, and the tree planner predicts with it, so the two always agree.
 *
 * A tree is a list of node lines: line 0 is the trunk, every other line ends on an earlier-listed or
 * later-listed line (its parent). Lines tap into the straight beside them. On each line, joiners
 * (lane taps and child lines) are ordered across it: right-hand joiners first, the first to join
 * farthest out; left-hand joiners mirror that. A child line joins as one block in its own order.
 * Index 0 is the rightmost lane (looking along the line).
 */

/** Each line's parent: the first other line its last point lies on. Lines 1… only; line 0 is the root. */
export function treeParents(lines: Pt[][]): { parents: number[] } | { error: "off-tree" | "loop"; line: number; at?: Pt; loop?: number[] } {
  const parents = [-1]
  for (let ni = 1; ni < lines.length; ni++) {
    const bp = lines[ni]!
    const M = bp[bp.length - 1]!
    const onLine = (line: Pt[]) => line.slice(0, -1).some((a, i) => pointSegDist(M, a, line[i + 1]!) < 1e-6)
    const parent = lines.findIndex((line, j) => j !== ni && onLine(line))
    if (parent < 0) return { error: "off-tree", line: ni, at: M }
    parents.push(parent)
  }
  for (let ni = 1; ni < lines.length; ni++) {
    const seen = new Set<number>()
    for (let x = ni; x > 0; x = parents[x]!) {
      if (seen.has(x)) return { error: "loop", line: ni, loop: [...seen] }
      seen.add(x)
    }
  }
  return { parents }
}

/** Where a point on a line sits: segment index and distance along the line. */
export function along(line: Pt[], M: Pt) {
  let acc = 0
  for (let k = 0; k < line.length - 1; k++) {
    if (pointSegDist(M, line[k]!, line[k + 1]!) < 1e-6) return { k, s: acc + dot(sub(M, line[k]!), dir(line[k]!, line[k + 1]!)) }
    acc += dist(line[k]!, line[k + 1]!)
  }
  return { k: 0, s: 0 }
}

export interface TapPlace {
  /** The line it joins and its straight there (index and ends). */
  node: number
  k: number
  segA: Pt
  segB: Pt
  /** Distance along the line, and lateral offset of the tap point (+ left). */
  s: number
  lat: number
}

/**
 * The straight a tap at T joins: the nearest straight it sits beside (its square projection lands on
 * the straight). With a hint, only straights through the hint point count.
 */
export function locateTap(lines: Pt[][], T: Pt, hint?: Pt): TapPlace | undefined {
  let best: TapPlace | undefined
  lines.forEach((line, node) => {
    let acc = 0
    for (let k = 0; k < line.length - 1; k++) {
      const C = line[k]!
      const D = line[k + 1]!
      const L = dist(C, D)
      const u = dir(C, D)
      const t = dot(sub(T, C), u)
      const lat = dot(sub(T, C), perpLeft(u))
      const ok = !hint || pointSegDist(hint, C, D) <= 1e-6
      if (ok && t >= -1e-6 && t <= L + 1e-6 && Math.abs(lat) > 1e-6 && (!best || Math.abs(lat) < Math.abs(best.lat)))
        best = { node, k, segA: C, segB: D, s: acc + t, lat }
      acc += L
    }
  })
  return best
}

/** Each line's lane order (index 0 rightmost), given the taps on it and the tree's parents. */
export function nodeOrders(lines: Pt[][], parents: number[], taps: { key: string; node: number; s: number; lat: number }[]): string[][] {
  const memo = new Map<number, string[]>()
  const orderOf = (node: number): string[] => {
    const hit = memo.get(node)
    if (hit) return hit
    const joiners: { s: number; lat: number; keys: () => string[] }[] = []
    for (const t of taps) if (t.node === node) joiners.push({ s: t.s, lat: t.lat, keys: () => [t.key] })
    const line = lines[node]!
    for (let ni = 1; ni < lines.length; ni++) {
      if (parents[ni] !== node) continue
      const bp = lines[ni]!
      const { k, s } = along(line, bp[bp.length - 1]!)
      const lat = dot(sub(bp[bp.length - 2]!, line[k]!), perpLeft(dir(line[k]!, line[k + 1]!)))
      joiners.push({ s, lat, keys: () => orderOf(ni) })
    }
    const out = joiners
      .sort((a, b) => ((a.lat < 0) !== (b.lat < 0) ? (a.lat < 0 ? -1 : 1) : a.lat < 0 ? b.s - a.s : a.s - b.s))
      .flatMap((j) => j.keys())
    memo.set(node, out)
    return out
  }
  return lines.map((_, ni) => orderOf(ni))
}

/**
 * Split bundles (`layers`): each lane's layer and its place on that layer, from the lane order across the
 * bundle (index 0 rightmost). "halves": the first ceil(n/2) lanes on layers[0], the rest on layers[1]; each
 * layer keeps the lanes in the bundle's order, so `index` counts from the right on its layer too.
 */
export function laneLayers(
  order: string[],
  layers: [string, string],
  split: "halves" = "halves",
  blocks?: (0 | 1)[],
): Map<string, { layer: string; block: 0 | 1; index: number; count: number }> {
  if (split !== "halves") throw new Error(`guided-lanes: unknown split "${split as string}"`)
  const m0 = Math.ceil(order.length / 2)
  const blockOf = blocks ?? order.map((_, i) => (i < m0 ? 0 : 1))
  const count = [0, 1].map((k) => blockOf.filter((b) => b === k).length)
  const seen = [0, 0]
  const out = new Map<string, { layer: string; block: 0 | 1; index: number; count: number }>()
  order.forEach((name, i) => {
    const block = blockOf[i]!
    out.set(name, { layer: layers[block]!, block, index: seen[block]!++, count: count[block]! })
  })
  return out
}

/**
 * A split bus whose far end is wired in another order: which lanes go on which layer so that each layer's lanes
 * keep their order at both ends (each layer then needs no crossing, and no vias beyond the split's own).
 * `far[i]` is the far-end slot of the lane in start slot i. Two rising sequences of `far` that cover every lane,
 * as even as possible, then with the lanes moving least to gather into their layer's block at either end;
 * block 0 (layers[0]) takes the larger set, and on a tie the one holding lane 0. Undefined when `far` has three
 * lanes in falling order (no two rising sequences cover it). Exhaustive up to 20 lanes, greedy beyond.
 */
export function splitChains(far: number[]): (0 | 1)[] | undefined {
  const n = far.length
  const rising = (blk: (0 | 1)[], k: 0 | 1) => {
    let last = -1
    for (let i = 0; i < n; i++)
      if (blk[i] === k) {
        if (far[i]! < last) return false
        last = far[i]!
      }
    return true
  }
  const orient = (blk: (0 | 1)[]): (0 | 1)[] => {
    const c1 = blk.filter((b) => b === 1).length
    const flip = c1 > n - c1 || (c1 === n - c1 && blk[0] === 1)
    return flip ? blk.map((b) => (1 - b) as 0 | 1) : blk
  }
  if (n > 20) {
    // Greedy: each lane joins the chain with the highest end below it.
    const ends: number[] = []
    const blk: (0 | 1)[] = []
    for (let i = 0; i < n; i++) {
      let best = -1
      ends.forEach((e, c) => {
        if (e < far[i]! && (best < 0 || e > ends[best]!)) best = c
      })
      if (best < 0) best = ends.push(far[i]!) - 1
      else ends[best] = far[i]!
      if (best > 1) return undefined
      blk.push(best as 0 | 1)
    }
    return orient(blk)
  }
  /** How far the lanes move, in pitches, to gather into their layer's block at each end (and spread again). */
  const moves = (blk: (0 | 1)[]) => {
    let total = 0
    for (const slotOf of [(i: number) => i, (i: number) => far[i]!])
      for (const k of [0, 1]) {
        const slots = blk.flatMap((b, i) => (b === k ? [slotOf(i)] : [])).sort((a, b) => a - b)
        const c = slots.reduce((s, v) => s + v, 0) / (slots.length || 1)
        slots.forEach((v, j) => (total += Math.abs(c + j - (slots.length - 1) / 2 - v)))
      }
    return total
  }
  let best: { blk: (0 | 1)[]; key: number[] } | undefined
  for (let m = 0; m < 1 << n; m++) {
    const blk = Array.from({ length: n }, (_, i) => ((m >> i) & 1) as 0 | 1)
    if (!rising(blk, 0) || !rising(blk, 1)) continue
    const o = orient(blk)
    const c0 = o.filter((b) => b === 0).length
    const key = [Math.abs(2 * c0 - n), Math.round(moves(o) * 1e6), o[0] === 0 ? 0 : 1]
    const k = best ? key.findIndex((v, j) => v !== best!.key[j]) : -1
    if (!best || (k >= 0 && key[k]! < best.key[k]!))
      best = { blk: o, key }
  }
  return best?.blk
}

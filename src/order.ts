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
export function laneLayers(order: string[], layers: [string, string], split: "halves" = "halves"): Map<string, { layer: string; block: 0 | 1; index: number; count: number }> {
  if (split !== "halves") throw new Error(`guided-lanes: unknown split "${split as string}"`)
  const m0 = Math.ceil(order.length / 2)
  const out = new Map<string, { layer: string; block: 0 | 1; index: number; count: number }>()
  order.forEach((name, i) => {
    const block = i < m0 ? 0 : 1
    out.set(name, { layer: layers[block]!, block, index: block ? i - m0 : i, count: block ? order.length - m0 : m0 })
  })
  return out
}

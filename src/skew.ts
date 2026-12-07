/**
 * Bend skew (W4): what each corner of a bundle's path does to its lanes' lengths, and how to keep corners
 * skew-neutral.
 *
 * A lane offset `d` to the left of the centerline gets shorter at a left turn and longer at a right one.
 * For a sharp (mitred) turn of θ it changes by −2·d·tan(θ/2); the router cuts every corner (two 45° turns
 * for a 90° bend), and a turn cut into `cuts` equal turns changes it by −2·cuts·d·tan(θ/(2·cuts)). The skew
 * a bend adds is that change's spread over the lanes, so a left turn followed by a right turn of the same
 * angle cancels: that is a skew-neutral pair of corners.
 */
import { add, dir, dist, mul, perpLeft, turnDeg, type Pt } from "./geometry"
import { along } from "./order"

/** Length a lane at offset `d` (left +) gains at a turn of `turn` degrees (left +), cut into `cuts` equal turns. */
export const bendDelta = (turn: number, d: number, cuts = 1) => -2 * cuts * d * Math.tan((turn * Math.PI) / 180 / (2 * cuts))

/** Skew one bend adds to lanes at these offsets (longest gain less shortest). */
export function bendSkew(turn: number, offsets: number[], cuts = 1): number {
  const g = offsets.map((d) => bendDelta(turn, d, cuts))
  return Math.max(...g) - Math.min(...g)
}

export interface BendSkew {
  /** The centerline vertex. */
  at: Pt
  /** Its turn, degrees, left positive. */
  turn: number
  /** Skew this vertex adds (mm): longest lane's gain across it less the shortest's. */
  skew: number
  /** Skew from the path start up to and including this vertex: the bends before it can cancel it. */
  cumulative: number
}

/**
 * The skew each vertex of a routed centerline adds, measured on the lanes themselves: lane `i` runs
 * `cores[i]`, the centerline offset by `offsets[i]`, vertex for vertex. Each vertex is measured between the
 * cross-sections through the midpoints of the straights either side of it.
 *
 * `laneAt(k)`, for a bus whose lanes swap slots along the way (src/swap.ts): which lane runs in slot `i` at
 * vertex `k` (slots are `cores`' indices). The cumulative skew then follows each lane through its slots.
 */
export function bendSkews(centerline: Pt[], cores: Pt[][], offsets: number[], laneAt?: (k: number) => number[]): BendSkew[] {
  const out: BendSkew[] = []
  const total = offsets.map(() => 0)
  const spread = (v: number[]) => Math.max(...v) - Math.min(...v)
  for (let k = 1; k < centerline.length - 1; k++) {
    const A = centerline[k - 1]!
    const V = centerline[k]!
    const B = centerline[k + 1]!
    const M0 = mul(add(A, V), 0.5)
    const M1 = mul(add(V, B), 0.5)
    const n0 = perpLeft(dir(A, V))
    const n1 = perpLeft(dir(V, B))
    const centre = dist(M0, V) + dist(V, M1)
    const gain = cores.map((core, i) => {
      const d = offsets[i]!
      const X0 = add(M0, mul(n0, d))
      const X1 = add(M1, mul(n1, d))
      return dist(X0, core[k]!) + dist(core[k]!, X1) - centre
    })
    const who = laneAt?.(k)
    gain.forEach((g, i) => (total[who ? who[i]! : i]! += g))
    out.push({ at: V, turn: turnDeg(dir(A, V), dir(V, B)), skew: spread(gain), cumulative: spread(total) })
  }
  return out
}

/**
 * Skew a drawn path's bends give lanes spread `width` across (outermost offset less innermost), each corner cut
 * into `cuts` turns: the signed bends add up, so a path whose left and right turns balance has none.
 */
export function pathBendSkew(path: Pt[], width: number, cuts = 2): number {
  let sum = 0
  for (let k = 1; k < path.length - 1; k++) sum += bendDelta(turnDeg(dir(path[k - 1]!, path[k]!), dir(path[k]!, path[k + 1]!)), 1, cuts)
  return Math.abs(sum) * width
}

/**
 * Distance from a point on line `node` of a tree to the tree's end, along the lines (each branch runs to its
 * last point on its parent, then along the parent). For the guides planner's skew estimate.
 */
export function treeDistance(lines: Pt[][], parents: number[], node: number, P: Pt): number {
  let d = 0
  let n = node
  let at = P
  for (let guard = 0; guard <= lines.length; guard++) {
    const line = lines[n]!
    const { s } = along(line, at)
    let L = 0
    for (let i = 0; i < line.length - 1; i++) L += dist(line[i]!, line[i + 1]!)
    d += Math.max(0, L - s)
    if (n === 0 || parents[n] === undefined || parents[n]! < 0) return d
    at = line[line.length - 1]!
    n = parents[n]!
  }
  return d
}

/** A tap's estimated pad-to-end length (its way in plus its run along the tree), for skew-aware picks. */
export const estimateLine = (lines: Pt[][], parents: number[], node: number, F: Pt, wayIn: number) => wayIn + treeDistance(lines, parents, node, F)


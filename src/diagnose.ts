import { add, dist, mul, pointSegDist, segShapeDist, type Pt, type RectShape } from "./geometry"
import { GuidedLanesError } from "./errors"
import type { TreeStart } from "./tree"

const pt = (p: Pt) => `(${+p.x.toFixed(2)}, ${+p.y.toFixed(2)})`
const up = (x: number) => Math.ceil(x * 2 - 1e-9) / 2

/** The guide point nearest `p`, and how far it is. */
export function nearestGuide(p: Pt, guides: Pt[][]): { at: Pt; distance: number } | undefined {
  let best: { at: Pt; distance: number } | undefined
  for (const g of guides)
    g.slice(0, -1).forEach((a, i) => {
      const b = g[i + 1]!
      const l2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2
      const t = l2 < 1e-12 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / l2))
      const at = add(a, mul({ x: b.x - a.x, y: b.y - a.y }, t))
      const distance = pointSegDist(p, a, b)
      if (!best || distance < best.distance - 1e-9) best = { at, distance }
    })
  return best
}

/**
 * Make a TREE_NO_ROUTE from the guides planner actionable: attach `hint` (and a sentence on the message)
 * with the nearest guide, and either the smallest maxUncoupled that re-planning confirms or, for a pad
 * that is boxed in, where a guide would have to pass. `replan` re-plans the bundle with a maxUncoupled
 * and says whether that routed; it is tried a bounded number of times. Returns the same error.
 */
export function diagnoseNoRoute(
  err: GuidedLanesError,
  d: {
    guides: Pt[][]
    starts: TreeStart[]
    shapes: RectShape[]
    maxUncoupled: number
    /** Room a stub needs beside a pad for its exit and jog, then the lane width and clearance. */
    band: number
    width: number
    clearance: number
    replan: (maxUncoupled: string) => boolean
  },
): GuidedLanesError {
  const s = d.starts.find((x) => x.key === err.at)
  const near = s && nearestGuide(s.pos, d.guides)
  if (!s || !near) return err
  const hint: NonNullable<GuidedLanesError["hint"]> = { pad: s.key, nearestGuide: near }
  let said = `Hint: pad ${s.key}'s nearest guide is ${near.distance.toFixed(2)} mm away at ${pt(near.at)}`
  if (near.distance > d.maxUncoupled) {
    // The stub is longer than the straight-line distance (it also runs along the guide), so climb in
    // growing steps until a re-plan routes, then bisect back down on the 0.5 mm grid (about 8 tries).
    const mm = (half: number) => `${half / 2}mm`
    let lo = Math.round(up(near.distance) * 2) - 1 // in half mm; known not to route
    let hi: number | undefined
    for (const extra of [0, 2, 4, 8, 16]) {
      if (d.replan(mm(lo + 1 + extra))) {
        hi = lo + 1 + extra
        break
      }
      lo += 1 + extra
    }
    while (hi !== undefined && hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2)
      if (d.replan(mm(mid))) hi = mid
      else lo = mid
    }
    if (hi !== undefined) {
      hint.suggestMaxUncoupled = mm(hi)
      said += `; raising maxUncoupled to ${mm(hi)} would route it`
    }
  } else {
    // Boxed in: the clear spot beside the pad (its edge plus exit and jog) nearest the guide.
    const exits = [{ x: 1, y: 0 }, { x: -1, y: 0 }, { x: 0, y: 1 }, { x: 0, y: -1 }]
      .map((e) => add(s.pos, mul(e, s.half(e) + d.band + d.width / 2)))
      .filter((q) => d.shapes.every((sh, i) => s.own.has(i) || segShapeDist(s.pos, q, sh) - d.width / 2 >= d.clearance - 1e-6))
      .sort((a, b) => dist(a, near.at) - dist(b, near.at))
    if (exits[0]) {
      hint.exit = exits[0]
      said += `; a guide through ${pt(exits[0])} (the pad's nearest clear exit) would let it tap`
    }
  }
  err.hint = hint
  err.message += ` ${said}.`
  return err
}

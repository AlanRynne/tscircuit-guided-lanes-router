/** Guide-path helpers: cleaning a drawn path, ordering pads along an end, corner cuts and lane offsets. */
import { type Pt, add, angleDeg, dir, dist, dot, isMultipleOf45, lineIntersection, mul, perpLeft, removeCollinear, sub, turnDeg } from "./geometry"
import { layerChanges } from "./viarow"
import { fail, fmt } from "./bundle"
import type { GuidedPt } from "./types"

export function cleanPath<T extends GuidedPt>(path: T[], b: { label: string; layer?: string }, geometry: "45" | "any-angle" = "45"): T[] {
  // A vertex that changes layer (shared contract, src/viarow.ts) is kept even on a straight: the via row centres on it.
  // The base layer is the bundle's (else the first one the path names).
  const base = path[0]?.layer ?? b.layer ?? path.find((q) => q.layer !== undefined)?.layer ?? ""
  const { changes } = layerChanges(path, base)
  const cuts = changes.map((c) => c.index)
  let pts: T[]
  if (!cuts.length) pts = removeCollinear(path) as T[]
  else {
    pts = []
    const bounds = [0, ...cuts, path.length - 1]
    for (let k = 0; k < bounds.length - 1; k++) {
      const run = removeCollinear(path.slice(bounds[k]!, bounds[k + 1]! + 1)) as T[]
      pts.push(...(k === 0 ? run : run.slice(1)))
    }
  }
  if (pts.length < 2) fail("UNSUPPORTED_ANGLE", b, "the path needs two distinct points")
  for (let i = 0; geometry === "45" && i < pts.length - 1; i++) {
    const d = dir(pts[i]!, pts[i + 1]!)
    if (!isMultipleOf45(d))
      fail("UNSUPPORTED_ANGLE", b, `segment runs at ${angleDeg(d).toFixed(2)}°, not a multiple of 45°`, `path segment ${i}`)
  }
  for (let i = 1; i < pts.length - 1; i++) {
    const t = Math.abs(turnDeg(dir(pts[i - 1]!, pts[i]!), dir(pts[i]!, pts[i + 1]!)))
    if (t > 90 + 1e-6)
      fail("UNSUPPORTED_ANGLE", b, `the path turns ${t.toFixed(0)}° here, which would leave an acute corner`, `path point ${i} ${fmt(pts[i]!)}`)
  }
  for (const c of layerChanges(pts, base).changes) {
    const i = pts.findIndex((q) => dist(q, c.at) < 1e-9)
    if (i === pts.length - 1)
      fail("UNSUPPORTED_ANGLE", b, `the path changes to ${c.to} at its last point, with nothing after it; put the change where the bundle still runs`, `path point ${i} ${fmt(c.at)}`)
    const t = Math.abs(turnDeg(dir(pts[i - 1]!, pts[i]!), dir(pts[i]!, pts[i + 1]!)))
    if (t > 1e-6)
      fail("UNSUPPORTED_ANGLE", b, `the path changes layer at a ${t.toFixed(0)}° corner; a via row sits on a straight, so move the change onto one`, `path point ${i} ${fmt(c.at)}`)
  }
  return pts
}

/* ------------------------------------------------------------------ */
/* Step 3: order the lanes                                             */
/* ------------------------------------------------------------------ */

/**
 * Order pads across a bundle end, in the end's own frame (S = path end, u = into the bundle,
 * n = left of u). Sorted by lateral position; ties (a second row of pins) are broken by distance
 * along the path so nested stubs never cross: the lane farthest from a tied pad group takes the
 * pad farthest back.
 */
export function orderAtEnd(pads: { key: string; pos: Pt }[], S: Pt, u: Pt, tieTol = 0.05): string[] {
  const n = perpLeft(u)
  const rows = pads.map((p) => ({ key: p.key, lat: dot(sub(p.pos, S), n), lon: dot(sub(p.pos, S), u) }))
  return rows
    .sort((a, b) => {
      if (Math.abs(a.lat - b.lat) > tieTol) return a.lat - b.lat
      const side = (a.lat + b.lat) / 2 >= 0 ? 1 : -1
      return side * (a.lon - b.lon)
    })
    .map((r) => r.key)
}

/* ------------------------------------------------------------------ */
/* Step 5: cut the corners                                             */
/* ------------------------------------------------------------------ */

/**
 * Replace every turn over 45° with two turns of half the angle joined by a cut of length `c0`: a 90°
 * turn becomes two 45° turns. On a 45° path that is every 90° turn; turns of 45° or less stay sharp.
 */
export function chamferPath(pts: Pt[], c0: number, b: { label: string }): Pt[] {
  const out: Pt[] = [pts[0]!]
  const used: number[] = new Array(pts.length - 1).fill(0)
  for (let i = 1; i < pts.length - 1; i++) {
    const din = dir(pts[i - 1]!, pts[i]!)
    const dout = dir(pts[i]!, pts[i + 1]!)
    const turn = Math.abs(turnDeg(din, dout))
    if (turn > 45 + 1e-6) {
      // The cut joins two points a back and a on: |din + dout| = 2·cos(θ/2), so a = c0 / (2·cos(θ/2)).
      const a = Math.abs(turn - 90) < 1e-6 ? c0 / Math.SQRT2 : c0 / (2 * Math.cos((turn * Math.PI) / 360))
      used[i - 1]! += a
      used[i]! += a
      out.push(sub(pts[i]!, mul(din, a)), add(pts[i]!, mul(dout, a)))
    } else out.push(pts[i]!)
  }
  out.push(pts[pts.length - 1]!)
  for (let i = 0; i < used.length; i++) {
    if (used[i]! > dist(pts[i]!, pts[i + 1]!) + 1e-9)
      fail("SEGMENT_TOO_SHORT", b, `path segment is ${dist(pts[i]!, pts[i + 1]!).toFixed(3)} mm, too short for its corner cuts (${used[i]!.toFixed(3)} mm)`, `path segment ${i}`)
  }
  return removeCollinear(out)
}

/* ------------------------------------------------------------------ */
/* Step 4: offset the lanes                                            */
/* ------------------------------------------------------------------ */

/** Offset a polyline by d along its left normal; neighbouring segments join where their offset lines meet. */
export function offsetPolyline(pts: Pt[], d: number): Pt[] {
  const segs = pts.slice(0, -1).map((p, i) => {
    const u = dir(p, pts[i + 1]!)
    return { p: add(p, mul(perpLeft(u), d)), u }
  })
  const out: Pt[] = [segs[0]!.p]
  for (let i = 1; i < segs.length; i++) {
    const x = lineIntersection(segs[i - 1]!.p, segs[i - 1]!.u, segs[i]!.p, segs[i]!.u)
    out.push(x ?? segs[i]!.p)
  }
  const last = segs[segs.length - 1]!
  out.push(add(pts[pts.length - 1]!, mul(perpLeft(last.u), d)))
  return out
}

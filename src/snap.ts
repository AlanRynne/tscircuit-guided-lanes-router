/**
 * Snapping a direct-entry guide's end onto its pads.
 *
 * A lane meets its pad with a 45° jog as long as the pad is off the lane line. When the guide's end sits a hair
 * off the pads (0.05 mm, say), or the lane pitch and the pad pitch differ by a little, some jogs come out under
 * the minimum segment and the bundle fails SEGMENT_TOO_SHORT although the guide is good. Instead of refusing,
 * the router shifts that end's last straight sideways by the jog's own size (or enough to make the jog full
 * length) and tries again, a few times at most. A shift keeps every guide segment at its angle: the last
 * straight moves square to itself and the vertex before it slides along the segment before.
 */
import type { GuidedLanesError } from "./errors"
import { dist, dot, perpLeft, sub, add, mul, dir, type Pt } from "./geometry"

/** Most retries in one snap search. */
export const SNAP_TRIES = 16

/** The short segments the final check found (exact lengths; other SEGMENT_TOO_SHORT refusals carry none). */
export function shortJogs(err: GuidedLanesError): { at: Pt; len: number }[] {
  return [err, ...(err.also ?? [])].flatMap((e) => (e.code === "SEGMENT_TOO_SHORT" && e.segment ? [{ at: e.segment.at, len: e.segment.length }] : []))
}

/**
 * The path with its start (`end` = 0) or end (`end` = 1) straight moved by `delta` to its left. Undefined when
 * the shift would bend a segment off its angle or shorten the segment before to under `keep`.
 */
export function shiftEnd<T extends Pt>(path: T[], end: 0 | 1, delta: number, keep: number): T[] | undefined {
  const P = end === 0 ? [...path].reverse() : [...path]
  const n = P.length
  if (n < 2) return undefined
  const u = dir(P[n - 2]!, P[n - 1]!)
  const nl = perpLeft(u)
  // Reversed paths flip left and right; keep `delta` to the left of the path as drawn.
  const d = end === 0 ? -delta : delta
  const move = (q: T, v: Pt): T => ({ ...q, ...add(q, v) })
  // The last straight, with any points along it (a layer change keeps its place on the straight).
  let j = n - 2
  while (j > 0 && Math.abs(dot(dir(P[j - 1]!, P[j]!), nl)) < 1e-9 && dot(dir(P[j - 1]!, P[j]!), u) > 0) j--
  const out = [...P]
  if (j === 0) {
    // The whole path is one straight: it moves whole.
    for (let k = 0; k < n; k++) out[k] = move(P[k]!, mul(nl, d))
  } else {
    // The bend before the straight slides along the segment before it, so every segment keeps its angle.
    const prev = dir(P[j - 1]!, P[j]!)
    const t = d / dot(prev, nl)
    out[j] = move(P[j]!, mul(prev, t))
    for (let k = j + 1; k < n; k++) out[k] = move(P[k]!, mul(nl, d))
    if (dist(out[j - 1]!, out[j]!) < keep || dot(sub(out[j]!, out[j - 1]!), prev) <= 0) return undefined
    if (dot(sub(out[n - 1]!, out[j]!), u) < keep) return undefined
  }
  return end === 0 ? out.reverse() : out
}

/** Shifts worth trying for jogs of these lengths: each jog removed, or each grown to the minimum. */
export function snapCandidates(jogs: { len: number }[], lmin: number): number[] {
  const t = lmin / Math.SQRT2
  const c = new Set<number>()
  for (const j of jogs) {
    const lat = j.len / Math.SQRT2
    // Removing the jog, or growing it a hair past the minimum (so it clears the check's tolerance).
    for (const v of [lat, t - lat + 1e-6]) {
      const r = v
      if (r > 1e-4) {
        c.add(r)
        c.add(-r)
      }
    }
  }
  return [...c].sort((a, b) => Math.abs(a) - Math.abs(b) || b - a)
}

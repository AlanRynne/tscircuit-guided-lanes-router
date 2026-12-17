/**
 * Local fixes the router works out itself (brief D-018).
 *
 * Some refusals are about a small piece of a drawn guide: a via row that has no room where it was put, a first
 * straight a hair too short for the stubs, a lane that passes a pad a few hundredths too close, a jog under the
 * minimum. The router knows the geometry that failed, so it can say how to move the guide's own points to clear
 * that one refusal. The error carries the edit (`guideEdit`: vertex moves, as absolute points), and `fixesFor`
 * turns it into a whole replacement guide, a mechanical fix the agent can take without asking.
 *
 * An edit clears the refusal it was made for; it isn't verified past that (the loop routes again and reads the
 * next error, if there is one). An edit that would bend a guide segment off its angle is never offered.
 */
import type { GuidedLanesError } from "./errors"
import { dist, dir, dot, perpLeft, sub, type Pt } from "./geometry"
import type { GuidedPt } from "./types"

/** Moves of a drawn guide's points that clear one refusal. */
export interface GuideEdit {
  /** One line: what the edit does and why. */
  why: string
  moves: { from: Pt; to: Pt }[]
}

const r4 = (v: number) => Math.round(v * 1e4) / 1e4
const mm = (v: number) => `${+v.toFixed(3)} mm`

/** The path with the edit's moves applied (each `from` matched to a point of the path), or undefined if one doesn't match. */
export function applyEdit<T extends Pt>(path: T[], edit: GuideEdit): T[] | undefined {
  const out = [...path]
  for (const m of edit.moves) {
    const i = path.findIndex((q) => dist(q, m.from) < 1e-4)
    if (i < 0) return undefined
    out[i] = { ...out[i]!, x: r4(m.to.x), y: r4(m.to.y) }
  }
  return out
}

/** The moves that take `path` to `moved` (points that didn't move are left out). */
export function movesOf(path: Pt[], moved: Pt[]): GuideEdit["moves"] {
  return path.flatMap((q, i) => (dist(q, moved[i]!) > 1e-9 ? [{ from: { x: q.x, y: q.y }, to: { x: moved[i]!.x, y: moved[i]!.y } }] : []))
}

/** True when every segment of `b` runs the same way as in `a` (an edit never bends a segment off its angle). */
const sameAngles = (a: Pt[], b: Pt[]) =>
  a.every((q, i) => i === 0 || (dist(b[i - 1]!, b[i]!) > 1e-3 && dot(dir(a[i - 1]!, q), dir(b[i - 1]!, b[i]!)) > 1 - 1e-9))

/** The straight (run of collinear segments, as a layer change on a straight makes) that segment `k` is part of. */
export function straightRun(path: Pt[], k: number): [number, number] {
  const u = dir(path[k]!, path[k + 1]!)
  const same = (j: number) => dot(dir(path[j]!, path[j + 1]!), u) > 1 - 1e-9
  let a = k
  let b = k
  while (a > 0 && same(a - 1)) a--
  while (b < path.length - 2 && same(b + 1)) b++
  return [a, b]
}

/**
 * Move the straight of segments `a`..`b` by `s` to its left: its inner points move with it, and the bends at
 * its ends slide along the segments either side. Undefined when it would move a pad end, or bend a segment.
 */
export function moveStraight<T extends Pt>(path: T[], [a, b]: [number, number], s: number): T[] | undefined {
  if (a === 0 || b === path.length - 2) return undefined
  const u = dir(path[a]!, path[a + 1]!)
  const n = perpLeft(u)
  const p = { x: path[a]!.x + n.x * s, y: path[a]!.y + n.y * s }
  const out = [...path]
  for (let i = a + 1; i <= b; i++) out[i] = { ...path[i]!, x: path[i]!.x + n.x * s, y: path[i]!.y + n.y * s }
  // Each end bend: where the moved straight meets the line of the segment beside it.
  for (const [i, j] of [
    [a, a - 1],
    [b + 1, b + 1],
  ] as const) {
    const v = dir(path[j]!, path[j + 1]!)
    const den = u.x * v.y - u.y * v.x
    if (Math.abs(den) < 1e-9) return undefined
    const t = ((path[i]!.x - p.x) * v.y - (path[i]!.y - p.y) * v.x) / den
    out[i] = { ...path[i]!, x: p.x + u.x * t, y: p.y + u.y * t }
  }
  return sameAngles(path, out) ? out : undefined
}

/**
 * Lengthen the path's first (`end` 0) or last (`end` 1) straight by `by`: the straight after it moves square to
 * itself, so the bend slides along the end straight and every segment keeps its angle.
 */
export function lengthenEnd<T extends Pt>(path: T[], end: 0 | 1, by: number): T[] | undefined {
  const first = end === 0 ? straightRun(path, 0) : straightRun(path, path.length - 2)
  const k = end === 0 ? first[1] + 1 : first[0] - 1
  if (k < 0 || k > path.length - 2) return undefined
  const run = straightRun(path, k)
  const len = (q: Pt[]) => dist(q[first[0]]!, q[first[1] + 1]!)
  const before = len(path)
  const u = dir(path[first[0]]!, path[first[1] + 1]!)
  const v = dir(path[k]!, path[k + 1]!)
  const sin = Math.abs(u.x * v.y - u.y * v.x)
  if (sin < 1e-6) return undefined
  for (const s of [by * sin, -by * sin]) {
    const out = moveStraight(path, run, s)
    if (out && Math.abs(len(out) - before - by) < 1e-6) return out
  }
  return undefined
}

/**
 * Move the guide straight that a lane segment `a`–`b` runs beside by `by`, away from `from`. Undefined when no
 * inner straight of the guide runs that way (the end straights stay on their pads).
 */
export function shiftAway<T extends Pt>(path: T[], a: Pt, b: Pt, from: Pt, by: number): { path: T[]; k: number } | undefined {
  const u = dir(a, b)
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
  let best: { k: number; d: number } | undefined
  for (let k = 0; k < path.length - 1; k++) {
    const g = dir(path[k]!, path[k + 1]!)
    if (Math.abs(dot(g, u)) < 1 - 1e-6) continue
    const L = dist(path[k]!, path[k + 1]!)
    const t = dot(sub(mid, path[k]!), g)
    if (t < -1e-6 || t > L + 1e-6) continue
    const d = Math.abs(dot(sub(mid, path[k]!), perpLeft(g)))
    if (!best || d < best.d) best = { k, d }
  }
  if (!best) return undefined
  const run = straightRun(path, best.k)
  const n = perpLeft(dir(path[best.k]!, path[best.k + 1]!))
  const out = moveStraight(path, run, dot(sub(from, mid), n) > 0 ? -by : by)
  return out ? { path: out, k: run[0] } : undefined
}

/** Round a shortfall up to the next 0.01 mm, plus 0.01 mm, so the edit clears the check's tolerance. */
export const clearBy = (short: number) => Math.ceil(Math.max(0, short) * 100 - 1e-6) / 100 + 0.01

/**
 * The edit for a refusal on a drawn path, from what the router left on the error: a stub that joins past the
 * first bend (`lengthen`), a lane too close to a pad (`refusal` near-pad with `padAt` and `short`), or a shift
 * the snap search found that clears a short jog (`snapTried`). Via rows carry their edit already.
 */
export function editFor(err: GuidedLanesError, path: GuidedPt[]): GuideEdit | undefined {
  if (err.guideEdit) return err.guideEdit
  if (err.lengthen) {
    const { end, by } = err.lengthen
    const out = lengthenEnd(path, end, by)
    if (out) return { why: `lengthen the guide's ${end === 0 ? "first" : "last"} straight by ${mm(by)} (its bend moves along it), so the stubs join before the bend`, moves: movesOf(path, out) }
  }
  const ref = err.refusal
  if (ref?.kind === "near-pad" && ref.padAt && ref.short !== undefined) {
    const by = clearBy(ref.short)
    const out = shiftAway(path, ref.lane[0], ref.lane[1], ref.padAt, by)
    if (out) return { why: `move the guide's straight ${out.k} ${mm(by)} away from pad ${ref.pad}, so the lanes clear it`, moves: movesOf(path, out.path) }
  }
  if (err.snapTried) return err.snapTried
  return undefined
}

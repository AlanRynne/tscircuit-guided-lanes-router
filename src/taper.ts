/**
 * Tapered taps (`taper` on a tap bundle): beside a row of taps, the lanes already running on that side sit
 * close to the pads and shift out, as a block, just before each group of new taps joins, instead of keeping
 * their final slot from their own tap on. The bundle then widens as lines join, so the band beside the row is
 * a staircase rather than a full-width strip crossed by long stubs.
 *
 * Stage 1 builds each lane's core as an offset of its node's line at the lane's final offset; this rewrites
 * those cores. A group's jog is one 45° step of the group's width, ending just before the group's first tap.
 * A jog is all or nothing: every lane it moves must have it on the straight it tapped, with a minimum
 * segment either side, and no other tap, merging branch or the jog's own lanes' stubs may sit in its way;
 * otherwise it is left out, and the lanes keep the group's slots free from their taps on, as before.
 */
import { add, dir, dist, dot, mul, perpLeft, sub, type Pt } from "./geometry"
import { along } from "./order"

export interface TaperTap {
  name: string
  node: number
  /** Distance along the node's drawn line, lateral offset (+ left), and the tap's straight as drawn. */
  s: number
  lat: number
  segA: Pt
  segB: Pt
  T: Pt
  /** Final offset in the node (offsetPolyline convention: + left of the line). */
  d: number
}

export interface TaperInput {
  /** Taps per jog (1 or more). */
  group: number
  pitch: number
  /** Minimum segment length. */
  lmin: number
  /** Along-the-line extent of a tapered tap's stub jog (its 45° step onto the lane). */
  stubJog: number
  /** Each node's drawn line (0 = trunk, i + 1 = branch i) and its parent. */
  nodeLines: Pt[][]
  parentOf: number[]
  /** Direct taps: lines that tap a straight themselves and may move. */
  taps: TaperTap[]
  /** Taps that may not move (lines from vias or approach waypoints): a jog that would have to move one is left out. */
  fixed: TaperTap[]
  /** Every lane's core by name, at its final offset; rewritten in place for lanes a jog moves. */
  cores: Map<string, Pt[]>
  /**
   * Leave out the first `drop` jogs that would be made (the last groups' first): a retry after the tapered
   * lanes failed a later check, so the lanes before those groups sit further from the pads. `dropWhy` is reported.
   */
  drop?: number
  dropWhy?: string
}

export interface TaperResult {
  /** Jogs made, per node: the group's first line, how many lines it brought, how many lanes moved. */
  jogs: { node: number; before: string; width: number; moved: number }[]
  /** Jogs left out, and why. */
  skipped: { node: number; before: string; reason: string }[]
  /** Nodes with at least one jog: their taps use the short stub jog. */
  nodes: Set<number>
}

/** A merging branch's own lanes, once present, would have to move too; keep this far from merges. */
const MERGE_CLEAR = 5
/** Gap between a jog's end and the tap it makes room for. */
const GAP = 0.05

export function taperCores(o: TaperInput): TaperResult {
  const out: TaperResult = { jogs: [], skipped: [], nodes: new Set() }
  if (o.group < 1) return out
  const nodes = [...new Set(o.taps.map((t) => t.node))]
  let dropped = 0
  for (const node of nodes) {
    const line = o.nodeLines[node]!
    const here = o.taps.filter((t) => t.node === node).sort((a, b) => a.s - b.s)
    const merges: number[] = []
    for (let ni = 1; ni < o.nodeLines.length; ni++)
      if (o.parentOf[ni] === node) {
        const bp = o.nodeLines[ni]!
        merges.push(along(line, bp[bp.length - 1]!).s)
      }
    for (const side of [1, -1]) {
      const mine = here.filter((t) => Math.sign(t.lat) === side)
      const groups: TaperTap[][] = []
      for (let i = 0; i < mine.length; i += o.group) groups.push(mine.slice(i, i + o.group))
      // Last group first: an earlier jog then lies on the straight the later one left in place.
      for (let gi = groups.length - 1; gi >= 1; gi--) {
        const g = groups[gi]!
        const first = g[0]!
        const width = g.length * o.pitch
        const skip = (reason: string) => out.skipped.push({ node, before: first.name, reason })
        const moved = mine.filter((t) => t.s < first.s - 1e-9)
        if (!moved.length) continue
        const pinned = o.fixed.find((t) => t.node === node && Math.sign(t.lat) === side && t.s < first.s - 1e-9)
        if (pinned) {
          skip(`${pinned.name} comes in through a via or approach and can't move`)
          continue
        }
        const end = first.s - GAP
        const start = end - width
        const blocker = [...here, ...o.fixed.filter((t) => t.node === node)].find((t) => !g.includes(t) && t.s > start - o.stubJog - o.lmin - 1e-9 && t.s < first.s - 1e-9)
        if (blocker) {
          skip(`${blocker.name} taps too close before it`)
          continue
        }
        if (merges.some((m) => m < first.s + MERGE_CLEAR)) {
          skip("a branch merges before it")
          continue
        }
        const u = dir(first.segA, first.segB)
        const anchor = add(first.segA, mul(u, dot(sub(first.T, first.segA), u)))
        const plans: { name: string; core: Pt[] }[] = []
        let why: string | undefined
        for (const t of moved) {
          const core = o.cores.get(t.name)!
          const sign = Math.sign(first.d - t.d)
          if (!sign || g.some((m) => Math.sign(m.d - t.d) !== sign)) {
            why = `${t.name} doesn't sit on one side of the group`
            break
          }
          const next = jogCore(core, anchor, u, t, width * sign, o.lmin)
          if (typeof next === "string") {
            why = `${t.name}: ${next}`
            break
          }
          plans.push({ name: t.name, core: next })
        }
        if (why) {
          skip(why)
          continue
        }
        if (dropped < (o.drop ?? 0)) {
          dropped++
          skip(`left out after the tapered lanes failed a check${o.dropWhy ? `: ${o.dropWhy}` : ""}`)
          continue
        }
        for (const p of plans) o.cores.set(p.name, p.core)
        out.jogs.push({ node, before: first.name, width: g.length, moved: plans.length })
        out.nodes.add(node)
      }
    }
  }
  return out
}

/**
 * The core with everything before the jog moved `shift` (+ left of u), and one 45° step back to it ending GAP
 * before the anchor's square projection. The jog and the lane's own tap must share one straight of the core.
 * Points before the tap are only moved (they are cut off at the tap later), so their lengths stay as they were.
 */
function jogCore(core: Pt[], anchor: Pt, u: Pt, tap: TaperTap, shift: number, lmin: number): Pt[] | string {
  const n = perpLeft(u)
  const width = Math.abs(shift)
  for (let i = 0; i < core.length - 1; i++) {
    const A = core[i]!
    const B = core[i + 1]!
    if (dot(dir(A, B), u) < 1 - 1e-9) continue
    const L = dist(A, B)
    const tEnd = dot(sub(anchor, A), u) - GAP
    const tStart = tEnd - width
    if (tEnd < -1e-9 || tEnd > L + 1e-9) continue
    // Is this the straight the lane runs on beside its own tap?
    const tTap = dot(sub(tap.T, A), u)
    if (tTap < -1e-6 || tTap > tStart + 1e-6) return "its tap isn't on the jog's straight"
    if (tStart < lmin - 1e-9 || L - tEnd < lmin - 1e-9) return "a bend is too near the jog"
    const move = mul(n, shift)
    const head = core.slice(0, i + 1).map((q) => add(q, move))
    return [...head, add(add(A, mul(u, tStart)), move), add(A, mul(u, tEnd)), ...core.slice(i + 1)]
  }
  return "no straight of its lane runs past the group's taps"
}

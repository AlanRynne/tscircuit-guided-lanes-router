import { type Pt, type RectShape, add, cross, dist, dot, mul, norm, perpLeft, pointSegDist, segShapeDist, sub } from "./geometry"

/**
 * The comb: a clean tree drawn the way a person would, before any grid search.
 *
 * A hand-drawn tap tree is nearly always the same picture: the guide is the trunk, and every group of pads
 * too far from it to tap it directly gets one straight branch, square to the trunk, running beside the
 * group and ending on the trunk. Each pad taps its branch square (the guides planner does the rest). This
 * file only draws those branches; `planForWith` hands each candidate set to the guides planner (with stage 1
 * as the check) and takes the first that routes, so a comb is used only when it is a clean, valid tree.
 *
 * - Pads near enough to tap the trunk (their stub within `maxUncoupled`) need no branch.
 * - The rest are grouped per straight of the trunk and per side, by where they sit along it: pads whose
 *   positions along the straight lie within `colGap` of each other form one group (a column).
 * - A column's branch runs square to the straight, from just past its farthest pad to the trunk, beside
 *   the column: on the side and at the offset where its block of lanes clears every obstacle and every pad
 *   still gets a square exit and its jog. A group spread along the straight (a row of pads) gets an L:
 *   a run along the row on the trunk side, then a stem to the trunk.
 *
 * Candidates differ in which side of its column each branch prefers; they come cheapest first.
 */

export interface CombStart {
  key: string
  pos: Pt
  /** Half the pad's extent along a unit direction. */
  half: (e: Pt) => number
}

export interface CombInput {
  /** The drawn path (the trunk), cleaned; its last point is the bundle's end. */
  trunk: Pt[]
  /** Keep the drawn trunk as it is (drawn branches end on it). */
  fixedTrunk?: boolean
  starts: CombStart[]
  shapes: RectShape[]
  width: number
  pitch: number
  clearance: number
  maxUncoupled: number
  /** Shortest segment, and the 45° jog onto a lane. */
  lmin: number
  jog: number
  /** Corner cut for a block of n lanes (stage 1's), so a branch joins clear of the trunk's bends. */
  cornerFor: (n: number) => number
}

/** How far a pad reaches from its centre, at most (either axis). */
const padReach = (st: CombStart) => Math.max(st.half({ x: 1, y: 0 }), st.half({ x: 0, y: 1 }))

interface Placed {
  key: string
  start: CombStart
  seg: number
  /** Distance along the trunk (from its start) and signed distance from it (left positive). */
  s: number
  lat: number
}

interface Group {
  seg: number
  side: number
  pads: Placed[]
}

/** The trunk point at distance s along it, on straight k, and that straight's direction. */
function trunkAt(T: Pt[], k: number, s: number, acc: number[]) {
  const u = norm(sub(T[k + 1]!, T[k]!))
  return { p: add(T[k]!, mul(u, s - acc[k]!)), u }
}

/**
 * Candidate combs, best first: the drawn trunk when its band is clear, then a staircase that follows
 * the guide and jogs 45° only in the gaps between pad columns, then the trunk shifted to each side with a
 * jog back onto the drawn end. Each trunk gets its candidate branch sets (one straight branch per column).
 */
export function combPlans(I: CombInput, maxTrunks = 4): { trunk: Pt[]; branches: Pt[][] }[] {
  const out: { trunk: Pt[]; branches: Pt[][] }[] = []
  const trunks = I.fixedTrunk ? [I.trunk] : trunkCandidates(I, maxTrunks)
  for (const trunk of trunks) for (const branches of combBranches({ ...I, trunk })) out.push({ trunk, branches })
  return out
}

/**
 * The trunks to try: the drawn one first, then (for a straight guide whose band runs into pads) a staircase
 * and the nearest clear parallel line on each side. A moved trunk runs past every pad, then steps back onto the drawn end: one
 * 45° jog where it fits beyond the pads, else a square step.
 */
function trunkCandidates(I: CombInput, max: number): Pt[][] {
  const T = I.trunk
  const N = I.starts.length
  const hw = (n: number) => ((Math.max(1, n) - 1) * I.pitch) / 2 + I.width / 2
  // Tap lanes keep their final slots along the whole trunk, so it is cleared for every lane.
  const need = hw(N) + I.clearance
  // A pad of the bus beside the trunk taps it: room for its exit and jog too, beyond the band.
  const tapRoom = I.lmin + I.jog
  const clearPoly = (P: Pt[]) =>
    P.slice(1).every(
      (b, i) =>
        I.shapes.every((sh) => segShapeDist(P[i]!, b, sh) >= need - 1e-9) &&
        I.starts.every((st) => pointSegDist(st.pos, P[i]!, b) - padReach(st) >= need + tapRoom - 1e-9),
    )
  // The drawn trunk always comes first: pads of the bus that sit in its band only need to tap it, which stage 1
  // checks. A moved trunk is a fallback, never preferred, since it lengthens every lane.
  const out: Pt[][] = [T]
  if (clearPoly(T) || T.length !== 2) return out
  const [A, E] = [T[0]!, T[1]!]
  const u = norm(sub(E, A))
  const nrm = perpLeft(u)
  const L = dist(A, E)
  const corner = I.cornerFor(N)
  const tail = 2 * corner + 2 * I.lmin
  // Past every pad and its exit: where a moved trunk may turn back.
  const lastPad = Math.max(...I.starts.map((s) => dot(sub(s.pos, A), u) + s.half(u)))
  const turnFrom = lastPad + need + I.lmin + corner
  const shape = (d: number): Pt[] | undefined => {
    const at = (x: number, y: number) => add(add(A, mul(u, x)), mul(nrm, y))
    // A 45° jog that starts past the pads.
    const xJog = L - tail - Math.abs(d)
    if (xJog >= turnFrom) return [at(0, d), at(xJog, d), at(xJog + Math.abs(d), 0), E]
    // Else a square step back, as late as the end's straight allows.
    const xStep = L - tail
    if (xStep >= turnFrom && Math.abs(d) >= 2 * corner + I.lmin) return [at(0, d), at(xStep, d), at(xStep, 0), E]
    return undefined
  }
  const stair = staircase(I, A, E, need, corner)
  if (stair && out.length < max) out.push(stair)
  // As far out as the pads go, and a bundle's width beyond.
  const reachOut = Math.max(...I.starts.map((s) => Math.abs(cross(u, sub(s.pos, A))))) + 2 * need + 8
  const step = Math.max(0.25, I.pitch)
  const sides = new Set<number>()
  for (let k = 1; sides.size < 2 && out.length < max && k * step <= reachOut; k++)
    for (const d of [k * step, -k * step]) {
      if (sides.has(Math.sign(d)) || out.length >= max) continue
      const P = shape(d)
      if (!P || !clearPoly(P)) continue
      // The nearest clear line on each side only: the next one out is the same trunk a step further.
      sides.add(Math.sign(d))
      out.push(P)
    }
  return out
}

/**
 * A trunk that follows the free space beside the drawn straight guide: runs parallel to it, stepping
 * sideways by 45° jogs where the pads force it (a staggered field), as near the drawn line as it can, with
 * few jogs. A small dynamic programme along the guide, in steps of `dx`: state = sideways offset, heading
 * (straight on, or 45° either way) and how long the current run is (a run between turns must be long enough
 * for stage 1 to cut both its corners). Ends on the drawn line, heading along it, a tail before the end.
 */
function staircase(I: CombInput, A: Pt, E: Pt, need: number, corner: number): Pt[] | undefined {
  const u = norm(sub(E, A))
  const nrm = perpLeft(u)
  const L = dist(A, E)
  const dx = Math.max(0.5, I.pitch)
  const slices = Math.floor(L / dx)
  if (slices < 4) return undefined
  const far = Math.max(...I.starts.map((s) => Math.abs(cross(u, sub(s.pos, A))))) + need + 4
  const M = Math.ceil(far / dx)
  const nOff = 2 * M + 1
  const at = (i: number, j: number) => add(add(A, mul(u, Math.min(L, i * dx))), mul(nrm, (j - M) * dx))
  // Obstacles by where they lie along the guide, for the clearance checks.
  const shapes = I.shapes.map((sh) => ({ sh, a: dot(sub(sh.center, A), u), r: Math.hypot(sh.width, sh.height) / 2 + need + dx }))
  const near = (i: number) => shapes.filter((o) => Math.abs(o.a - (i + 0.5) * dx) <= o.r + dx).map((o) => o.sh)
  const nearBySlice = [...Array(slices).keys()].map(near)
  // The lanes a trunk carries at each point, and where they sit across it. Taps keep their final slots, and
  // the earliest joiners take the middle slots (src/order.ts), so the band grows outwards from the middle as
  // lines join: right-hand joiners below it, left-hand above. A line counts from a column's reach before its
  // pad (its branch may join that early). Sides are taken against the trunk where it is.
  const pads = I.starts.map((st) => ({ a: dot(sub(st.pos, A), u) - I.maxUncoupled, lat: cross(u, sub(st.pos, A)) }))
  const N = I.starts.length
  const p = I.pitch
  const wobble = 3
  const okMemo = new Map<number, boolean>()
  const stepOK = (i: number, j: number, h: number) => {
    const k = (i * nOff + j) * 3 + h + 1
    let v = okMemo.get(k)
    if (v === undefined) {
      const a = at(i, j)
      const b = at(i + 1, j + h)
      const off = (j - M) * dx
      const x = (i + 1) * dx
      // A pad's side is set where it joins, against the trunk there, which may sit up to `wobble` either
      // way of here: a pad that near the trunk counts on whichever side widens the band.
      let lowR = 0
      let highR = 0
      let r = 0
      let l = 0
      for (const q of pads) {
        if (q.lat < off - wobble) lowR++
        if (q.lat < off + wobble) highR++
        if (q.a <= x) q.lat < off ? r++ : l++
      }
      v = j + h >= 0 && j + h < nOff
      if (v && r + l > 0) {
        const lo = (lowR - r - (N - 1) / 2) * p - I.width / 2
        const hi = (highR + l - 1 - (N - 1) / 2) * p + I.width / 2
        const side = perpLeft(norm(sub(b, a)))
        const c = mul(side, (lo + hi) / 2)
        const rad = (hi - lo) / 2 + I.clearance
        v =
          nearBySlice[i]!.every((sh) => segShapeDist(add(a, c), add(b, c), sh) >= rad - 1e-9) &&
          // A bus pad beside the band taps it: room for its exit and jog too.
          I.starts.every((st) => pointSegDist(st.pos, add(a, c), add(b, c)) - padReach(st) >= rad + I.lmin + I.jog - 1e-9)
      }
      okMemo.set(k, v)
    }
    return v
  }
  // Runs between 45° turns: at least a corner length (what stage 1 needs to offset the inner lane).
  const K = Math.ceil(corner / dx)
  // Columns of pads: the trunk should run straight past each (its branches join there, square), and
  // turn only in the gaps between them.
  const colGap = Math.max(2.5, 4 * I.pitch)
  const along = I.starts.map((st) => dot(sub(st.pos, A), u)).sort((a, b) => a - b)
  const zones: [number, number][] = []
  for (const a of along) {
    const z = zones[zones.length - 1]
    if (z && a - z[1] <= colGap) z[1] = a
    else zones.push([a, a])
  }
  const margin = Math.max(3, corner + 2 * I.lmin)
  // On the end side a column's branch joins after its pads (the side it prefers): the trunk stays straight
  // past that foot by a corner either way, so the branch is never pushed round to the far side of its column.
  const pad = Math.max(...I.starts.map((st) => st.half(u)))
  const after = ([a, b]: [number, number]) => {
    const n = along.filter((x) => x >= a - 1e-9 && x <= b + 1e-9).length
    const half = ((Math.max(1, n) - 1) * p) / 2 + I.width / 2
    return Math.max(margin, pad + I.lmin + I.jog + half + 0.25 + I.cornerFor(n) + I.lmin + corner)
  }
  const ends = zones.map(after)
  const inZone = new Uint8Array(slices + 1)
  for (let i = 0; i <= slices; i++) inZone[i] = zones.some(([a, b], z) => i * dx >= a - margin && i * dx <= b + ends[z]!) ? 1 : 0
  const turnCost = 6
  const offCost = 0.15
  const S = nOff * 3 * (K + 1)
  const id = (j: number, h: number, k: number) => (j * 3 + (h + 1)) * (K + 1) + k
  let cost = new Float64Array(S).fill(Infinity)
  const from: Int32Array[] = []
  // Start anywhere sideways (the trunk's far end is free), heading along the guide, a full run behind it.
  for (let j = 0; j < nOff; j++) cost[id(j, 0, K)] = offCost * Math.abs(j - M) * dx
  const tailSlices = Math.ceil((2 * corner + 2 * I.lmin) / dx)
  for (let i = 0; i < slices; i++) {
    const next = new Float64Array(S).fill(Infinity)
    const par = new Int32Array(S).fill(-1)
    for (let j = 0; j < nOff; j++)
      for (let h = -1; h <= 1; h++)
        for (let k = 0; k <= K; k++) {
          const c = cost[id(j, h, k)]!
          if (c === Infinity) continue
          for (let h2 = -1; h2 <= 1; h2++) {
            const turn = h2 !== h
            if (turn && k < K) continue
            // The end's tail runs straight along the drawn line.
            if (i >= slices - tailSlices && (h2 !== 0 || j !== M)) continue
            // Straight past every column: its branches join there.
            if (inZone[i] && h2 !== 0) continue
            if (!stepOK(i, j, h2)) continue
            const j2 = j + h2
            const k2 = turn ? 1 : Math.min(K, k + 1)
            const c2 = c + dx * (h2 ? Math.SQRT2 : 1) + (turn ? turnCost : 0) + offCost * Math.abs(j2 - M) * dx
            const t = id(j2, h2, k2)
            if (c2 < next[t]!) {
              next[t] = c2
              par[t] = id(j, h, k)
            }
          }
        }
    from.push(par)
    cost = next
  }
  let best = -1
  for (let k = 0; k <= K; k++) if (cost[id(M, 0, k)]! < (best < 0 ? Infinity : cost[best]!)) best = id(M, 0, k)
  if (best < 0 || cost[best] === Infinity) return undefined
  const js: number[] = []
  for (let i = slices, st = best; i >= 0; i--) {
    js.push(Math.floor(st / (3 * (K + 1))))
    if (i > 0) st = from[i - 1]![st]!
  }
  js.reverse()
  const pts: Pt[] = js.map((j, i) => at(i, j))
  pts.push(E)
  // Collinear points out.
  const out: Pt[] = [pts[0]!]
  for (let i = 1; i < pts.length; i++) {
    const q = pts[i]!
    if (dist(q, out[out.length - 1]!) < 1e-9) continue
    if (out.length >= 2 && Math.abs(cross(sub(out[out.length - 1]!, out[out.length - 2]!), sub(q, out[out.length - 1]!))) < 1e-9) out.pop()
    out.push(q)
  }
  return out.length >= 2 ? out : undefined
}

/** Candidate branch sets, best first. Empty when every pad can tap the trunk or nothing fits. */
export function combBranches(I: CombInput): Pt[][][] {
  const T = I.trunk
  if (T.length < 2) return []
  const acc = [0]
  for (let k = 1; k < T.length; k++) acc.push(acc[k - 1]! + dist(T[k - 1]!, T[k]!))
  const hw = (n: number) => ((Math.max(1, n) - 1) * I.pitch) / 2 + I.width / 2
  // A pad taps the trunk directly only when it sits close beside the bundle, as a person would draw it: just past
  // the band's edge with room for its exit and jog (and never beyond maxUncoupled). Pads further out get a branch,
  // rather than a long uncoupled stub of their own.
  const reach = Math.min(I.maxUncoupled - I.jog - I.lmin, hw(I.starts.length) + I.clearance + 2 + I.lmin + I.jog)
  const placed: Placed[] = []
  const far: Placed[] = []
  // Each pad belongs to the longest straight it sits beside (its foot on the straight), else to the
  // nearest: the main run of the trunk collects the columns, not the short steps at its ends.
  const segs = [...Array(T.length - 1).keys()].sort((a, b) => acc[b + 1]! - acc[b]! - (acc[a + 1]! - acc[a]!))
  for (const st of I.starts) {
    const at = (k: number): Placed => {
      const a = T[k]!
      const u = norm(sub(T[k + 1]!, a))
      const t = dot(sub(st.pos, a), u)
      return { key: st.key, start: st, seg: k, s: acc[k]! + Math.max(0, Math.min(acc[k + 1]! - acc[k]!, t)), lat: cross(u, sub(st.pos, a)) }
    }
    const inside = (k: number) => {
      const t = dot(sub(st.pos, T[k]!), norm(sub(T[k + 1]!, T[k]!)))
      return t > 0 && t < acc[k + 1]! - acc[k]!
    }
    const k = segs.find(inside)
    const best = k !== undefined ? at(k) : at(segs.reduce((m, j) => (pointSegDist(st.pos, T[j]!, T[j + 1]!) < pointSegDist(st.pos, T[m]!, T[m + 1]!) ? j : m)))
    placed.push(best)
    if (k === undefined || Math.abs(best.lat) > reach) far.push(best)
  }
  if (!far.length) return []

  // Columns: along each straight and side, pads within colGap of their neighbours along it.
  const colGap = Math.max(2.5, 4 * I.pitch)
  const groups: Group[] = []
  const keyOf = (q: Placed) => `${q.seg}:${Math.sign(q.lat) || 1}`
  const bySide = new Map<string, Placed[]>()
  for (const q of far) (bySide.get(keyOf(q)) ?? bySide.set(keyOf(q), []).get(keyOf(q))!).push(q)
  for (const list of bySide.values()) {
    list.sort((a, b) => a.s - b.s)
    let cur: Placed[] = []
    for (const q of list) {
      if (cur.length && q.s - cur[cur.length - 1]!.s > colGap) {
        groups.push({ seg: cur[0]!.seg, side: Math.sign(cur[0]!.lat) || 1, pads: cur })
        cur = []
      }
      cur.push(q)
    }
    if (cur.length) groups.push({ seg: cur[0]!.seg, side: Math.sign(cur[0]!.lat) || 1, pads: cur })
  }
  // Near pads that sit in a column's span tap its branch if it is nearer (the guides planner picks the
  // nearest straight), so the branch carries them too: size its block for them.
  const carried = (g: Group, s0: number, s1: number) =>
    g.pads.length + placed.filter((q) => !far.includes(q) && q.seg === g.seg && Math.sign(q.lat) === g.side && q.s > s0 - 1e-9 && q.s < s1 + 1e-9).length

  const ext = Math.max(I.lmin, 0.5)
  const clear = (a: Pt, b: Pt, need: number) => I.shapes.every((sh) => segShapeDist(a, b, sh) >= need - 1e-9)

  /** A column's branch at offset `off` along the straight from the column (signed: + towards the end). */
  const columnAt = (g: Group, off: number): { pts: Pt[]; at: number; n: number } | undefined => {
    const k = g.seg
    const sMin = Math.min(...g.pads.map((q) => q.s))
    const sMax = Math.max(...g.pads.map((q) => q.s))
    const sb = (off > 0 ? sMax : sMin) + off
    const L = acc[k + 1]! - acc[k]!
    const n = carried(g, Math.min(sb, sMin), Math.max(sb, sMax))
    const corner = I.cornerFor(n) + I.lmin
    // Join the straight clear of its ends (bends, or the end of the bundle) by a corner.
    if (sb < acc[k]! + corner || sb > acc[k]! + L - corner - I.cornerFor(I.starts.length)) return undefined
    const { p: foot, u } = trunkAt(T, k, sb, acc)
    const nrm = mul(perpLeft(u), g.side)
    const depth = Math.max(...g.pads.map((q) => Math.abs(q.lat))) + ext
    const tip = add(foot, mul(nrm, depth))
    // Every pad leaves square towards the branch: room for its exit and the jog, within maxUncoupled.
    for (const q of g.pads) {
      const d = Math.abs(q.s - sb)
      const e = q.s < sb ? u : mul(u, -1)
      if (d < q.start.half(e) + I.lmin + I.jog + hw(n) || d > I.maxUncoupled) return undefined
    }
    // The branch's block clears everything, from its tip to a corner's length short of the trunk.
    const stop = add(foot, mul(nrm, Math.min(depth, I.cornerFor(n) + hw(I.starts.length) + I.clearance)))
    if (!clear(tip, stop, hw(n) + I.clearance)) return undefined
    return { pts: [tip, foot], at: sb, n }
  }

  /** A row's L: a run along the row on the trunk side, then square to the trunk at its end nearer the bundle's end. */
  const rowAt = (g: Group, off: number): { pts: Pt[]; at: number; n: number } | undefined => {
    const k = g.seg
    const sMin = Math.min(...g.pads.map((q) => q.s))
    const sMax = Math.max(...g.pads.map((q) => q.s))
    const n = g.pads.length
    const near = Math.min(...g.pads.map((q) => Math.abs(q.lat)))
    const level = near - off
    if (level < I.cornerFor(n) + hw(I.starts.length) + I.clearance + I.lmin) return undefined
    const sb = sMax + ext + I.cornerFor(n)
    const L = acc[k + 1]! - acc[k]!
    if (sb > acc[k]! + L - I.cornerFor(I.starts.length) - I.cornerFor(n) || sMin - ext < acc[k]!) return undefined
    const { p: foot, u } = trunkAt(T, k, sb, acc)
    const nrm = mul(perpLeft(u), g.side)
    const a = add(trunkAt(T, k, sMin - ext, acc).p, mul(nrm, level))
    const corner = add(foot, mul(nrm, level))
    for (const q of g.pads) {
      const d = Math.abs(q.lat) - level
      if (d < q.start.half(mul(nrm, -1)) + I.lmin + I.jog + hw(n) || d > I.maxUncoupled) return undefined
    }
    if (!clear(a, corner, hw(n) + I.clearance)) return undefined
    return { pts: [a, corner, foot], at: sb, n }
  }

  const span = (g: Group) => Math.max(...g.pads.map((q) => q.s)) - Math.min(...g.pads.map((q) => q.s))
  const lats = (g: Group) => Math.max(...g.pads.map((q) => Math.abs(q.lat))) - Math.min(...g.pads.map((q) => Math.abs(q.lat)))
  const isRow = (g: Group) => g.pads.length > 1 && span(g) > Math.max(colGap, 2 * lats(g))

  /** Every placement a group can take, nearest first: offsets in half-millimetre steps out to maxUncoupled, either side. */
  const options = (g: Group, prefer: number) => {
    const out: { pts: Pt[]; at: number; n: number; cost: number }[] = []
    const step = 0.25
    for (let d = step; d <= I.maxUncoupled + 1e-9; d += step)
      for (const sgn of [prefer, -prefer]) {
        const r = isRow(g) ? rowAt(g, d) : columnAt(g, sgn * d)
        if (r) out.push({ ...r, cost: d + (sgn === prefer ? 0 : 0.01) })
        if (isRow(g)) break
      }
    return out.sort((a, b) => a.cost - b.cost)
  }

  /** Branches on one straight and side must stay apart: their blocks may not meet. */
  const apart = (a: { at: number; n: number; seg: number; side: number }, b: { at: number; n: number; seg: number; side: number }) =>
    a.seg !== b.seg || a.side !== b.side || Math.abs(a.at - b.at) >= hw(a.n) + hw(b.n) + I.clearance + 2 * I.lmin

  const sets: Pt[][][] = []
  const seen = new Set<string>()
  // Towards the end first (the lines then never run back away from it), then away from it.
  for (const prefer of [1, -1]) {
    const chosen: { pts: Pt[]; at: number; n: number; seg: number; side: number }[] = []
    // Biggest groups first: they need the most room.
    for (const g of [...groups].sort((a, b) => b.pads.length - a.pads.length)) {
      const pick = options(g, prefer).find((o) => chosen.every((c) => apart(c, { ...o, seg: g.seg, side: g.side })))
      // No branch fits this group: leave its pads to tap whatever straight is nearest (the guides planner
      // says if none can).
      if (!pick) continue
      chosen.push({ ...pick, seg: g.seg, side: g.side })
    }
    const set = chosen.sort((a, b) => a.at - b.at).map((c) => c.pts)
    const key = JSON.stringify(set)
    if (!seen.has(key)) {
      seen.add(key)
      sets.push(set)
    }
  }
  return sets
}

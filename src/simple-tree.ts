/**
 * The simplest tree every pad can tap (prototype).
 *
 * Score, in this order: every pad taps a straight square-on within maxUncoupled (must hold); every straight has
 * room for the lanes it carries (must hold); fewest straights; shortest taps; shortest guide.
 *
 * Candidates are long free straights along and across the row's axis. A tree is a set of them, each joined to one
 * already in the tree where they cross, starting from the stub square out of the row. The search is a beam over
 * whole trees by number of straights, so it returns the best tree for each budget (trunk only, one more, ...).
 *
 * Pure: no imports, runs in a browser.
 */
import type { CtInput, CtObstacle, CtPt } from "./channel-tree"

export interface StLine {
  axis: "h" | "v"
  /** y of a horizontal line, x of a vertical one. */
  c: number
  /** Free interval along the line. */
  a: number
  b: number
  /** Room (distance to copper) sampled every `g` from `a`. */
  d: Float32Array
}
export interface StTree {
  /** Number of straights (lines) in the tree. */
  lines: number
  uncovered: number[]
  /** Sum of tap lengths, mm. */
  taps: number
  /** Guide length, mm. */
  length: number
  path: CtPt[]
  branches: CtPt[][]
  /** Pad index → the point its tap lands on. */
  feet: (CtPt | undefined)[]
  /** Pad index → its tap's length (Infinity when it has none). */
  cost: number[]
  /** The tightest spot: spare room beside the bands and between a pad and the band it taps, mm. */
  room: number
  /** Length of guide in a channel with no room to spare beside its band, mm. */
  narrow: number
}
export interface StResult {
  /** Best tree per budget (index = number of straights - 1); undefined where the beam found none. */
  ladder: (StTree | undefined)[]
  /** The simplest tree that serves every pad, else the one serving most. */
  best?: StTree
  candidates: StLine[]
  ms: number
}

interface Opt {
  line: number
  t: number
  lat: number
  /** Tap length: the square leg plus any leg along the line. */
  cost: number
}
interface Node {
  line: number
  parent: number // index into nodes, -1 for the trunk
  at: number // junction coordinate along this line (for the trunk: the row end)
  pat: number // junction coordinate along the parent line
}

export function simpleTree(inp: CtInput & { maxLines?: number; beam?: number; scan?: number; strict?: number[]; debugTree?: { axis: string; c: number; parent: number }[] }): StResult {
  const t0 = performance.now()
  const log = (m: string) => (globalThis as any).CT_LOG?.(`${Math.round(performance.now() - t0)}ms ${m}`)
  const g = 0.25
  const scan = inp.scan ?? 1
  const W = inp.beam ?? 60
  /** Spare room a tree must keep at its tightest spot: one pitch. */
  const minRoom = 0
  const maxLines = inp.maxLines ?? 10
  const b = inp.bounds
  const N = inp.row.length
  const p = inp.pitch
  const w = inp.width
  const cl = inp.clearance
  const lmin = Math.max(1.5 * w, 0.2)
  const jog = Math.max(lmin, p)
  const half = (n: number) => ((n - 1) * p) / 2 + w / 2 + cl
  const cut = (n: number) => Math.SQRT1_2 * (2 * Math.tan(Math.PI / 8) * (((n - 1) * p) / 2) + lmin) + lmin
  const avg = (xs: number[]) => xs.reduce((s, v) => s + v, 0) / xs.length
  const c = { x: avg(inp.row.map((q) => q.x)), y: avg(inp.row.map((q) => q.y)) }
  const spanX = Math.max(...inp.row.map((q) => q.x)) - Math.min(...inp.row.map((q) => q.x))
  const spanY = Math.max(...inp.row.map((q) => q.y)) - Math.min(...inp.row.map((q) => q.y))
  const rowH = spanX >= spanY
  const tc = { x: avg(inp.taps.map((q) => q.x)), y: avg(inp.taps.map((q) => q.y)) }
  const dirN = rowH ? Math.sign(tc.y - c.y) || -1 : Math.sign(tc.x - c.x) || 1

  // 1. Room: distance to copper (obstacles and the bus's tap pads; the row is left out) on a fine grid.
  const x0 = c.x - Math.floor((c.x - b.minX) / g) * g
  const y0 = c.y - Math.floor((c.y - b.minY) / g) * g
  const nx = Math.floor((b.maxX - x0) / g) + 1
  const ny = Math.floor((b.maxY - y0) / g) + 1
  const blocked = new Uint8Array(nx * ny)
  const padShape = (q: CtPt & { width?: number; height?: number }): CtObstacle => ({ center: q, width: q.width ?? 0.6, height: q.height ?? 0.6 })
  const tapShapes = inp.taps.map(padShape)
  const stamp = (o: CtObstacle) => {
    const r = Math.hypot(o.width, o.height) / 2
    const i0 = Math.max(0, Math.floor((o.center.x - r - x0) / g))
    const i1 = Math.min(nx - 1, Math.ceil((o.center.x + r - x0) / g))
    const j0 = Math.max(0, Math.floor((o.center.y - r - y0) / g))
    const j1 = Math.min(ny - 1, Math.ceil((o.center.y + r - y0) / g))
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (shapeDist({ x: x0 + i * g, y: y0 + j * g }, o) <= g * 0.5) blocked[j * nx + i] = 1
  }
  for (const o of inp.obstacles) stamp(o)
  for (const o of tapShapes) stamp(o)
  for (const q of inp.row) stamp(padShape(q))
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const x = x0 + i * g
      const y = y0 + j * g
      if (x < b.minX + inp.edgeClearance || x > b.maxX - inp.edgeClearance || y < b.minY + inp.edgeClearance || y > b.maxY - inp.edgeClearance) blocked[j * nx + i] = 1
    }
  const dist = chamfer(blocked, nx, ny)
  for (let k = 0; k < dist.length; k++) dist[k] = Math.max(0, dist[k]! * g - g * 0.25)
  log(`room ${nx}x${ny}`)

  // 2. Candidate straights: free runs along and across the row, every `scan` mm, aligned on the row centre.
  const h1 = half(1) + 0.05
  const minLen = 6
  const lines: StLine[] = []
  const addRuns = (axis: "h" | "v", cc: number) => {
    const n = axis === "h" ? nx : ny
    const fixed = Math.round(((axis === "h" ? cc - y0 : cc - x0) as number) / g)
    if (fixed < 0 || fixed >= (axis === "h" ? ny : nx)) return
    const at = (k: number) => (axis === "h" ? dist[fixed * nx + k]! : dist[k * nx + fixed]!)
    let s = -1
    for (let k = 0; k <= n; k++) {
      const free = k < n && at(k) >= h1
      if (free && s < 0) s = k
      if (!free && s >= 0) {
        if ((k - 1 - s) * g >= minLen) {
          const d = new Float32Array(k - s)
          for (let q = s; q < k; q++) d[q - s] = at(q)
          const o = axis === "h" ? x0 : y0
          lines.push({ axis, c: cc, a: o + s * g, b: o + (k - 1) * g, d })
        }
        s = -1
      }
    }
  }
  // Every `scan` mm, plus the middle of each channel: lines whose room is a local best among their neighbours.
  for (const axis of ["h", "v"] as const) {
    const o = axis === "h" ? c.y : c.x
    const lo = axis === "h" ? b.minY : b.minX
    const hi = axis === "h" ? b.maxY : b.maxX
    const fine: StLine[][] = []
    for (let v = o - Math.floor((o - lo) / g) * g; v <= hi; v += g) {
      const from = lines.length
      addRuns(axis, +v.toFixed(4))
      fine.push(lines.splice(from))
    }
    const mean = (l: StLine) => {
      let m = 0
      for (let i = 0; i < l.d.length; i++) m += Math.min(8, l.d[i]!)
      return m / l.d.length
    }
    const per = Math.round(scan / g)
    const o0 = Math.round((o - (o - Math.floor((o - lo) / g) * g)) / g)
    fine.forEach((row, k) => {
      for (const l of row) {
        const onGrid = (k - o0) % per === 0
        const over = (m: StLine) => Math.min(l.b, m.b) - Math.max(l.a, m.a) >= 0.5 * (l.b - l.a)
        const ml = mean(l)
        const peak = [k - 1, k + 1].every((kk) => !(fine[kk] ?? []).some((m) => over(m) && mean(m) > ml + (kk < k ? 0 : 1e-6))) && [k - 1, k + 1].some((kk) => (fine[kk] ?? []).some((m) => over(m) && mean(m) < ml - 1e-6))
        if (onGrid || peak) lines.push(l)
      }
    })
  }
  // What "wide" means on this board: the room in the middle of its better channels (upper quartile of the candidates' median room).
  const meds = lines.map((l) => Array.from(l.d).sort((u, v) => u - v)[l.d.length >> 1]!).sort((u, v) => u - v)
  const WIDE = +(process.env.ST_WIDE ?? 0) || (meds[Math.floor(meds.length * 0.75)] ?? 1)
  log(`candidates ${lines.length} wide ${WIDE.toFixed(2)}`)
  const roomOn = (l: StLine, t1: number, t2: number) => {
    let m = Infinity
    const i1 = Math.max(0, Math.floor((Math.min(t1, t2) - l.a) / g))
    const i2 = Math.min(l.d.length - 1, Math.ceil((Math.max(t1, t2) - l.a) / g))
    for (let i = i1; i <= i2; i++) if (l.d[i]! < m) m = l.d[i]!
    return m
  }
  const ptOn = (l: StLine, t: number): CtPt => (l.axis === "h" ? { x: +t.toFixed(4), y: l.c } : { x: l.c, y: +t.toFixed(4) })

  // The trunk: the candidate through the row centre, square to the row; it starts at the row.
  const trunkAxis = rowH ? "v" : "h"
  const rowT = rowH ? c.y : c.x
  // The row's own pads are not in the room map, so the trunk's run is taken from just past the row.
  let trunk = -1
  {
    const cc = rowH ? c.x : c.y
    let bestLen = 0
    lines.forEach((l, i) => {
      if (l.axis !== trunkAxis || Math.abs(l.c - cc) > 1e-6) return
      const near = dirN > 0 ? l.a : l.b
      if (Math.abs(near - rowT) > 4 && !(l.a <= rowT && l.b >= rowT)) return
      if (l.b - l.a > bestLen) (bestLen = l.b - l.a), (trunk = i)
    })
  }
  if (trunk < 0) return { ladder: [], candidates: lines, ms: Math.round(performance.now() - t0) }
  const rowSkip = Math.max(...inp.row.map((q) => Math.max(q.width ?? 0.6, q.height ?? 0.6))) / 2 + cl + w + 2 * g
  const trunkAt = Math.max(lines[trunk]!.a, Math.min(lines[trunk]!.b, rowT))
  const fan = Math.abs((rowH ? spanX : spanY) - (N - 1) * p) / 2 + lmin + jog

  // 3. Where each pad could tap each candidate, square-on.
  const shapes = [...inp.obstacles, ...tapShapes]
  const own = (pi: number) => inp.obstacles.length + pi
  // A tap's uncoupled run is measured to its own lane, not the centre line, so a little past maxUncoupled is tried.
  const slack = 2
  // Pads the router refused on an earlier guess: their taps get a stricter limit.
  const strict = new Set(inp.strict ?? [])
  const opts: Opt[][] = inp.taps.map(() => [])
  const optAt = new Map<number, Opt>() // pad * L + line
  const L = lines.length
  inp.taps.forEach((q, pi) => {
    const padHalf = Math.max(q.width ?? 0.6, q.height ?? 0.6) / 2
    lines.forEach((l, li) => {
      const t = l.axis === "h" ? q.x : q.y
      const lat = l.axis === "h" ? q.y - l.c : q.x - l.c
      if (t < l.a - inp.maxUncoupled || t > l.b + inp.maxUncoupled) return
      if (Math.abs(lat) > inp.maxUncoupled || Math.abs(lat) < padHalf + lmin + jog) return
      const clear = (u: CtPt, v: CtPt) => {
        for (let s = 0; s < shapes.length; s++) {
          if (s === own(pi)) continue
          if (segShapeDist(u, v, shapes[s]!) < w / 2 + cl) return false
        }
        return true
      }
      // Square-on, or after a leg along the line first (the planner's two tap shapes); the shortest clear one.
      let best: Opt | undefined
      for (let a = 0; a <= inp.maxUncoupled + slack - Math.abs(lat); a += 0.5) {
        if (a > 0 && a < padHalf + lmin) continue
        for (const sg of a ? [-1, 1] : [1]) {
          const tt = t + sg * a
          if (tt < l.a + lmin || tt > l.b - lmin) continue
          const knee = l.axis === "h" ? { x: tt, y: q.y } : { x: q.x, y: tt }
          if (a && !clear(q, knee)) continue
          if (!clear(knee, ptOn(l, tt))) continue
          best = { line: li, t: tt, lat, cost: Math.abs(lat) + a }
          break
        }
        if (best) break
      }
      if (!best) return
      opts[pi]!.push(best)
      optAt.set(pi * L + li, best)
    })
    opts[pi]!.sort((u, v) => u.cost - v.cost)
  })
  log(`tap options ${opts.reduce((s, o) => s + o.length, 0)}`)

  // Crossings between candidates.
  const cross: number[][] = lines.map(() => [])
  for (let i = 0; i < L; i++)
    for (let j = i + 1; j < L; j++) {
      const A = lines[i]!
      const B = lines[j]!
      if (A.axis === B.axis) continue
      if (B.c >= A.a && B.c <= A.b && A.c >= B.a && A.c <= B.b) {
        cross[i]!.push(j)
        cross[j]!.push(i)
      }
    }

  // 4. Evaluate a tree.
  interface Eval {
    nodes: Node[]
    assign: Int32Array // pad → node index, -1
    uncovered: number
    taps: number
    key: string
  }
  const junctionGap = 1.5
  const cheap = (nodes: Node[]): Eval => {
    const assign = new Int32Array(inp.taps.length).fill(-1)
    let uncovered = 0
    let taps = 0
    const bits: number[] = []
    for (let pi = 0; pi < inp.taps.length; pi++) {
      let best = -1
      let bl = Infinity
      for (let ni = 0; ni < nodes.length; ni++) {
        const nd = nodes[ni]!
        const o = optAt.get(pi * L + nd.line)
        if (!o) continue
        if (ni === 0) {
          if ((o.t - rowT) * dirN < fan) continue
        } else if (Math.abs(o.t - nd.at) < junctionGap) continue
        if (o.cost < bl) (bl = o.cost), (best = ni)
      }
      assign[pi] = best
      if (best < 0) uncovered++
      else (taps += bl), bits.push(pi)
    }
    return { nodes, assign, uncovered, taps, key: bits.join(",") }
  }

  /** The full check: lanes carried, room along every arm, tap rules. Returns the built tree, pads that fail dropped. */
  const build = (nodes: Node[]): StTree => {
    const banned = new Set<number>() // pad * nodes.length + node
    let out: StTree | undefined
    for (let it = 0; it < 12; it++) {
      const assign = new Int32Array(inp.taps.length).fill(-1)
      for (let pi = 0; pi < inp.taps.length; pi++) {
        let bl = Infinity
        for (let ni = 0; ni < nodes.length; ni++) {
          if (banned.has(pi * nodes.length + ni)) continue
          const nd = nodes[ni]!
          const o = optAt.get(pi * L + nd.line)
          if (!o) continue
          if (ni === 0 && (o.t - rowT) * dirN < fan) continue
          if (ni > 0 && Math.abs(o.t - nd.at) < junctionGap) continue
          if (o.cost < bl) (bl = o.cost), (assign[pi] = ni)
        }
      }
      // Lanes per arm (each node has up to two arms, either side of its junction), bottom-up.
      const kids: number[][] = nodes.map(() => [])
      nodes.forEach((nd, i) => nd.parent >= 0 && kids[nd.parent]!.push(i))
      const order: number[] = []
      const walk = (i: number) => {
        order.push(i)
        for (const k of kids[i]!) walk(k)
      }
      walk(0)
      const armCarry: [number, number][] = nodes.map(() => [0, 0])
      const carry = nodes.map(() => 0)
      type Ev = { t: number; n: number; pad: number; sg: number }
      const events: Ev[][] = nodes.map(() => [])
      for (let q = order.length - 1; q >= 0; q--) {
        const ni = order[q]!
        const nd = nodes[ni]!
        const ev = events[ni]!
        assign.forEach((a, pi) => {
          if (a !== ni) return
          const o = optAt.get(pi * L + nd.line)!
          ev.push({ t: o.t, n: 1, pad: pi, sg: Math.sign(o.lat) || 1 })
        })
        for (const k of kids[ni]!) {
          if (armCarry[k]![0]) ev.push({ t: nodes[k]!.pat, n: armCarry[k]![0], pad: -1, sg: -1 })
          if (armCarry[k]![1]) ev.push({ t: nodes[k]!.pat, n: armCarry[k]![1], pad: -1, sg: 1 })
        }
        for (const e of ev) armCarry[ni]![(e.t - nd.at) * (ni === 0 ? dirN : 1) > 0 ? 1 : 0] += e.n
        carry[ni] = armCarry[ni]![0] + armCarry[ni]![1]
      }
      // Room along every arm. Lanes keep one slot the whole way: those joining from one side take that side's
      // slots, the deepest innermost, so the band at any depth is the present lanes at their final offsets.
      const fails: [number, number][] = []
      let slack2 = Infinity
      let tapRoom = Infinity
      const ext: [number, number][] = nodes.map((nd) => [nd.at, nd.at])
      // A straight that joins the trunk needs room between its band and the row for the lanes to turn in.
      nodes.forEach((nd, ni) => {
        if (nd.parent !== 0) return
        const need = ((Math.max(...armCarry[ni]!, 1) - 1) * p) / 2 + 2 * (Math.SQRT1_2 * lmin + lmin)
        if (Math.abs(nd.pat - rowT) < need) {
          if (inp.debugTree) log(`row: node ${ni} joins ${Math.abs(nd.pat - rowT).toFixed(2)} mm from the row, needs ${need.toFixed(2)}`)
          fails.push([-1, ni])
        }
      })
      const roomAt = (l: StLine, t: number, off: number) => {
        const x = l.axis === "h" ? t : l.c + off
        const y = l.axis === "h" ? l.c + off : t
        const i = Math.round((x - x0) / g)
        const j = Math.round((y - y0) / g)
        return i < 0 || j < 0 || i >= nx || j >= ny ? 0 : dist[j * nx + i]!
      }
      nodes.forEach((nd, ni) => {
        const l = lines[nd.line]!
        // The router may slide a band a little off its line to clear a pad beside it; try the same shifts.
        let kept: [number, number][] | undefined
        for (const slideOf of [0, 0.5, -0.5, 1, -1]) {
        const before = fails.length
        let slackNow = Infinity
        for (const side of [-1, 1]) {
          const arm = events[ni]!.filter((e) => (e.t - nd.at) * side > 1e-9).sort((u, v) => (v.t - u.t) * side)
          if (!arm.length) continue
          // Past its last foot a straight needs room for the tap's corner cuts.
          const tipMargin = arm[0]!.pad >= 0 ? 2 * (Math.SQRT1_2 * lmin + lmin) + lmin + jog : 0
          const tip = Math.max(l.a, Math.min(l.b, arm[0]!.t + side * tipMargin))
          if (Math.abs(tip - arm[0]!.t) < tipMargin - 1e-6) fails.push([arm[0]!.pad, ni])
          if (side < 0) ext[ni]![0] = tip
          else ext[ni]![1] = tip
          const n = arm.reduce((s2, e) => s2 + e.n, 0)
          const minus = arm.reduce((s2, e) => s2 + (e.sg < 0 ? e.n : 0), 0)
          let lm = 0
          let rp = 0
          for (let q = 0; q < arm.length; q++) {
            if (arm[q]!.sg < 0) lm += arm[q]!.n
            else rp += arm[q]!.n
            const lo = (minus - lm - (n - 1) / 2) * p
            const hi = (minus + rp - 1 - (n - 1) / 2) * p
            // The pad sits outside the band it taps.
            if (arm[q]!.pad >= 0) {
              const pq = inp.taps[arm[q]!.pad]!
              const padHalf = Math.max(pq.width ?? 0.6, pq.height ?? 0.6) / 2
              const o = optAt.get(arm[q]!.pad * L + nd.line)!
              const edge = o.lat < 0 ? -lo : hi
              // maxUncoupled is measured to the pad's own lane, the outermost on its side where it joins.
              if (o.cost - edge > inp.maxUncoupled + (strict.has(arm[q]!.pad) ? -1.5 : 0.75)) {
                if (inp.debugTree) log(`far: pad ${arm[q]!.pad} node ${ni} stub ${(o.cost - edge).toFixed(2)}`)
                fails.push([arm[q]!.pad, ni])
              }
              if (Math.abs(o.lat) - (edge + w / 2 + padHalf + cl + lmin) < tapRoom) tapRoom = Math.abs(o.lat) - (edge + w / 2 + padHalf + cl + lmin)
              if (Math.abs(o.lat) < edge + w / 2 + padHalf + cl + lmin) {
                if (inp.debugTree) log(`band: pad ${arm[q]!.pad} node ${ni} lat ${o.lat.toFixed(2)} edge ${edge.toFixed(2)}`)
                fails.push([arm[q]!.pad, ni])
              }
            }
            const to = q + 1 < arm.length ? arm[q + 1]!.t : nd.at
            if (Math.abs(to - arm[q]!.t) < 1e-9) continue
            const oc = (lo + hi) / 2
            const need = (hi - lo) / 2 + w / 2 + cl
            let ok = true
            for (let t = Math.min(to, arm[q]!.t); t <= Math.max(to, arm[q]!.t) + 1e-9; t += g) {
              if (ni === 0 && Math.abs(t - rowT) < rowSkip + need) continue // the lanes land on the row's own pads here
              const r = roomAt(l, t, oc + slideOf)
              if (r < need) ok = false
              else if (r - need < slackNow) slackNow = r - need
            }
            if (!ok) {
              if (inp.debugTree) log(`room: node ${ni} side ${side} stretch ${arm[q]!.t.toFixed(1)}..${to.toFixed(1)} band ${lo.toFixed(1)}..${hi.toFixed(1)}`)
              for (let z = 0; z <= q; z++) if (arm[z]!.pad >= 0) fails.push([arm[z]!.pad, ni])
              if (!arm.slice(0, q + 1).some((e) => e.pad >= 0)) fails.push([-1, ni])
              break
            }
          }
        }
        const mine = fails.splice(before)
        if (!kept || mine.length < kept.length) kept = mine
        if (!mine.length) {
          if (slackNow < slack2) slack2 = slackNow
          break
        }
        }
        fails.push(...kept!)
      })
      // A tap may not cross another straight of the tree.
      assign.forEach((ni, pi) => {
        if (ni < 0) return
        const nd = nodes[ni]!
        const o = optAt.get(pi * L + nd.line)!
        const q = inp.taps[pi]!
        const foot = ptOn(lines[nd.line]!, o.t)
        nodes.forEach((md, mi) => {
          if (mi === ni) return
          const l = lines[md.line]!
          const [e0, e1] = ext[mi]!
          const ln = lines[nd.line]!
          const knee = ln.axis === "h" ? { x: o.t, y: q.y } : { x: q.x, y: o.t }
          if (Math.min(segSegDist(q, knee, ptOn(l, e0), ptOn(l, e1)), segSegDist(knee, foot, ptOn(l, e0), ptOn(l, e1))) < half(carry[mi]!) + w / 2) {
            if (inp.debugTree) log(`cross: pad ${pi} on node ${ni} meets node ${mi}`)
            fails.push([pi, ni])
          }
        })
      })
      const uncovered: number[] = []
      assign.forEach((ni, pi) => ni < 0 && uncovered.push(pi))
      // Geometry out: the trunk from its tip to the row; every other node as one or two branches ending on its parent.
      const seg = (ni: number, from: number, to: number) => [ptOn(lines[nodes[ni]!.line]!, from), ptOn(lines[nodes[ni]!.line]!, to)]
      const path = [ptOn(lines[nodes[0]!.line]!, dirN > 0 ? ext[0]![1] : ext[0]![0]), ptOn({ ...lines[nodes[0]!.line]!, a: -1e9, b: 1e9 } as StLine, rowT)]
      const branches: CtPt[][] = []
      let length = Math.abs(ext[0]![1] - ext[0]![0])
      for (let ni = 1; ni < nodes.length; ni++) {
        const nd = nodes[ni]!
        for (const tip of ext[ni]!) {
          if (Math.abs(tip - nd.at) < 1e-6) continue
          branches.push(seg(ni, tip, nd.at))
          length += Math.abs(tip - nd.at)
        }
      }
      const feet = Array.from(assign, (ni, pi) => (ni < 0 ? undefined : ptOn(lines[nodes[ni]!.line]!, optAt.get(pi * L + nodes[ni]!.line)!.t)))
      const taps = Array.from(assign).reduce((s, ni, pi) => s + (ni < 0 ? 0 : optAt.get(pi * L + nodes[ni]!.line)!.cost), 0)
      const cost = Array.from(assign, (ni, pi) => (ni < 0 ? Infinity : optAt.get(pi * L + nodes[ni]!.line)!.cost))
      // How much of the guide runs where the channel is no wider than its band plus a tap's corner on each side.
      let narrow = 0
      nodes.forEach((nd, ni) => {
        const l = lines[nd.line]!
        const dbg: number[] = []
        for (let t = ext[ni]![0]; t <= ext[ni]![1] + 1e-9; t += g) {
          if (ni === 0 && Math.abs(t - rowT) < rowSkip + half(carry[ni]!)) continue
          const d = l.d[Math.max(0, Math.min(l.d.length - 1, Math.round((t - l.a) / g)))]!
          if (d < WIDE) narrow += g * (1 - d / WIDE)
          dbg.push(d)
        }
        if (inp.debugTree) { dbg.sort((a, b) => a - b); log(`debug line ${l.axis}@${l.c} carry ${carry[ni]} band ${half(carry[ni]!).toFixed(2)} len ${(ext[ni]![1] - ext[ni]![0]).toFixed(0)} clearance min ${dbg[0]?.toFixed(2)} q25 ${dbg[dbg.length >> 2]?.toFixed(2)} med ${dbg[dbg.length >> 1]?.toFixed(2)}`) }
      })
      out = { lines: nodes.length, uncovered, taps, length, path, branches, feet, cost, room: Math.max(0, Math.min(slack2, tapRoom)), narrow }
      if (!fails.length) break
      if (fails.some(([pi]) => pi < 0)) {
        out.uncovered = inp.taps.map((_, i) => i)
        break
      }
      for (const [pi, ni] of fails) banned.add(pi * nodes.length + ni)
    }
    return out!
  }

  if (inp.debugTree) {
    const nodes: Node[] = []
    for (const d of inp.debugTree) {
      let li = -1
      let bd = 0.6
      lines.forEach((l, i) => l.axis === d.axis && Math.abs(l.c - d.c) < bd && ((bd = Math.abs(l.c - d.c)), (li = i)))
      if (d.parent < 0) nodes.push({ line: trunk, parent: -1, at: trunkAt, pat: trunkAt })
      else nodes.push({ line: li, parent: d.parent, at: lines[nodes[d.parent]!.line]!.c, pat: lines[li]!.c })
    }
    log(`debug lines ${nodes.map((n) => `${lines[n.line]!.axis}@${lines[n.line]!.c}`).join(' ')}`)
    const tr = build(nodes)
    log(`debug tree narrow ${tr.narrow.toFixed(1)} room ${tr.room.toFixed(2)} uncovered ${tr.uncovered.join(",")} taps ${tr.taps.toFixed(0)} len ${tr.length.toFixed(0)}`)
    inp.taps.forEach((q, pi) => tr.uncovered.includes(pi) && log(`pad ${pi} (${q.x.toFixed(1)},${q.y.toFixed(1)}) options on: ${opts[pi]!.filter((o) => nodes.some((n) => n.line === o.line)).map((o) => `${lines[o.line]!.axis}@${lines[o.line]!.c} lat ${o.lat.toFixed(1)}`).join("; ")}`))
    return { ladder: [tr], best: tr, candidates: lines, ms: 0 }
  }
  // 5. Beam over whole trees, one more straight each level.
  interface State {
    nodes: Node[]
    tree: StTree
    cheapUncovered: number
  }
  // Every pad first; then the widest tree (up to 2 mm spare), then short taps, then a short guide.
  const NW = +(process.env.ST_NW ?? 20)
  const tight = (t: StTree) => t.room < minRoom
  const scoreOf = (t: StTree) => t.uncovered.length * 1e6 + (tight(t) ? 5e5 : 0) - 100 * Math.min(2, t.room) + NW * t.narrow + 0.2 * t.taps + 0.05 * t.length
  const first = [{ line: trunk, parent: -1, at: trunkAt, pat: trunkAt }]
  let level: State[] = [{ nodes: first, tree: build(first), cheapUncovered: cheap(first).uncovered }]
  const ladder: (StTree | undefined)[] = []
  const BUILD = W * 8
  // Slide each straight to a parallel neighbour while that serves more pads or shortens the taps.
  const byAxis = { h: [] as number[], v: [] as number[] }
  lines.forEach((l, i) => byAxis[l.axis].push(i))
  const refine = (st: State): State => {
    let cur = st
    for (let round = 0; round < 4; round++) {
      let improved = false
      for (let ni = 1; ni < cur.nodes.length; ni++) {
        const nd = cur.nodes[ni]!
        const l = lines[nd.line]!
        const par = lines[cur.nodes[nd.parent]!.line]!
        let bestS = cur
        for (const li of byAxis[l.axis]) {
          const m = lines[li]!
          if (li === nd.line || Math.abs(m.c - l.c) > 4) continue
          if (!(m.a <= par.c && m.b >= par.c && par.a <= m.c && par.b >= m.c)) continue
          if (cur.nodes.some((o, oi) => oi !== ni && (o.line === li || (o.parent === ni && !(lines[o.line]!.a <= m.c && lines[o.line]!.b >= m.c && m.a <= lines[o.line]!.c && m.b >= lines[o.line]!.c))))) continue
          const nodes = cur.nodes.map((o, oi) => (oi === ni ? { ...o, line: li, pat: m.c } : o.parent === ni ? { ...o, at: m.c } : o))
          const tree = build(nodes)
          if (scoreOf(tree) < scoreOf(bestS.tree) - 1e-6) bestS = { nodes, tree, cheapUncovered: 0 }
        }
        if (bestS !== cur) (cur = bestS), (improved = true)
      }
      if (!improved) break
    }
    return cur
  }
  const states = new Map<StTree, Node[]>()
  let stale = 0
  for (let k = 1; k <= maxLines; k++) {
    for (let q = 0; q < Math.min(4, level.length); q++) level[q] = refine(level[q]!)
    level.sort((u, v) => scoreOf(u.tree) - scoreOf(v.tree))
    const bestK = level[0]?.tree
    if (bestK && ladder.length && ladder[ladder.length - 1] && scoreOf(bestK) >= scoreOf(ladder[ladder.length - 1]!) - 1) stale++
    else stale = 0
    ladder.push(bestK)
    if (bestK) states.set(bestK, level[0]!.nodes)
    log(`k=${k} states ${level.length} best uncovered ${bestK?.uncovered.length} narrow ${bestK?.narrow.toFixed(1)} taps ${bestK?.taps.toFixed(0)} len ${bestK?.length.toFixed(0)}`)
    if (!bestK || (!bestK.uncovered.length && !tight(bestK)) || k === maxLines || stale >= 3) break
    const cand: Eval[] = []
    for (const e of level) {
      const used = new Set(e.nodes.map((n) => n.line))
      e.nodes.forEach((nd, ni) => {
        const pl = lines[nd.line]!
        for (const li of cross[nd.line]!) {
          if (used.has(li)) continue
          const cl2 = lines[li]!
          if (ni === 0 && (cl2.c - rowT) * dirN < fan) continue
          // Parallel straights of one tree keep apart, or their bands would overlap.
          let tooClose = false
          for (const od of e.nodes) {
            const ol = lines[od.line]!
            if (ol.axis === cl2.axis && Math.abs(ol.c - cl2.c) < 3 && ol.a < cl2.b && cl2.a < ol.b) tooClose = true
          }
          if (tooClose) continue
          // What the new straight would really add: the uncovered pads it reaches, less the lanes its arms can't hold.
          let newly = 0
          let over = 0
          let tapsNew = 0
          for (const side of [-1, 1]) {
            const arm: number[] = []
            let fresh = 0
            for (let pi = 0; pi < inp.taps.length; pi++) {
              const o = optAt.get(pi * L + li)
              if (!o || (o.t - pl.c) * side <= junctionGap || o.cost >= e.tree.cost[pi]!) continue
              arm.push(o.t)
              if (e.tree.cost[pi] === Infinity) fresh++, (tapsNew += o.cost)
            }
            if (!arm.length) continue
            arm.sort((u, v) => (v - u) * side)
            let worst = 0
            for (let q = 0; q < arm.length; q++) {
              const to = q + 1 < arm.length ? arm[q + 1]! : pl.c
              const capHere = Math.floor(((roomOn(cl2, arm[q]!, to) + 0.5 - w / 2 - cl) * 2) / p) + 1
              if (q + 1 - capHere > worst) worst = q + 1 - capHere
            }
            newly += fresh
            over += worst
          }
          const gain = newly - over
          if (gain <= 0) continue
          cand.push({ nodes: [...e.nodes, { line: li, parent: ni, at: pl.c, pat: cl2.c }], assign: new Int32Array(0), uncovered: e.tree.uncovered.length - gain, taps: e.tree.taps + tapsNew, key: "" })
        }
      })
    }
    cand.sort((u, v) => u.uncovered - v.uncovered || u.taps - v.taps)
    const seen = new Map<string, number>()
    const built: State[] = []
    for (const ev of cand) {
      if (built.length >= BUILD) break
      const tr = build(ev.nodes)
      const key = tr.feet.map((f) => (f ? 1 : 0)).join("")
      const n = seen.get(key) ?? 0
      if (n >= 3) continue
      seen.set(key, n + 1)
      built.push({ nodes: ev.nodes, tree: tr, cheapUncovered: ev.uncovered })
    }
    built.sort((u, v) => scoreOf(u.tree) - scoreOf(v.tree))
    level = built.slice(0, W)
    if (!level.length) break
  }
  let best: StTree | undefined
  for (const tr of ladder) if (tr && (!best || scoreOf(tr) < scoreOf(best) - 1e5)) best = tr
  // Budgets are one tree: the best tree with its least useful straights taken off one at a time (a straight
  // nothing else hangs from, the one whose pads are the fewest lost), so a smaller budget is the same tree, coarser.
  const bestNodes = best && states.get(best)
  if (best && bestNodes && !process.env.ST_FRESH) {
    const chain: StTree[] = [best]
    let cur = bestNodes
    while (cur.length > 1) {
      let pick: { nodes: Node[]; tree: StTree } | undefined
      for (let i = 1; i < cur.length; i++) {
        if (cur.some((n) => n.parent === i)) continue
        const nodes = cur.filter((_, j) => j !== i).map((n) => ({ ...n, parent: n.parent > i ? n.parent - 1 : n.parent }))
        const tree = build(nodes)
        if (!pick || scoreOf(tree) < scoreOf(pick.tree)) pick = { nodes, tree }
      }
      if (!pick) break
      chain.unshift(pick.tree)
      cur = pick.nodes
    }
    ladder.length = 0
    ladder.push(...chain)
  }
  return { ladder, best, candidates: lines, ms: Math.round(performance.now() - t0) }
}

/** Distance from a point to a shape's edge (0 inside). */
function shapeDist(q: CtPt, s: CtObstacle): number {
  if (s.circle) return Math.max(0, Math.hypot(q.x - s.center.x, q.y - s.center.y) - Math.min(s.width, s.height) / 2)
  const r = (-(s.rotation ?? 0) * Math.PI) / 180
  const dx = q.x - s.center.x
  const dy = q.y - s.center.y
  const lx = dx * Math.cos(r) - dy * Math.sin(r)
  const ly = dx * Math.sin(r) + dy * Math.cos(r)
  return Math.hypot(Math.max(0, Math.abs(lx) - s.width / 2), Math.max(0, Math.abs(ly) - s.height / 2))
}

/** Distance from a segment to a shape (sampled every 0.1 mm: shapes here are pads, far larger than that). */
function segShapeDist(a: CtPt, b2: CtPt, s: CtObstacle): number {
  const len = Math.hypot(b2.x - a.x, b2.y - a.y)
  const reach = Math.hypot(s.width, s.height) / 2
  // Quick reject by the segment's distance to the shape's centre.
  const dc = segPtDist(a, b2, s.center)
  if (dc > reach + 2) return dc - reach
  const n = Math.max(1, Math.ceil(len / 0.1))
  let m = Infinity
  for (let i = 0; i <= n; i++) {
    const t = i / n
    const d = shapeDist({ x: a.x + (b2.x - a.x) * t, y: a.y + (b2.y - a.y) * t }, s)
    if (d < m) m = d
  }
  return m
}
function segPtDist(a: CtPt, b2: CtPt, q: CtPt): number {
  const dx = b2.x - a.x
  const dy = b2.y - a.y
  const l2 = dx * dx + dy * dy
  const t = l2 ? Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / l2)) : 0
  return Math.hypot(q.x - a.x - dx * t, q.y - a.y - dy * t)
}
function segSegDist(a: CtPt, b2: CtPt, c2: CtPt, d: CtPt): number {
  const o = (p: CtPt, q: CtPt, r: CtPt) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x))
  if (o(a, b2, c2) !== o(a, b2, d) && o(c2, d, a) !== o(c2, d, b2)) return 0
  return Math.min(segPtDist(a, b2, c2), segPtDist(a, b2, d), segPtDist(c2, d, a), segPtDist(c2, d, b2))
}

/** Two-pass chamfer distance (in cells) from each cell to the nearest blocked one. */
function chamfer(blocked: Uint8Array, nx: number, ny: number): Float32Array {
  const d = new Float32Array(nx * ny)
  for (let k = 0; k < d.length; k++) d[k] = blocked[k] ? 0 : 1e9
  const D = Math.SQRT2
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i
      let v = d[k]!
      if (i > 0) v = Math.min(v, d[k - 1]! + 1)
      if (j > 0) v = Math.min(v, d[k - nx]! + 1)
      if (i > 0 && j > 0) v = Math.min(v, d[k - nx - 1]! + D)
      if (i < nx - 1 && j > 0) v = Math.min(v, d[k - nx + 1]! + D)
      d[k] = v
    }
  for (let j = ny - 1; j >= 0; j--)
    for (let i = nx - 1; i >= 0; i--) {
      const k = j * nx + i
      let v = d[k]!
      if (i < nx - 1) v = Math.min(v, d[k + 1]! + 1)
      if (j < ny - 1) v = Math.min(v, d[k + nx]! + 1)
      if (i < nx - 1 && j < ny - 1) v = Math.min(v, d[k + nx + 1]! + D)
      if (i > 0 && j < ny - 1) v = Math.min(v, d[k + nx - 1]! + D)
      d[k] = v
    }
  return d
}

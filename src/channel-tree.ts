/**
 * A tap tree inferred from the board (prototype for the plan "a tap-tree guess inferred from the board").
 *
 * 1. Free space: the board minus every obstacle grown by what one lane needs (clearance + half a width).
 * 2. Channels: the distance from each free cell to the nearest obstacle says how many lanes fit through it
 *    (its capacity, at the bus's pitch).
 * 3. Tree: the cheapest tree from the row to every pad over that grid (Takahashi-Matsuyama: pads join the tree
 *    grown so far, nearest first, each by a least-cost path). Cost is length + bends + lanes past capacity. Lanes
 *    add up toward the row, so cells that ended over capacity get dearer (history) and the tree is grown again.
 * 4. Trim: leaf cells go, tips inward, while every pad can still reach the tree within maxUncoupled.
 * 5. Guides: the heaviest way from the row out is the path; every other chain is a branch ending on the tree.
 *
 * No imports: the same file runs in the playground page.
 */

export type CtPt = { x: number; y: number }
export interface CtObstacle {
  center: CtPt
  width: number
  height: number
  /** degrees, counter-clockwise */
  rotation?: number
  circle?: boolean
}
export interface CtInput {
  bounds: { minX: number; maxX: number; minY: number; maxY: number }
  /** Obstacles on the bus's layer, the bus's own pads left out. */
  obstacles: CtObstacle[]
  /** The row end: one pad of every line, in a row. */
  row: (CtPt & { width?: number; height?: number })[]
  /** The other end of each line. */
  taps: (CtPt & { width?: number; height?: number })[]
  pitch: number
  width: number
  clearance: number
  edgeClearance: number
  maxUncoupled: number
  /** Cost of one 45° bend, mm of run. */
  bendCost?: number
  /** Grid step, mm. */
  step?: number
  /** Pads whose whole way to the tree is kept (the guides planner couldn't tap them on the trimmed tree). */
  keep?: number[]
  /** Growth rounds (each re-prices cells that ended over capacity). */
  rounds?: number
}
export interface CtResult {
  grid: { x0: number; y0: number; nx: number; ny: number; step: number }
  blocked: Uint8Array
  /** Distance to the nearest blocked cell, mm. */
  room: Float32Array
  /** Lanes that fit through each cell. */
  cap: Int32Array
  /** The grown tree (cell → parent cell, -1 at the root, -2 not in the tree) and lanes through each cell. */
  full: { parent: Int32Array; flow: Int32Array }
  trimmed: { parent: Int32Array; flow: Int32Array }
  /** The pad cells each pad's lane reaches the tree at, trimmed tree. */
  attach: number[]
  path: CtPt[]
  branches: CtPt[][]
  /** Cells over capacity in the kept tree (0 = every channel holds its lanes). */
  overflow: number
  /** Pads kept whole because the trimmed tree had no tap foot for them. */
  kept: number[]
  rounds: number
  ms: number
}

const DIRS: [number, number][] = [
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1],
  [0, -1],
  [1, -1],
]

export function channelTree(inp: CtInput): CtResult | undefined {
  const t0 = performance.now()
  const step = inp.step ?? 0.5
  const bend = inp.bendCost ?? 2
  const b = inp.bounds
  const avg = (xs: number[]) => xs.reduce((a, v) => a + v, 0) / xs.length
  const c = { x: avg(inp.row.map((p) => p.x)), y: avg(inp.row.map((p) => p.y)) }
  // The grid, aligned on the row centre.
  const x0 = c.x - Math.floor((c.x - b.minX) / step) * step
  const y0 = c.y - Math.floor((c.y - b.minY) / step) * step
  const nx = Math.floor((b.maxX - x0) / step) + 1
  const ny = Math.floor((b.maxY - y0) / step) + 1
  const N = nx * ny
  const log = (m: string) => (globalThis as any).CT_LOG?.(`${Math.round(performance.now() - t0)}ms ${m}`)
  log(`grid ${nx}x${ny}`)
  const idx = (i: number, j: number) => j * nx + i
  const cellOf = (p: CtPt) => ({ i: Math.round((p.x - x0) / step), j: Math.round((p.y - y0) / step) })
  const ptOf = (k: number): CtPt => ({ x: +(x0 + (k % nx) * step).toFixed(4), y: +(y0 + Math.floor(k / nx) * step).toFixed(4) })

  // 1. Free space.
  const margin = inp.clearance + inp.width / 2
  const blocked = new Uint8Array(N)
  const edge = inp.edgeClearance + inp.width / 2
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const x = x0 + i * step
      const y = y0 + j * step
      if (x < b.minX + edge || x > b.maxX - edge || y < b.minY + edge || y > b.maxY - edge) blocked[idx(i, j)] = 1
    }
  const stamp = (o: CtObstacle, m: number, into: Uint8Array) => {
    const r = Math.hypot(o.width, o.height) / 2 + m
    const a = cellOf({ x: o.center.x - r, y: o.center.y - r })
    const z = cellOf({ x: o.center.x + r, y: o.center.y + r })
    for (let j = Math.max(0, a.j); j <= Math.min(ny - 1, z.j); j++)
      for (let i = Math.max(0, a.i); i <= Math.min(nx - 1, z.i); i++) if (inShape({ x: x0 + i * step, y: y0 + j * step }, o, m)) into[idx(i, j)] = 1
  }
  for (const o of inp.obstacles) stamp(o, margin, blocked)
  // The bus's own pads block the guide too (a guide over a pad shorts it); the row stub is cut through below.
  const padObs = inp.taps.map((p) => ({ center: p, width: p.width ?? 0.6, height: p.height ?? 0.6 }))
  for (const o of padObs) stamp(o, margin, blocked)
  for (const p of inp.row) stamp({ center: p, width: (p as { width?: number }).width ?? 0.6, height: (p as { height?: number }).height ?? 0.6 }, margin, blocked)

  log('stamped')
  // 2. Room and capacity.
  const room = chamfer(blocked, nx, ny)
  for (let k = 0; k < N; k++) room[k] = room[k]! * step
  const cap = new Int32Array(N)
  for (let k = 0; k < N; k++) cap[k] = blocked[k] ? 0 : Math.floor((2 * (room[k]! - step / 2)) / inp.pitch) + 1

  // The row stub: square out of the row toward the pads, long enough for the lanes to fan in.
  const spanX = Math.max(...inp.row.map((p) => p.x)) - Math.min(...inp.row.map((p) => p.x))
  const spanY = Math.max(...inp.row.map((p) => p.y)) - Math.min(...inp.row.map((p) => p.y))
  const t = { x: avg(inp.taps.map((p) => p.x)), y: avg(inp.taps.map((p) => p.y)) }
  const n = spanX >= spanY ? { x: 0, y: Math.sign(t.y - c.y) || -1 } : { x: Math.sign(t.x - c.x) || 1, y: 0 }
  const lanes = inp.row.length
  // Fan: the lanes spread from the row's pitch to the bus's before anything joins. Past it the stub runs on, while
  // free, as far as a branch needs to merge all the lanes into it beside a corner (the guides planner's cut).
  const lmS = Math.max(1.5 * inp.width, 0.2)
  const fan = Math.ceil(((lanes - 1) * inp.pitch) / 2 / step + 1) * step + margin
  const reachS = fan + Math.SQRT1_2 * (2 * Math.tan(Math.PI / 8) * ((lanes - 1) * inp.pitch) / 2 + lmS) + lmS + ((lanes - 1) * inp.pitch) / 2 + Math.max(lmS, inp.pitch)
  const rowMask = new Uint8Array(N)
  for (const p of inp.row) stamp({ center: p, width: p.width ?? 0.6, height: p.height ?? 0.6 }, margin, rowMask)
  const stub: number[] = []
  let joinFrom = 0
  for (let s2 = 0; s2 <= reachS + 1e-9; s2 += step) {
    const q = cellOf({ x: c.x + n.x * s2, y: c.y + n.y * s2 })
    if (q.i < 0 || q.j < 0 || q.i >= nx || q.j >= ny) break
    const k = idx(q.i, q.j)
    if (blocked[k] && !rowMask[k]) break
    stub.push(k)
    if (s2 <= fan + 1e-9) joinFrom = stub.length - 1
  }
  if (stub.length <= joinFrom) return undefined
  for (const k of stub) blocked[k] = 0
  const joinable = new Uint8Array(N)
  for (let i = joinFrom; i < stub.length; i++) joinable[stub[i]!] = 1
  const stubSet = new Uint8Array(N)
  for (const k of stub) stubSet[k] = 1

  // Pads: the free cells just outside each pad's halo are where its lane can leave.
  const padCells: number[][] = inp.taps.map((p, pi) => {
    const o = padObs[pi]!
    const r = Math.hypot(o.width, o.height) / 2 + margin + step * 2
    const a = cellOf({ x: p.x - r, y: p.y - r })
    const z = cellOf({ x: p.x + r, y: p.y + r })
    const out: number[] = []
    for (let j = Math.max(0, a.j); j <= Math.min(ny - 1, z.j); j++)
      for (let i = Math.max(0, a.i); i <= Math.min(nx - 1, z.i); i++) {
        const k = idx(i, j)
        if (!blocked[k] && inShape(ptOf(k), o, margin + step * 1.5)) out.push(k)
      }
    return out
  })

  log('pad cells ' + padCells.map((c) => c.length).join(','))
  // Each pad's reach: geodesic distance over free space from the pad, for the trim.
  const reach = padCells.map((cells, pi) => geodesic(cells.map((k) => [k, Math.hypot(ptOf(k).x - inp.taps[pi]!.x, ptOf(k).y - inp.taps[pi]!.y)] as [number, number]), blocked, nx, ny, step, inp.maxUncoupled))

  log('reach')
  // Where a pad's lane can meet a guide: square off it, out past its exit and jog, within maxUncoupled, the way
  // there clear; the guide there runs across that way (either side). The way itself is the tap, not guide.
  const lmin0 = Math.max(1.5 * inp.width, 0.2)
  const jog0 = Math.max(lmin0, inp.pitch)
  const legFree = (A: CtPt, B: CtPt, o: CtObstacle) => {
    const L = Math.hypot(B.x - A.x, B.y - A.y)
    const n2 = Math.max(1, Math.ceil(L / (step / 2)))
    for (let s2 = 0; s2 <= n2; s2++) {
      const X = { x: A.x + ((B.x - A.x) * s2) / n2, y: A.y + ((B.y - A.y) * s2) / n2 }
      const c2 = cellOf(X)
      if (c2.i < 0 || c2.j < 0 || c2.i >= nx || c2.j >= ny) return false
      if (blocked[idx(c2.i, c2.j)] && !inShape(X, o, margin + step)) return false
    }
    return true
  }
  // A tap is a straight off the pad square onto the guide, or (as the guides planner also taps) a leg along the
  // guide's direction first and then the straight square onto it; together within maxUncoupled.
  const sideSources = (pi: number): [number, number][] => {
    const P = inp.taps[pi]!
    const o = padObs[pi]!
    const half = Math.max(o.width, o.height) / 2
    const need = half + lmin0 + jog0
    const out: [number, number][] = []
    for (let d1 = 0; d1 < 8; d1++) {
      const [ai, aj] = DIRS[d1]!
      const al = Math.hypot(ai, aj)
      // a = 0: the straight tap (d2 = d1); a > 0: first leg along d1, then square off it.
      for (let a = 0; a <= inp.maxUncoupled + 1e-9; a += step * al) {
        const B = { x: P.x + (ai / al) * a, y: P.y + (aj / al) * a }
        if (a > 0) {
          const qb = cellOf(B)
          if (qb.i < 0 || qb.j < 0 || qb.i >= nx || qb.j >= ny) break
          if (blocked[idx(qb.i, qb.j)] && !inShape(B, o, margin + step)) break
          if (a < half + lmin0) continue
        }
        const legs = a === 0 ? [d1] : [(d1 + 2) % 8, (d1 + 6) % 8]
        for (const d2 of legs) {
          const [bi, bj] = DIRS[d2]!
          const bl = Math.hypot(bi, bj)
          for (let r = step * bl; r <= inp.maxUncoupled - a + 1e-9; r += step * bl) {
            const X = { x: B.x + (bi / bl) * r, y: B.y + (bj / bl) * r }
            const q = cellOf(X)
            if (q.i < 0 || q.j < 0 || q.i >= nx || q.j >= ny) break
            const k = idx(q.i, q.j)
            if (blocked[k]) {
              if (inShape(X, o, margin + step)) continue
              break
            }
            if (a === 0 ? r < need : r < lmin0 + jog0) continue
            // The guide there runs square to the last leg.
            out.push([k * 9 + ((d2 + 2) % 8), a + r], [k * 9 + ((d2 + 6) % 8), a + r])
          }
        }
      }
    }
    return out
  }

  // 3. Grow the tree. A cell's price per mm is how short its room falls of what its lanes need (the bundle's half
  // width plus a tap's exit and jog either side): 1 where there is room, more where the lanes would be squeezed.
  // A cell's lanes are known only once the tree is grown, so each round prices cells by the lanes the last round
  // put through them, and the cheapest tree (priced by its own lanes) is kept.
  const tapRoom = lmin0 + jog0
  const corner0 = (f: number) => 2 * Math.tan(Math.PI / 8) * ((Math.max(1, f) - 1) * inp.pitch) / 2 + lmin0
  const minTap = Math.SQRT1_2 * corner0(1) + lmin0
  // A 45° bend loses the stretch its corner cut takes on both straights (no pad can tap there).
  const bendLoss = (f: number) => process.env.CT_BENDLOSS === '0' ? 0 : 2 * (Math.SQRT1_2 * corner0(f) + lmin0)
  const dirKeyOf = (a: number, z: number) => ((z % nx) - (a % nx)) * 3 + (Math.floor(z / nx) - Math.floor(a / nx))
  const dirTo = (a: number, z: number) => ({ x: (z % nx) - (a % nx), y: Math.floor(z / nx) - Math.floor(a / nx) })
  const mergeRun = (F: number) => Math.SQRT1_2 * corner0(1) + lmin0 + ((Math.max(1, F) - 1) * inp.pitch) / 2 + jog0
  const needRoom = (f: number) => ((Math.max(1, f) - 1) * inp.pitch) / 2 + tapRoom
  // Squeezed cells cost 1 + λ × how far short their room falls; λ doubles each round the tree still squeezes lanes,
  // so lanes go round to where they fit wherever a way round exists (a Lagrangian on the room constraint).
  let lambda = 1
  const short = (k: number, f: number) => Math.max(0, needRoom(f) / Math.max(room[k]!, step / 2) - 1)
  const price = (k: number, f: number) => 1 + lambda * short(k, f)
  const expect = new Float32Array(N).fill(1)
  const order = inp.taps.map((_, i) => i)
  // Nearest pads join first (by distance from the row over free space).
  const fromRow = geodesic(stub.map((k) => [k, 0] as [number, number]), blocked, nx, ny, step, Infinity)
  const padDist = padCells.map((cells) => Math.min(...cells.map((k) => fromRow[k]!)))
  order.sort((a, z) => padDist[a]! - padDist[z]!)
  const rounds = inp.rounds ?? +(process.env.CT_ROUNDS ?? 8)
  let best: { parent: Int32Array; flow: Int32Array; cost: number; squeezed: number; leafOf: Int32Array } | undefined
  let used = 0
  for (let r = 0; r < rounds; r++) {
    used = r + 1
    const grown = grow(order)
    if (!grown) return undefined
    let cost = 0
    let squeezed = 0
    for (let k = 0; k < N; k++)
      if (grown.parent[k]! >= 0 && !stubSet[k]) {
        cost += step
        if (short(k, grown.flow[k]!) > 0) squeezed += step * short(k, grown.flow[k]!)
      }
    log(`round ${r} λ ${lambda} length ${cost.toFixed(1)} squeezed ${squeezed.toFixed(1)}`)
    const same = best && grown.parent.every((v, k) => v === best!.parent[k])
    if (!best || squeezed < best.squeezed - 1e-9 || (Math.abs(squeezed - best.squeezed) < 1e-9 && cost < best.cost)) best = { ...grown, cost, squeezed }
    if (squeezed === 0) break
    if (process.env.CT_LAMBDA) lambda *= 2
    if (same) break
    for (let k = 0; k < N; k++) if (grown.parent[k]! >= 0) expect[k] = Math.max(1, grown.flow[k]!)
  }
  const full = { parent: best!.parent.slice(), flow: best!.flow.slice() }

  function grow(order: number[]) {
    const parent = new Int32Array(N).fill(-2)
    const flow = new Int32Array(N)
    const leafOf = new Int32Array(inp.taps.length).fill(-1)
    const dirOf = new Int8Array(N).fill(-1)
    for (let s = 0; s < stub.length; s++) {
      parent[stub[s]!] = s === 0 ? -1 : stub[s - 1]!
    }
    let total = 0
    for (const pi of order) {
      // What one more lane costs from each tree cell back to the row, priced at a join there.
      const overTo = new Float32Array(N)
      const done = new Uint8Array(N)
      const overAt = (k: number): number => {
        if (done[k]) return overTo[k]!
        const chain: number[] = []
        let q = k
        while (q >= 0 && !done[q]) {
          chain.push(q)
          q = parent[q]!
        }
        let acc = q >= 0 ? overTo[q]! : 0
        for (let i = chain.length - 1; i >= 0; i--) {
          const z = chain[i]!
          acc += stubSet[z] ? 0 : step * (price(z, Math.max(flow[z]! + 1, expect[z]!)) - price(z, Math.max(flow[z]!, expect[z]!)))
          overTo[z] = acc
          done[z] = 1
        }
        return acc
      }
      const p = leastPath(sideSources(pi), parent, overAt, flow)
      if (!p) return undefined
      total += p.cost
      // p.cells: pad side first, the tree cell last.
      const cells = p.cells
      const join = cells[cells.length - 1]!
      for (let i = cells.length - 2; i >= 0; i--) {
        parent[cells[i]!] = cells[i + 1]!
        dirOf[cells[i]!] = p.dirs[i]!
      }
      leafOf[pi] = cells[0]!
      for (let q = cells[0]!; q >= 0; q = parent[q]!) flow[q] = flow[q]! + 1
      void join
    }
    return { parent, flow, cost: total, leafOf }
  }

  // A least-cost path from a pad's cells to the tree: 8 directions, bends priced, no turns sharper than 90°.
  function leastPath(src: [number, number][], parent: Int32Array, overAt: (k: number) => number, flowNow: Int32Array) {
    const S = N * 9
    const g = new Float64Array(S).fill(Infinity)
    const from = new Int32Array(S).fill(-1)
    const heap = new Heap()
    // A pad's foot sits on a straight: from each source the path first runs on along its heading for the
    // shortest straight a lane can tap (then it may turn), unless it meets the tree on the way.
    const lead = Math.ceil(minTap / step)
    for (const [s0, c0] of src) {
      let s = s0
      let c = c0
      if (c >= g[s]!) continue
      g[s] = c
      const d = s0 % 9
      const [di, dj] = DIRS[d]!
      if (parent[Math.floor(s / 9)] !== -2) continue
      for (let m = 0; m < lead && parent[Math.floor(s / 9)] === -2; m++) {
        const k = Math.floor(s / 9)
        const ii = (k % nx) + di
        const jj = Math.floor(k / nx) + dj
        if (ii < 0 || jj < 0 || ii >= nx || jj >= ny) { c = Infinity; break }
        const z = idx(ii, jj)
        if (blocked[z] || (stubSet[z] && !joinable[z])) { c = Infinity; break }
        const zs = z * 9 + d
        c += Math.hypot(di, dj) * step * price(z, expect[z]!)
        if (c >= g[zs]!) { c = Infinity; break }
        g[zs] = c
        from[zs] = s
        s = zs
      }
      if (c < Infinity) heap.push(s, c)
    }
    while (heap.size) {
      const [s, cost] = heap.pop()
      if (cost > g[s]!) continue
      const k = Math.floor(s / 9)
      const d = s % 9
      if (parent[k] !== -2) {
        // A pad tapping the tree where it is: square onto one of its straights.
        // (Every pad grows a branch of its own; the trim then takes the ones its neighbours' branches make needless.)
        if (from[s]! < 0) continue
        // The new branch's last straight must hold the lane past the corner and the merge into the lanes already
        // here (the guides planner's usable stretch), unless the pad taps the tree where it is.
        if (from[s]! >= 0 && !stubSet[k]) {
          let run = 0
          let z2 = s
          while (from[z2]! >= 0 && z2 % 9 === d) {
            const a2 = Math.floor(z2 / 9)
            const b2 = Math.floor(from[z2]! / 9)
            run += Math.hypot((a2 % nx) - (b2 % nx), Math.floor(a2 / nx) - Math.floor(b2 / nx)) * step
            z2 = from[z2]!
          }
          if (run < mergeRun(flowNow[k]!)) continue
        }
        const cells: number[] = []
        const dirs: number[] = []
        let z = s
        while (z >= 0) {
          cells.push(Math.floor(z / 9))
          dirs.push(z % 9)
          z = from[z]!
        }
        cells.reverse()
        dirs.reverse()
        return { cells, dirs, cost }
      }
      const i = k % nx
      const j = Math.floor(k / nx)
      for (let e = 0; e < 8; e++) {
        let turn = 0
        if (d !== 8) {
          const a = Math.abs(e - d) % 8
          turn = Math.min(a, 8 - a)
          if (turn > 2) continue
        }
        const [di, dj] = DIRS[e]!
        const ii = i + di
        const jj = j + dj
        if (ii < 0 || jj < 0 || ii >= nx || jj >= ny) continue
        const z = idx(ii, jj)
        if (blocked[z]) continue
        // The stub is joined at its tip only: the lanes fan into the row along it.
        if (stubSet[z] && !joinable[z]) continue
        // No slipping diagonally between two cells of the tree: guides would cross.
        if (di && dj && parent[idx(ii, j)] !== -2 && parent[idx(i, jj)] !== -2) continue
        const L = (di && dj ? Math.SQRT2 : 1) * step
        let nc = cost + L * price(z, expect[z]!) + turn * Math.max(bend, bendLoss(expect[z]!))
        if (parent[z] !== -2) nc += overAt(z)
        const zs = z * 9 + e
        if (nc < g[zs]!) {
          g[zs] = nc
          from[zs] = s
          heap.push(zs, nc)
        }
      }
    }
    return undefined
  }

  const build = (keep: number[]) => {
  // 4. Trim: a leaf cell goes while every pad still reaches some tree cell within maxUncoupled.
  const parent = full.parent.slice()
  const kids = new Int32Array(N)
  for (let k = 0; k < N; k++) if (parent[k]! >= 0) kids[parent[k]!] = kids[parent[k]!]! + 1
  const inStub = new Uint8Array(N)
  for (const k of stub) inStub[k] = 1
  for (const pi of process.env.CT_KEEPALL ? inp.taps.map((_, i) => i) : keep) for (let q = best!.leafOf[pi]!; q >= 0; q = parent[q]!) inStub[q] = 1
  // Where each pad can tap the tree as the guides planner does: square off a straight, its foot clear of the
  // straight's corners (their cut), far enough out for its exit and jog, within maxUncoupled, the way in clear.
  const lmin = Math.max(1.5 * inp.width, 0.2)
  const jog = Math.max(lmin, inp.pitch)
  const cornerFor = (f: number) => 2 * Math.tan(Math.PI / 8) * ((Math.max(1, f) - 1) * inp.pitch) / 2 + lmin
  const cutFor = (f: number) => Math.SQRT1_2 * cornerFor(f) + lmin
  const fp = full.parent
  const fkids: number[][] = Array.from({ length: N }, () => [])
  for (let k = 0; k < N; k++) if (fp[k]! >= 0) fkids[fp[k]!]!.push(k)
  const dirKey = (a: number, z: number) => ((z % nx) - (a % nx)) * 3 + (Math.floor(z / nx) - Math.floor(a / nx))
  // The guides planner cuts a guide's corners for all the lanes the whole guide carries (the trunk: every lane).
  // The full tree is cut into guides the way the guides are made below (straightest way on), for each cell's carry.
  const carryAt = new Int32Array(N)
  {
    const turnAt = (pr: number, q: number, z: number) => {
      const u = dirTo(pr, q), v = dirTo(q, z)
      return Math.acos(Math.max(-1, Math.min(1, (u.x * v.x + u.y * v.y) / Math.hypot(u.x, u.y) / Math.hypot(v.x, v.y))))
    }
    const r0 = stub[0]!
    const stack: [number, number, number][] = [[r0, idx(cellOf(c).i - n.x, cellOf(c).j - n.y), lanes]]
    while (stack.length) {
      let [q, pr, carry] = stack.pop()!
      for (;;) {
        carryAt[q] = carry
        const ks = fkids[q]!
        if (!ks.length) break
        const next = ks.reduce((x, z) => (turnAt(pr, q, z) < turnAt(pr, q, x) - 1e-6 || (Math.abs(turnAt(pr, q, z) - turnAt(pr, q, x)) < 1e-6 && full.flow[z]! > full.flow[x]!) ? z : x))
        const go = turnAt(pr, q, next) <= Math.PI / 2 + 1e-6 ? next : -1
        for (const z of ks) if (z !== go) stack.push([z, q, full.flow[z]!])
        if (go < 0) break
        pr = q
        q = go
      }
    }
  }
  const feet: number[][] = inp.taps.map(() => [])
  for (let q = 0; q < N; q++) {
    const up = fp[q]!
    if (up < 0) continue
    const dk = dirKey(q, up)
    // Run length to the corner toward the row, and toward the tips (Infinity when the run ends at a tip).
    let toRoot = 0
    let a = q
    while (fp[a]! >= 0 && dirKey(a, fp[a]!) === dk) {
      toRoot += Math.hypot((fp[a]! % nx) - (a % nx), Math.floor(fp[a]! / nx) - Math.floor(a / nx)) * step
      a = fp[a]!
    }
    const rootCorner = !inStub[a]
    let toTip = 0
    let z = q
    for (;;) {
      const same = fkids[z]!.find((c) => dirKey(c, z) === dk)
      if (same === undefined) break
      toTip += Math.hypot((z % nx) - (same % nx), Math.floor(z / nx) - Math.floor(same / nx)) * step
      z = same
    }
    const tipCorner = fkids[z]!.length > 0
    // The guides planner cuts each corner for the lanes the branch carries (taken here where the run ends toward
    // the row), and where a branch merges into a parent, the parent's lanes beside it too.
    const cut = cutFor(carryAt[q]!)
    const merge = fkids[a]!.length > 1 || (fp[a]! >= 0 && fkids[fp[a]!]!.length > 1) ? ((carryAt[fp[a]! >= 0 ? fp[a]! : a]! - 1) * inp.pitch) / 2 + jog : 0
    if ((rootCorner && toRoot < cut + merge) || (tipCorner && toTip < cut)) continue
    // A straight shorter than its corner leaves usable is dropped when the guides are tidied: no foot on it.
    if (toRoot + toTip < cut + step) continue
    const ux = (up % nx) - (q % nx)
    const uy = Math.floor(up / nx) - Math.floor(q / nx)
    const ul = Math.hypot(ux, uy)
    const Q = ptOf(q)
    for (let pi = 0; pi < inp.taps.length; pi++) {
      const P = inp.taps[pi]!
      const dx = P.x - Q.x
      const dy = P.y - Q.y
      const along = (dx * ux + dy * uy) / ul
      const lat = Math.abs(dx * uy - dy * ux) / ul
      const o = padObs[pi]!
      const half = Math.max(o.width, o.height) / 2
      const ab = Math.abs(along)
      const straight = ab <= (step * ul) / 2 + 1e-9
      if (!straight && ab < half + lmin) continue
      if (lat < (straight ? half + lmin + jog : lmin + jog) || lat + (straight ? 0 : ab) > inp.maxUncoupled) continue
      // The way in: straight from the pad to the foot, or along the guide first then square onto it; clear.
      const B = straight ? P : { x: P.x - (along * ux) / ul, y: P.y - (along * uy) / ul }
      const clear = (straight || legFree(P, B, o)) && legFree(B, Q, o)
      if (clear) feet[pi]!.push(q)
      if (clear && process.env.CT_PAD === String(pi)) log(`foot ${JSON.stringify(Q)} lat ${lat.toFixed(2)} toRoot ${toRoot} toTip ${toTip} cut ${cut.toFixed(2)} merge ${merge.toFixed(2)} rc ${rootCorner} tc ${tipCorner} f ${full.flow[a]}`)
    }
  }
  const footOf = new Map<number, number[]>()
  feet.forEach((fs, pi) => fs.forEach((q) => footOf.set(q, [...(footOf.get(q) ?? []), pi])))
  const near = new Int32Array(inp.taps.length)
  feet.forEach((fs, pi) => (near[pi] = fs.length))
  log('feet ' + feet.map((f) => f.length).join(','))
  // Thinnest leaves first: a branch serving few pads is detail before one serving many.
  let changed = true
  while (changed) {
    changed = false
    const leaves: number[] = []
    for (let k = 0; k < N; k++) if (parent[k]! >= 0 && !inStub[k] && kids[k] === 0) leaves.push(k)
    leaves.sort((a, z) => full.flow[a]! - full.flow[z]!)
    for (const k of leaves) {
      let q = k
      while (q >= 0 && !inStub[q] && kids[q] === 0) {
        let ok = true
        for (const pi of footOf.get(q) ?? []) if (near[pi] === 1) ok = false
        if (!ok) break
        for (const pi of footOf.get(q) ?? []) near[pi] = near[pi]! - 1
        const up = parent[q]!
        parent[q] = -2
        kids[up] = kids[up]! - 1
        changed = true
        q = up
      }
    }
  }
  // Each pad's lane joins the kept tree at its nearest cell; lanes add up toward the row.
  const flow = new Int32Array(N)
  const attach = inp.taps.map((_, pi) => {
    let bestK = -1
    for (let k = 0; k < N; k++) if (parent[k] !== -2 && (bestK < 0 || reach[pi]![k]! < reach[pi]![bestK]!)) bestK = k
    return bestK
  })
  for (const a of attach) for (let q = a; q >= 0; q = parent[q]!) flow[q] = flow[q]! + 1
  let overflow = 0
  for (let k = 0; k < N; k++) if (parent[k] !== -2 && flow[k]! > cap[k]!) overflow++

  // 5. Guides: the path runs from the far end of the heaviest chain into the row; every other chain is a branch.
  const children: number[][] = Array.from({ length: N }, () => [])
  for (let k = 0; k < N; k++) if (parent[k]! >= 0) children[parent[k]!]!.push(k)
  const turnOf = (u: { x: number; y: number }, v: { x: number; y: number }) => Math.acos(Math.max(-1, Math.min(1, (u.x * v.x + u.y * v.y) / Math.hypot(u.x, u.y) / Math.hypot(v.x, v.y))))
  const chainFrom = (k: number, from: number) => {
    // Down from k, always the straightest way on (heavier first when two are as straight), to a leaf; cells k..leaf.
    const out = [k]
    let prev = from
    let q = k
    while (children[q]!.length) {
      const u = dirTo(prev, q)
      const next = children[q]!.reduce((a, z) => {
        const ta = turnOf(u, dirTo(q, a))
        const tz = turnOf(u, dirTo(q, z))
        return tz < ta - 1e-6 || (Math.abs(tz - ta) < 1e-6 && flow[z]! > flow[a]!) ? z : a
      })
      // A sharper turn than 90° is no way on: the chain ends here, the rest are branches.
      if (turnOf(u, dirTo(q, next)) > Math.PI / 2 + 1e-6) break
      out.push(next)
      prev = q
      q = next
    }
    return out
  }
  const root = stub[0]!
  // The trunk is the stub: every chain the row's lanes come in by is a branch ending on its tip, square into it or at 45°.
  // The trunk is straight: the guides planner cuts every trunk corner for all the bus's lanes, so it runs out of
  // the row only as far as the tree does in that direction, and every turn off it is a branch.
  let trunk = chainFrom(root, idx(cellOf(c).i - n.x, cellOf(c).j - n.y))
  if (process.env.CT_TRUNK !== "chain") {
    let m = 1
    while (m < trunk.length && dirKeyOf(trunk[m - 1]!, trunk[m]!) === dirKeyOf(trunk[0]!, trunk[1]!)) m++
    trunk = trunk.slice(0, m)
  }
  const branches: CtPt[][] = []
  const joinFlow: number[] = []
  const carryOf: number[] = []
  const queue: number[][] = [trunk]
  const onChain = new Uint8Array(N)
  while (queue.length) {
    const ch = queue.shift()!
    for (const k of ch) onChain[k] = 1
    for (const k of ch)
      for (const z of children[k]!)
        if (!onChain[z]) {
          const sub = chainFrom(z, k)
          // The branch runs from its leaf to the junction on its parent chain.
          branches.push(simplify([...sub].reverse().concat([k]).map(ptOf)))
          joinFlow.push(flow[ch[0]!]!)
          carryOf.push(flow[sub[0]!]!)
          queue.push(sub)
        }
  }
  // A straight shorter than the corners at its ends take can't hold a lane: a branch's first short straights go
  // (its tip moves back to the first long one), and short jogs between two parallel straights are straightened.
  const minRun = (f: number) => 2 * Math.SQRT1_2 * cornerFor(f) + lmin
  const tidy = (pl: CtPt[], f: number) => {
    let q = pl
    // The first straight holds its pads' feet: it grows out past its tip to the length the corner after it
    // leaves usable, where that is free; else it goes.
    for (;;) {
      if (q.length <= 2) return q
      const a = q[0]!, b = q[1]!
      const L = Math.hypot(a.x - b.x, a.y - b.y)
      const want = cutFor(f) + step
      if (L >= want) return q
      const e = { x: b.x + ((a.x - b.x) / L) * want, y: b.y + ((a.y - b.y) / L) * want }
      let free = true
      for (let t = L; t <= want + 1e-9 && free; t += step / 2) {
        const c2 = cellOf({ x: b.x + ((a.x - b.x) / L) * t, y: b.y + ((a.y - b.y) / L) * t })
        if (c2.i < 0 || c2.j < 0 || c2.i >= nx || c2.j >= ny || blocked[idx(c2.i, c2.j)]) free = false
      }
      if (free) {
        q = [{ x: +e.x.toFixed(4), y: +e.y.toFixed(4) }, ...q.slice(1)]
        return q
      }
      q = q.slice(1)
    }
  }
  for (let i = 0; i < branches.length; i++) branches[i] = tidy(branches[i]!, carryOf[i]!)
  const plen = (pl: CtPt[]) => pl.slice(1).reduce((a, p2, i) => a + Math.hypot(p2.x - pl[i]!.x, p2.y - pl[i]!.y), 0)
  // A branch too short to merge its lanes into the lanes at its junction holds none: it goes.
  const mergeLen = (F: number) => Math.SQRT1_2 * cornerFor(1) + lmin + ((Math.max(1, F) - 1) * inp.pitch) / 2 + jog
  for (let i = branches.length - 1; i >= 0; i--) if (plen(branches[i]!) < mergeLen(joinFlow[i]!)) { branches.splice(i, 1); joinFlow.splice(i, 1); carryOf.splice(i, 1) }
  // A jog shorter than a run between two parallel straights: the shorter straight moves onto the longer's line.
  const unjog = (pl: CtPt[]) => {
    for (let i = 1; i + 2 < pl.length; i++) {
      const a = pl[i - 1]!, b = pl[i]!, c = pl[i + 1]!, d = pl[i + 2]!
      const jl = Math.hypot(c.x - b.x, c.y - b.y)
      if (jl >= minRun(1)) continue
      const u1 = { x: b.x - a.x, y: b.y - a.y }, u2 = { x: d.x - c.x, y: d.y - c.y }
      if (Math.abs(u1.x * u2.y - u1.y * u2.x) > 1e-9 || u1.x * u2.x + u1.y * u2.y <= 0) continue
      const dx = c.x - b.x, dy = c.y - b.y
      // Only a branch's first straight can move (its tip is free): it moves onto the next straight's line.
      if (i - 1 !== 0) continue
      pl[0] = { x: a.x + dx, y: a.y + dy }
      pl.splice(1, 1)
      return unjog(simplify(pl))
    }
    return pl
  }
  for (let i = 0; i < branches.length; i++) branches[i] = unjog(branches[i]!)
  // Pads sit off the grid: a tip reaches a grid step past its last foot, where that is free, so the foot is on it.
  const extend = (pl: CtPt[]) => {
    const a = pl[0]!, b = pl[1]!
    const L = Math.hypot(a.x - b.x, a.y - b.y)
    const e = { x: a.x + ((a.x - b.x) / L) * step, y: a.y + ((a.y - b.y) / L) * step }
    const q = cellOf(e)
    if (q.i >= 0 && q.j >= 0 && q.i < nx && q.j < ny && !blocked[idx(q.i, q.j)]) pl[0] = { x: +e.x.toFixed(4), y: +e.y.toFixed(4) }
    return pl
  }
  for (const br of branches) extend(br)
  const path0 = simplify([...trunk].reverse().map(ptOf))
  // Its far end runs on past the last junction, where free, so every branch merges beside lanes already there.
  {
    const a2 = path0[0]!, b2 = path0[1]!
    const L = Math.hypot(a2.x - b2.x, a2.y - b2.y)
    const want = jog + lmin + step
    let got = 0
    for (let t2 = step; t2 <= want + 1e-9; t2 += step) {
      const q2 = cellOf({ x: a2.x + ((a2.x - b2.x) / L) * t2, y: a2.y + ((a2.y - b2.y) / L) * t2 })
      if (q2.i < 0 || q2.j < 0 || q2.i >= nx || q2.j >= ny || blocked[idx(q2.i, q2.j)]) break
      got = t2
    }
    if (got > 0) path0[0] = { x: +(a2.x + ((a2.x - b2.x) / L) * got).toFixed(4), y: +(a2.y + ((a2.y - b2.y) / L) * got).toFixed(4) }
  }
  const path = path0
  // A junction too near a corner of its parent is lost when the corner is cut: the branch's last straight moves
  // along the parent, away from the corner, as far as the cut needs, where the way is free.
  const segFree = (a2: CtPt, b2: CtPt) => {
    const L = Math.hypot(b2.x - a2.x, b2.y - a2.y)
    for (let t2 = 0; t2 <= L + 1e-9; t2 += step / 2) {
      const c2 = cellOf({ x: a2.x + ((b2.x - a2.x) * t2) / (L || 1), y: a2.y + ((b2.y - a2.y) * t2) / (L || 1) })
      if (c2.i < 0 || c2.j < 0 || c2.i >= nx || c2.j >= ny || blocked[idx(c2.i, c2.j)]) return false
    }
    return true
  }
  const slide = (br: CtPt[], parentLine: CtPt[], carry: number) => {
    const J = br[br.length - 1]!
    for (let i = 1; i < parentLine.length; i++) {
      const A = parentLine[i - 1]!, B = parentLine[i]!
      const L = Math.hypot(B.x - A.x, B.y - A.y)
      const t2 = ((J.x - A.x) * (B.x - A.x) + (J.y - A.y) * (B.y - A.y)) / L
      if (t2 < -1e-6 || t2 > L + 1e-6 || Math.abs((J.x - A.x) * (B.y - A.y) - (J.y - A.y) * (B.x - A.x)) / L > 1e-3) continue
      const need = cutFor(carry) + ((carry - 1) * inp.pitch) / 2
      const u = { x: (B.x - A.x) / L, y: (B.y - A.y) / L }
      // Corners at A (unless the line starts there) and at B (unless it ends there).
      let shift = 0
      if (i > 1 && t2 < need) shift = need - t2
      if (i < parentLine.length - 1 && L - t2 < need) shift = -(need - (L - t2))
      if (!shift || L < 2 * need) return
      shift = Math.sign(shift) * Math.ceil(Math.abs(shift) / step) * step
      const P = br[br.length - 2]!
      const J2 = { x: +(J.x + u.x * shift).toFixed(4), y: +(J.y + u.y * shift).toFixed(4) }
      const P2 = { x: +(P.x + u.x * shift).toFixed(4), y: +(P.y + u.y * shift).toFixed(4) }
      if (br.length === 2) {
        if (segFree(P2, J2)) { br[0] = P2; br[1] = J2 }
      } else {
        const Q = br[br.length - 3]!
        // The last straight (square to the parent) moves; the straight before it stretches or shrinks to meet it.
        const w = { x: J.x - P.x, y: J.y - P.y }
        const v = { x: P.x - Q.x, y: P.y - Q.y }
        const vl = Math.hypot(v.x, v.y)
        const vu = (v.x * u.x + v.y * u.y) / vl
        if (Math.abs(w.x * u.x + w.y * u.y) > 1e-6 || Math.abs(vu) < 1e-6) return
        const P3 = { x: +(P.x + (v.x / vl) * (shift / vu)).toFixed(4), y: +(P.y + (v.y / vl) * (shift / vu)).toFixed(4) }
        if (Math.hypot(P3.x - Q.x, P3.y - Q.y) > 1e-6 && (P3.x - Q.x) * v.x + (P3.y - Q.y) * v.y > 0 && segFree(Q, P3) && segFree(P3, J2)) { br[br.length - 2] = P3; br[br.length - 1] = J2 }
      }
      return
    }
  }
  // A branch whose junction went with a dropped straight ends on nothing: it goes too (its pads tap elsewhere).
  const onLine = (p2: CtPt, pl: CtPt[]) => pl.slice(1).some((b2, i) => {
    const a2 = pl[i]!
    const L = Math.hypot(b2.x - a2.x, b2.y - a2.y)
    const t2 = ((p2.x - a2.x) * (b2.x - a2.x) + (p2.y - a2.y) * (b2.y - a2.y)) / (L * L)
    return t2 >= -1e-6 && t2 <= 1 + 1e-6 && Math.abs((p2.x - a2.x) * (b2.y - a2.y) - (p2.y - a2.y) * (b2.x - a2.x)) / L < 1e-3
  })
  branches.forEach((br, i) => {
    const end = br[br.length - 1]!
    const par = onLine(end, path) ? path : branches.find((o, j) => j !== i && onLine(end, o))
    if (par) slide(br, par, Math.max(1, joinFlow[i] ?? 1))
  })
  for (let again = true; again; ) {
    again = false
    for (let i = branches.length - 1; i >= 0; i--) {
      const end = branches[i]![branches[i]!.length - 1]!
      if (!onLine(end, path) && !branches.some((o, j) => j !== i && onLine(end, o))) {
        branches.splice(i, 1)
        again = true
      }
    }
  }
  // The path ends on the row centre (the stub's first cell is the row centre).
  path[path.length - 1] = { x: c.x, y: c.y }

    // Check every pad against the guides as the guides planner will: a foot on some straight, inside its usable
    // stretch (corner cuts for the lanes that guide carries; a branch's last straight also leaves room to merge),
    // square off it straight or after a leg along it, far enough out, within maxUncoupled, the way clear.
    const guides = [{ line: path, carry: lanes, parentCarry: 0, trunk: true }, ...branches.map((br, i) => ({ line: br, carry: Math.max(1, carryOf[i] ?? 1), parentCarry: joinFlow[i] ?? lanes, trunk: false }))]
    const missing: number[] = []
    inp.taps.forEach((P, pi) => {
      const o = padObs[pi]!
      const half = Math.max(o.width, o.height) / 2
      const ok = guides.some((g) =>
        g.line.slice(1).some((D, j) => {
          const C2 = g.line[j]!
          const L = Math.hypot(D.x - C2.x, D.y - C2.y)
          if (L < 1e-9) return false
          const u = { x: (D.x - C2.x) / L, y: (D.y - C2.y) / L }
          const t0 = (P.x - C2.x) * u.x + (P.y - C2.y) * u.y
          const lat = Math.abs((P.x - C2.x) * u.y - (P.y - C2.y) * u.x)
          const last = j === g.line.length - 2
          const cutN = Math.SQRT1_2 * cornerFor(g.carry) + lmin
          const lo = j === 0 ? 0 : cutN
          const merge = !g.trunk && last ? ((Math.max(1, g.parentCarry) - 1) * inp.pitch) / 2 + jog : 0
          const hi = L - (last && g.trunk ? 0 : cutN + merge)
          if (hi < lo) return false
          for (let t = Math.max(lo, t0 - inp.maxUncoupled); t <= Math.min(hi, t0 + inp.maxUncoupled) + 1e-9; t += step / 2) {
            const a2 = t - t0
            const straight = Math.abs(a2) < step / 2
            if (!straight && Math.abs(a2) < half + lmin) continue
            if (lat < (straight ? half : inp.width / 2) + lmin + jog || lat + (straight ? 0 : Math.abs(a2)) > inp.maxUncoupled) continue
            const F = { x: C2.x + u.x * t, y: C2.y + u.y * t }
            const B = straight ? P : { x: P.x + u.x * a2, y: P.y + u.y * a2 }
            if ((straight || legFree(P, B, o)) && legFree(B, F, o)) return true
          }
          return false
        }),
      )
      if (!ok) missing.push(pi)
    })
    return { parent, flow, attach, path, branches, overflow, missing }
  }
  let keep = [...(inp.keep ?? []), ...(process.env.CT_KEEP ? process.env.CT_KEEP.split(",").map(Number) : [])]
  let built = build(keep)
  for (let it = 0; it < inp.taps.length && built.missing.some((m) => !keep.includes(m)); it++) {
    keep = [...new Set([...keep, ...built.missing])]
    log(`missing ${built.missing.join(',')}`)
    built = build(keep)
  }
  const { parent, flow, attach, path, branches, overflow } = built
  return {
    grid: { x0, y0, nx, ny, step },
    blocked,
    room,
    cap,
    full,
    trimmed: { parent, flow },
    attach,
    path,
    branches: branches.filter((br) => br.length >= 2),
    overflow,
    kept: keep,
    rounds: used,
    ms: Math.round(performance.now() - t0),
  }
}

/** Collinear grid points out: a polyline of its corners. */
function simplify(pts: CtPt[]): CtPt[] {
  const out: CtPt[] = []
  for (const p of pts) {
    if (out.length && out[out.length - 1]!.x === p.x && out[out.length - 1]!.y === p.y) continue
    if (out.length >= 2) {
      const a = out[out.length - 2]!
      const m = out[out.length - 1]!
      const cr = (m.x - a.x) * (p.y - m.y) - (m.y - a.y) * (p.x - m.x)
      if (Math.abs(cr) < 1e-9) out[out.length - 1] = p
      else out.push(p)
    } else out.push(p)
  }
  return out
}

/** Distance over free space from seeds (cell, start distance), mm; Infinity past `limit`. */
function geodesic(seeds: [number, number][], blocked: Uint8Array, nx: number, ny: number, step: number, limit: number): Float64Array {
  const d = new Float64Array(nx * ny).fill(Infinity)
  const heap = new Heap()
  for (const [k, v] of seeds) if (v < d[k]!) {
    d[k] = v
    heap.push(k, v)
  }
  while (heap.size) {
    const [k, v] = heap.pop()
    if (v > d[k]!) continue
    if (v > limit) break
    const i = k % nx
    const j = Math.floor(k / nx)
    for (const [di, dj] of DIRS) {
      const ii = i + di
      const jj = j + dj
      if (ii < 0 || jj < 0 || ii >= nx || jj >= ny) continue
      const z = jj * nx + ii
      if (blocked[z]) continue
      const nv = v + (di && dj ? Math.SQRT2 : 1) * step
      if (nv < d[z]!) {
        d[z] = nv
        heap.push(z, nv)
      }
    }
  }
  return d
}

function inShape(p: CtPt, s: CtObstacle, margin: number) {
  if (s.circle) return Math.hypot(p.x - s.center.x, p.y - s.center.y) <= Math.min(s.width, s.height) / 2 + margin
  const r = (-(s.rotation ?? 0) * Math.PI) / 180
  const dx = p.x - s.center.x
  const dy = p.y - s.center.y
  const lx = dx * Math.cos(r) - dy * Math.sin(r)
  const ly = dx * Math.sin(r) + dy * Math.cos(r)
  const ex = Math.max(0, Math.abs(lx) - s.width / 2)
  const ey = Math.max(0, Math.abs(ly) - s.height / 2)
  return Math.hypot(ex, ey) <= margin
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

class Heap {
  private s: number[] = []
  private c: number[] = []
  get size() {
    return this.s.length
  }
  push(state: number, cost: number) {
    const s = this.s
    const c = this.c
    let i = s.length
    s.push(state)
    c.push(cost)
    while (i > 0) {
      const p = (i - 1) >> 1
      if (c[p]! <= cost) break
      s[i] = s[p]!
      c[i] = c[p]!
      i = p
    }
    s[i] = state
    c[i] = cost
  }
  pop(): [number, number] {
    const s = this.s
    const c = this.c
    const top: [number, number] = [s[0]!, c[0]!]
    const ls = s.pop()!
    const lc = c.pop()!
    if (s.length) {
      let i = 0
      for (;;) {
        const l = 2 * i + 1
        if (l >= s.length) break
        const r = l + 1
        const m = r < s.length && c[r]! < c[l]! ? r : l
        if (c[m]! >= lc) break
        s[i] = s[m]!
        c[i] = c[m]!
        i = m
      }
      s[i] = ls
      c[i] = lc
    }
    return top
  }
}

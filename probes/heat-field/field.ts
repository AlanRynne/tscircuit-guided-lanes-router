/**
 * Heat-method routing field (prototype). Pure TypeScript, no Node APIs: the same file runs in bun and in the browser.
 *
 * Geodesics in Heat (Crane, Weischedel, Wardetzky 2013) on a layered grid:
 *   1. heat:     (c² I − t L) u = c² δ_sources            (one backward-Euler step, t = (m h)²)
 *   2. normalise: X = −∇_g u / |∇_g u|_g, target gradient G = c X (in-plane), X (across a via link)
 *   3. Poisson:  min Σ_edges w (φ_j − φ_i − d_ij)²   with d_ij from G, φ = 0 on the sources
 * c is the metric: the cost of moving 1 mm here. L is the grid Laplacian plus via links between layers.
 *
 * Here step 1 runs Gauss-Seidel sweeps (each positive term of the solution is kept, so far-away heat stays accurate)
 * and step 3 runs conjugate gradients. A production version prefactors both matrices once (sparse Cholesky), which is
 * the method's point: every new source set then costs two back-substitutions.
 *
 * On top of the field: an octilinear A* (8 directions, bend costs, via rows as macro moves) that uses φ as its
 * heuristic, a greedy Steiner tap-tree builder with Alan's leaf trimming, and crossing negotiation between buses.
 */

export interface Pt { x: number; y: number }
export interface LPt extends Pt { layer?: number }

export interface Grid {
  nx: number
  ny: number
  /** layers */
  nl: number
  /** cell size, mm */
  h: number
  x0: number
  y0: number
  /** nx * ny */
  n: number
}

export const makeGrid = (b: { minX: number; minY: number; maxX: number; maxY: number }, h: number, nl: number): Grid => {
  const nx = Math.ceil((b.maxX - b.minX) / h)
  const ny = Math.ceil((b.maxY - b.minY) / h)
  return { nx, ny, nl, h, x0: b.minX, y0: b.minY, n: nx * ny }
}
export const cx = (g: Grid, i: number) => g.x0 + (i + 0.5) * g.h
export const cy = (g: Grid, j: number) => g.y0 + (j + 0.5) * g.h
export const cellAt = (g: Grid, p: Pt) => {
  const i = Math.max(0, Math.min(g.nx - 1, Math.floor((p.x - g.x0) / g.h)))
  const j = Math.max(0, Math.min(g.ny - 1, Math.floor((p.y - g.y0) / g.h)))
  return j * g.nx + i
}
export const ptOf = (g: Grid, node: number): LPt => {
  const c = node % g.n
  return { x: cx(g, c % g.nx), y: cy(g, Math.floor(c / g.nx)), layer: Math.floor(node / g.n) }
}

// ---------- obstacles ----------

export interface Shape {
  kind: "rect" | "oval" | "circle" | "seg"
  x: number
  y: number
  w: number
  h: number
  /** layer indices it blocks */
  layers: number[]
  /** seg only: other end, and half width in w */
  x2?: number
  y2?: number
}

/** Distance from p to a shape's edge (0 inside). */
export function shapeDist(s: Shape, px: number, py: number): number {
  if (s.kind === "seg") {
    const dx = s.x2! - s.x, dy = s.y2! - s.y
    const L2 = dx * dx + dy * dy
    const t = L2 > 0 ? Math.max(0, Math.min(1, ((px - s.x) * dx + (py - s.y) * dy) / L2)) : 0
    return Math.max(0, Math.hypot(px - (s.x + t * dx), py - (s.y + t * dy)) - s.w)
  }
  if (s.kind === "rect") {
    const dx = Math.max(0, Math.abs(px - s.x) - s.w / 2)
    const dy = Math.max(0, Math.abs(py - s.y) - s.h / 2)
    return Math.hypot(dx, dy)
  }
  // oval / circle: a stadium (rounded rect with radius = half the short side)
  const r = Math.min(s.w, s.h) / 2
  const hx = Math.max(0, s.w / 2 - r), hy = Math.max(0, s.h / 2 - r)
  const dx = Math.max(0, Math.abs(px - s.x) - hx)
  const dy = Math.max(0, Math.abs(py - s.y) - hy)
  return Math.max(0, Math.hypot(dx, dy) - r)
}

/** Blocked cells per layer (1 = a lane's centreline can't be here): shapes grown by `grow`, and outside `outline`. */
export function rasterize(g: Grid, shapes: Shape[], grow: number, outline?: Pt[], edgeGrow = grow): Uint8Array {
  const blocked = new Uint8Array(g.nl * g.n)
  for (const s of shapes) {
    const ext = s.kind === "seg" ? { minX: Math.min(s.x, s.x2!) - s.w, maxX: Math.max(s.x, s.x2!) + s.w, minY: Math.min(s.y, s.y2!) - s.w, maxY: Math.max(s.y, s.y2!) + s.w }
      : { minX: s.x - s.w / 2, maxX: s.x + s.w / 2, minY: s.y - s.h / 2, maxY: s.y + s.h / 2 }
    const i0 = Math.max(0, Math.floor((ext.minX - grow - g.x0) / g.h)), i1 = Math.min(g.nx - 1, Math.ceil((ext.maxX + grow - g.x0) / g.h))
    const j0 = Math.max(0, Math.floor((ext.minY - grow - g.y0) / g.h)), j1 = Math.min(g.ny - 1, Math.ceil((ext.maxY + grow - g.y0) / g.h))
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        if (shapeDist(s, cx(g, i), cy(g, j)) > grow) continue
        for (const l of s.layers) if (l < g.nl) blocked[l * g.n + j * g.nx + i] = 1
      }
  }
  if (outline && outline.length > 2)
    for (let j = 0; j < g.ny; j++)
      for (let i = 0; i < g.nx; i++) {
        const p = { x: cx(g, i), y: cy(g, j) }
        if (!inPoly(p, outline) || polyEdgeDist(p, outline) < edgeGrow) for (let l = 0; l < g.nl; l++) blocked[l * g.n + j * g.nx + i] = 1
      }
  // the grid's own border
  for (let l = 0; l < g.nl; l++)
    for (let j = 0; j < g.ny; j++)
      for (let i = 0; i < g.nx; i++) if (i === 0 || j === 0 || i === g.nx - 1 || j === g.ny - 1) blocked[l * g.n + j * g.nx + i] = 1
  return blocked
}
function inPoly(p: Pt, poly: Pt[]) {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!, b = poly[j]!
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside
  }
  return inside
}
function polyEdgeDist(p: Pt, poly: Pt[]) {
  let d = Infinity
  for (let i = 0; i < poly.length; i++) d = Math.min(d, segDist(p, poly[i]!, poly[(i + 1) % poly.length]!))
  return d
}
export function segDist(p: Pt, a: Pt, b: Pt) {
  const dx = b.x - a.x, dy = b.y - a.y
  const L2 = dx * dx + dy * dy
  const t = L2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2)) : 0
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
}
export function polyDist(p: Pt, line: Pt[]) {
  let d = Infinity
  for (let i = 0; i + 1 < line.length; i++) d = Math.min(d, segDist(p, line[i]!, line[i + 1]!))
  return line.length === 1 ? Math.hypot(p.x - line[0]!.x, p.y - line[0]!.y) : d
}

// ---------- the heat method ----------

export interface HeatInput {
  g: Grid
  /** nodes the field lives on (nl * n) */
  free: Uint8Array
  /** metric: cost per mm at each node (nl * n); omitted = 1 */
  c?: Float32Array
  /** cells where the layers are joined (n), and the cost of crossing (mm) */
  via?: Uint8Array
  viaLen?: number
  sources: ArrayLike<number>
  /** t = (m h)² */
  m?: number
  /** relative tolerance of the heat sweeps (CG runs to a tenth of it) */
  tol?: number
  /** over-relaxation of the heat sweeps */
  omega?: number
}
export interface HeatResult {
  phi: Float64Array
  u: Float64Array
  /** divergence of the unit field: strongly negative where fronts from different sources meet (the cut locus) */
  div: Float32Array
  stats: { sweeps: number; cg: number; ms: number }
}

export function heatDistance(inp: HeatInput): HeatResult {
  const t0 = now()
  const { g, free } = inp
  const N = g.nl * g.n
  const h = g.h
  const m = inp.m ?? 2
  const t = (m * h) ** 2
  const wP = 1 / (h * h)
  const viaLen = inp.viaLen ?? 1
  const wZ = 1 / (viaLen * viaLen)
  const via = inp.via
  const c = inp.c
  const isSrc = new Uint8Array(N)
  for (let k = 0; k < inp.sources.length; k++) isSrc[inp.sources[k]!] = 1
  const u = new Float64Array(N)
  const nx = g.nx, n = g.n

  const omega = inp.omega ?? 1.6
  // neighbours of every free node, at most 6 (4 in-plane, 2 via links), with their weights
  const NB = new Int32Array(N * 6).fill(-1)
  const NW = new Float64Array(N * 6)
  for (let k = 0; k < N; k++) {
    if (!free[k]) continue
    const l = (k / n) | 0
    const cell = k - l * n
    const i = cell % nx, j = (cell / nx) | 0
    let e = k * 6
    if (i > 0 && free[k - 1]) { NB[e] = k - 1; NW[e++] = wP }
    if (i < nx - 1 && free[k + 1]) { NB[e] = k + 1; NW[e++] = wP }
    if (j > 0 && free[k - nx]) { NB[e] = k - nx; NW[e++] = wP }
    if (j < g.ny - 1 && free[k + nx]) { NB[e] = k + nx; NW[e++] = wP }
    if (via && via[cell]) {
      if (l > 0 && free[k - n]) { NB[e] = k - n; NW[e++] = wZ }
      if (l < g.nl - 1 && free[k + n]) { NB[e] = k + n; NW[e++] = wZ }
    }
  }
  // --- step 1: over-relaxed Gauss-Seidel sweeps in four orders ---
  const relax = (k: number) => {
    if (!free[k]) return 0
    const ck = c ? c[k]! : 1
    const mass = ck * ck
    let diag = mass, rhs = isSrc[k] ? mass : 0
    for (let e = k * 6, e1 = e + 6; e < e1; e++) {
      const k2 = NB[e]!
      if (k2 < 0) break
      diag += t * NW[e]!
      rhs += t * NW[e]! * u[k2]!
    }
    const old = u[k]!
    const gsv = rhs / diag
    const nu = Math.max(gsv * 0.01, old + omega * (gsv - old))
    u[k] = nu
    return nu > 1e-290 ? Math.abs(nu - old) / nu : 0
  }
  let sweeps = 0
  for (let cycle = 0; cycle < 600; cycle++) {
    let worst = 0
    for (let order = 0; order < 4; order++) {
      const ri = order & 1, rj = order >> 1
      for (let l = 0; l < g.nl; l++) {
        const ll = cycle & 1 ? g.nl - 1 - l : l
        for (let jj = 0; jj < g.ny; jj++) {
          const j = rj ? g.ny - 1 - jj : jj
          const base = ll * n + j * nx
          if (ri) for (let i = nx - 1; i >= 0; i--) worst = Math.max(worst, relax(base + i))
          else for (let i = 0; i < nx; i++) worst = Math.max(worst, relax(base + i))
        }
      }
      sweeps++
    }
    if (worst < (inp.tol ?? 1e-4) && cycle > 1) break
  }

  // --- step 2: normalised gradient (in metric units), as the target gradient G of φ ---
  const reach = new Uint8Array(N)
  for (let k = 0; k < N; k++) reach[k] = free[k] && u[k]! > 0 ? 1 : 0
  const Gx = new Float32Array(N), Gy = new Float32Array(N), Gz = new Float32Array(N)
  const Xx = new Float32Array(N), Xy = new Float32Array(N)
  for (let k = 0; k < N; k++) {
    if (!reach[k]) continue
    const l = (k / n) | 0
    const cell = k - l * n
    const i = cell % nx, j = (cell / nx) | 0
    const L = i > 0 && reach[k - 1], R = i < nx - 1 && reach[k + 1]
    const D = j > 0 && reach[k - nx], U = j < g.ny - 1 && reach[k + nx]
    // gradient of log u: same direction as ∇u, but well scaled where u spans hundreds of orders of magnitude
    const lu = Math.log(u[k]!)
    const gx = L && R ? (Math.log(u[k + 1]!) - Math.log(u[k - 1]!)) / (2 * h) : R ? (Math.log(u[k + 1]!) - lu) / h : L ? (lu - Math.log(u[k - 1]!)) / h : 0
    const gy = D && U ? (Math.log(u[k + nx]!) - Math.log(u[k - nx]!)) / (2 * h) : U ? (Math.log(u[k + nx]!) - lu) / h : D ? (lu - Math.log(u[k - nx]!)) / h : 0
    let gz = 0
    if (via && via[cell] && g.nl > 1) {
      const up = l < g.nl - 1 && reach[k + n], dn = l > 0 && reach[k - n]
      gz = up && dn ? (Math.log(u[k + n]!) - Math.log(u[k - n]!)) / (2 * viaLen) : up ? (Math.log(u[k + n]!) - lu) / viaLen : dn ? (lu - Math.log(u[k - n]!)) / viaLen : 0
    }
    const ck = c ? c[k]! : 1
    const mx = gx / ck, my = gy / ck
    const norm = Math.hypot(mx, my, gz)
    if (norm === 0) continue
    Xx[k] = -mx / norm
    Xy[k] = -my / norm
    Gx[k] = ck * Xx[k]!
    Gy[k] = ck * Xy[k]!
    Gz[k] = -gz / norm
  }

  // --- step 3: least-squares Poisson, φ = 0 on the sources, CG with a Jacobi preconditioner ---
  const act = new Uint8Array(N)
  for (let k = 0; k < N; k++) act[k] = reach[k] && !isSrc[k] ? 1 : 0
  const diag = new Float64Array(N)
  const b = new Float64Array(N)
  const forEdges = (k: number, f: (k2: number, w: number, d: number) => void) => {
    const l = (k / n) | 0
    const cell = k - l * n
    const i = cell % nx, j = (cell / nx) | 0
    if (i > 0 && reach[k - 1]) f(k - 1, wP, -h * (Gx[k]! + Gx[k - 1]!) / 2)
    if (i < nx - 1 && reach[k + 1]) f(k + 1, wP, h * (Gx[k]! + Gx[k + 1]!) / 2)
    if (j > 0 && reach[k - nx]) f(k - nx, wP, -h * (Gy[k]! + Gy[k - nx]!) / 2)
    if (j < g.ny - 1 && reach[k + nx]) f(k + nx, wP, h * (Gy[k]! + Gy[k + nx]!) / 2)
    if (via && via[cell]) {
      if (l > 0 && reach[k - n]) f(k - n, wZ, -viaLen * (Gz[k]! + Gz[k - n]!) / 2)
      if (l < g.nl - 1 && reach[k + n]) f(k + n, wZ, viaLen * (Gz[k]! + Gz[k + n]!) / 2)
    }
  }
  for (let k = 0; k < N; k++) {
    if (!act[k]) continue
    let dg = 0, bb = 0
    forEdges(k, (_k2, w, d) => { dg += w; bb -= w * d })
    diag[k] = dg
    b[k] = bb
  }
  const apply = (x: Float64Array, out: Float64Array) => {
    for (let k = 0; k < N; k++) {
      if (!act[k]) { out[k] = 0; continue }
      let s = diag[k]! * x[k]!
      for (let e = k * 6, e1 = e + 6; e < e1; e++) {
        const k2 = NB[e]!
        if (k2 < 0) break
        if (act[k2] && reach[k2]) s -= NW[e]! * x[k2]!
      }
      out[k] = s
    }
  }
  const phi = new Float64Array(N)
  const r = new Float64Array(b), z = new Float64Array(N), p = new Float64Array(N), Ap = new Float64Array(N)
  for (let k = 0; k < N; k++) z[k] = act[k] ? r[k]! / diag[k]! : 0
  p.set(z)
  let rz = dot(r, z)
  const bn = Math.sqrt(dot(b, b)) || 1
  let it = 0
  for (; it < 5000; it++) {
    apply(p, Ap)
    const alpha = rz / (dot(p, Ap) || 1e-300)
    for (let k = 0; k < N; k++) { phi[k] += alpha * p[k]!; r[k] -= alpha * Ap[k]! }
    if (Math.sqrt(dot(r, r)) / bn < (inp.tol ?? 1e-4) * 0.1) break
    for (let k = 0; k < N; k++) z[k] = act[k] ? r[k]! / diag[k]! : 0
    const rz2 = dot(r, z)
    const beta = rz2 / rz
    rz = rz2
    for (let k = 0; k < N; k++) p[k] = z[k]! + beta * p[k]!
  }
  for (let k = 0; k < N; k++) phi[k] = !reach[k] ? Infinity : isSrc[k] ? 0 : Math.max(0, phi[k]!)

  // the cut locus indicator: divergence of the unit field X (in-plane)
  const div = new Float32Array(N)
  for (let k = 0; k < N; k++) {
    if (!reach[k]) continue
    const cell = k % n
    const i = cell % nx, j = (cell / nx) | 0
    if (i === 0 || j === 0 || i === nx - 1 || j === g.ny - 1) continue
    if (!reach[k - 1] || !reach[k + 1] || !reach[k - nx] || !reach[k + nx]) continue
    div[k] = ((Xx[k + 1]! - Xx[k - 1]!) + (Xy[k + nx]! - Xy[k - nx]!)) / (2 * h)
  }
  return { phi, u, div, stats: { sweeps, cg: it, ms: now() - t0 } }
}
const dot = (a: Float64Array, b: Float64Array) => { let s = 0; for (let k = 0; k < a.length; k++) s += a[k]! * b[k]!; return s }
const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now())

/** Exact Euclidean distance (mm) from each cell to the nearest blocked cell, per layer (Felzenszwalb-Huttenlocher), as a check. */
export function edt(g: Grid, blocked: Uint8Array): Float64Array {
  const out = new Float64Array(g.nl * g.n)
  const INF = 1e20
  const f = new Float64Array(Math.max(g.nx, g.ny)), d = new Float64Array(Math.max(g.nx, g.ny))
  const v = new Int32Array(Math.max(g.nx, g.ny)), z = new Float64Array(Math.max(g.nx, g.ny) + 1)
  const dt1 = (len: number) => {
    let k = 0
    v[0] = 0; z[0] = -INF; z[1] = INF
    for (let q = 1; q < len; q++) {
      let s = ((f[q]! + q * q) - (f[v[k]!]! + v[k]! * v[k]!)) / (2 * q - 2 * v[k]!)
      while (s <= z[k]!) { k--; s = ((f[q]! + q * q) - (f[v[k]!]! + v[k]! * v[k]!)) / (2 * q - 2 * v[k]!) }
      k++; v[k] = q; z[k] = s; z[k + 1] = INF
    }
    k = 0
    for (let q = 0; q < len; q++) { while (z[k + 1]! < q) k++; d[q] = (q - v[k]!) ** 2 + f[v[k]!]! }
  }
  for (let l = 0; l < g.nl; l++) {
    const o = l * g.n
    const tmp = new Float64Array(g.n)
    for (let i = 0; i < g.nx; i++) {
      for (let j = 0; j < g.ny; j++) f[j] = blocked[o + j * g.nx + i] ? 0 : INF
      dt1(g.ny)
      for (let j = 0; j < g.ny; j++) tmp[j * g.nx + i] = d[j]!
    }
    for (let j = 0; j < g.ny; j++) {
      for (let i = 0; i < g.nx; i++) f[i] = tmp[j * g.nx + i]!
      dt1(g.nx)
      for (let i = 0; i < g.nx; i++) out[o + j * g.nx + i] = Math.sqrt(d[i]!) * g.h
    }
  }
  return out
}

/** Distance (mm) to the nearest blocked cell, by the heat method: one solve with every blocked cell as a source. */
export function heatClearance(g: Grid, blocked: Uint8Array, m = 2): { D: Float64Array; div: Float32Array; stats: HeatResult["stats"] } {
  const D = new Float64Array(g.nl * g.n)
  const div = new Float32Array(g.nl * g.n)
  let stats = { sweeps: 0, cg: 0, ms: 0 }
  for (let l = 0; l < g.nl; l++) {
    const g1: Grid = { ...g, nl: 1 }
    const sources: number[] = []
    const b1 = blocked.subarray(l * g.n, (l + 1) * g.n)
    // sources: blocked cells that touch a free one (the rest is inside obstacles and need not be solved)
    const free = new Uint8Array(g.n)
    for (let k = 0; k < g.n; k++) {
      if (!b1[k]) { free[k] = 1; continue }
      const i = k % g.nx
      const edge = (i > 0 && !b1[k - 1]) || (i < g.nx - 1 && !b1[k + 1]) || (k >= g.nx && !b1[k - g.nx]) || (k < g.n - g.nx && !b1[k + g.nx])
      if (edge) { free[k] = 1; sources.push(k) }
    }
    const r = heatDistance({ g: g1, free, sources, m })
    for (let k = 0; k < g.n; k++) { D[l * g.n + k] = b1[k] ? 0 : Number.isFinite(r.phi[k]!) ? r.phi[k]! : 0; div[l * g.n + k] = r.div[k]! }
    stats = { sweeps: stats.sweeps + r.stats.sweeps, cg: stats.cg + r.stats.cg, ms: stats.ms + r.stats.ms }
  }
  return { D, div, stats }
}

// ---------- octilinear A* on the field ----------

/** The 8 directions, counter-clockwise from +x. */
export const DIRS: [number, number][] = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]]
export const turnSteps = (a: number, b: number) => { const d = Math.abs(a - b) % 8; return Math.min(d, 8 - d) }

export interface AstarInput {
  g: Grid
  /** nodes the centreline may use (nl * n) */
  pass: Uint8Array
  /** cost per mm (nl * n) */
  c: Float32Array
  starts: number[]
  /** start states (node * 8 + direction), in place of or beside `starts` */
  startStates?: number[]
  /** goal test on (node, arrival direction) */
  goal: (node: number, dir: number) => boolean
  /** heuristic (cost-to-go estimate) per node; omitted = 0 */
  hval?: Float64Array
  bend45: number
  bend90: number
  /** via rows: cells where one fits (n), its cost (mm), and the straight run kept each side of it (cells) */
  via?: Uint8Array
  viaCost?: number
  viaRun?: number
  maxExpand?: number
  /** per-node factor on bend costs (e.g. lanes already running there: a wide band's corner costs more) */
  bendMul?: Float32Array
}
export interface AstarResult { nodes: number[]; dirs: number[]; cost: number; expanded: number }

export function astar(a: AstarInput): AstarResult | undefined {
  const { g, pass, c } = a
  const S = g.nl * g.n * 8
  const gs = new Float64Array(S).fill(Infinity)
  const from = new Int32Array(S).fill(-1)
  const heap = new Heap()
  const H = (node: number) => (a.hval ? (Number.isFinite(a.hval[node]!) ? a.hval[node]! : 1e9) : 0)
  for (const s of a.starts) {
    if (!pass[s]) continue
    for (let d = 0; d < 8; d++) { gs[s * 8 + d] = 0; heap.push(s * 8 + d, H(s)) }
  }
  for (const st of a.startStates ?? []) if (pass[(st / 8) | 0]) { gs[st] = 0; heap.push(st, H((st / 8) | 0)) }
  let expanded = 0
  const maxE = a.maxExpand ?? 4e6
  const run = a.viaRun ?? 2
  while (heap.size) {
    const [st, f] = heap.pop()
    const node = (st / 8) | 0, dir = st % 8
    const gcur = gs[st]!
    if (f - H(node) > gcur + 1e-9) continue
    if (a.goal(node, dir) && gcur > 0) return trace(st)
    if (++expanded > maxE) return undefined
    const l = (node / g.n) | 0
    const cell = node - l * g.n
    const i = cell % g.nx, j = (cell / g.nx) | 0
    for (let nd = 0; nd < 8; nd++) {
      const tsteps = turnSteps(dir, nd)
      if (tsteps > 2) continue
      const [dx, dy] = DIRS[nd]!
      const ni = i + dx, nj = j + dy
      if (ni < 0 || nj < 0 || ni >= g.nx || nj >= g.ny) continue
      const nn = l * g.n + nj * g.nx + ni
      if (!pass[nn]) continue
      if (dx && dy && (!pass[l * g.n + j * g.nx + ni] || !pass[l * g.n + nj * g.nx + i])) continue
      const len = (dx && dy ? Math.SQRT2 : 1) * g.h
      const step = len * (c[node]! + c[nn]!) / 2 + (tsteps === 1 ? a.bend45 : tsteps === 2 ? a.bend90 : 0) * (tsteps && a.bendMul ? a.bendMul[node]! : 1)
      relax(st, nn * 8 + nd, gcur + step, nn)
    }
    // a via row: on a straight, room for `run` cells each side on both layers, then on along the same direction
    if (a.via && a.via[cell] && g.nl > 1) {
      const [dx, dy] = DIRS[dir]!
      for (let l2 = 0; l2 < g.nl; l2++) {
        if (l2 === l) continue
        let ok = true
        for (let s = -run; s <= run && ok; s++) {
          const ii = i + dx * s, jj = j + dy * s
          if (ii < 0 || jj < 0 || ii >= g.nx || jj >= g.ny) { ok = false; break }
          const cc = jj * g.nx + ii
          if (!pass[l * g.n + cc] || !pass[l2 * g.n + cc]) ok = false
          if (s >= 0 && !pass[l2 * g.n + cc]) ok = false
        }
        if (!ok) continue
        const ii = i + dx * run, jj = j + dy * run
        const nn = l2 * g.n + jj * g.nx + ii
        const len = (dx && dy ? Math.SQRT2 : 1) * g.h * run
        relax(st, nn * 8 + dir, gcur + (a.viaCost ?? 5) + len * c[nn]!, nn, true)
      }
    }
  }
  return undefined

  function relax(st: number, ns: number, ng: number, nn: number, _via = false) {
    if (ng >= gs[ns]!) return
    gs[ns] = ng
    from[ns] = st
    heap.push(ns, ng + H(nn))
  }
  function trace(st: number): AstarResult {
    const nodes: number[] = [], dirs: number[] = []
    let s = st
    while (s >= 0) { nodes.push((s / 8) | 0); dirs.push(s % 8); s = from[s]! }
    nodes.reverse(); dirs.reverse()
    return { nodes, dirs, cost: gs[st]!, expanded }
  }
}

class Heap {
  private k: number[] = []
  private v: number[] = []
  get size() { return this.k.length }
  push(key: number, val: number) {
    const k = this.k, v = this.v
    let i = k.length
    k.push(key); v.push(val)
    while (i > 0) {
      const p = (i - 1) >> 1
      if (v[p]! <= val) break
      k[i] = k[p]!; v[i] = v[p]!; i = p
    }
    k[i] = key; v[i] = val
  }
  pop(): [number, number] {
    const k = this.k, v = this.v
    const top: [number, number] = [k[0]!, v[0]!]
    const lk = k.pop()!, lv = v.pop()!
    if (k.length) {
      let i = 0
      const n = k.length
      for (;;) {
        let c = 2 * i + 1
        if (c >= n) break
        if (c + 1 < n && v[c + 1]! < v[c]!) c++
        if (v[c]! >= lv) break
        k[i] = k[c]!; v[i] = v[c]!; i = c
      }
      k[i] = lk; v[i] = lv
    }
    return top
  }
}

/** Grid path → polyline with a vertex only at bends and layer changes (the layer a vertex starts). */
export function toPolyline(g: Grid, nodes: number[]): LPt[] {
  const pts = nodes.map((nd) => ptOf(g, nd))
  const out: LPt[] = []
  for (let k = 0; k < pts.length; k++) {
    const p = pts[k]!
    if (k === 0 || k === pts.length - 1) { out.push(p); continue }
    const a = pts[k - 1]!, b = pts[k + 1]!
    if (a.layer !== p.layer || b.layer !== p.layer) { out.push(p); continue }
    const d1x = Math.sign(round3(p.x - a.x)), d1y = Math.sign(round3(p.y - a.y))
    const d2x = Math.sign(round3(b.x - p.x)), d2y = Math.sign(round3(b.y - p.y))
    if (d1x !== d2x || d1y !== d2y) out.push(p)
  }
  return out
}
const round3 = (v: number) => Math.round(v * 1000) / 1000

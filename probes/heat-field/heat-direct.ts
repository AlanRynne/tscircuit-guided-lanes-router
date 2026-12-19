/**
 * The heat method with prefactored matrices: factor once per board (and metric), then every distance query is two
 * triangular solves. This is where the method's speed comes from (Crane et al. §3.3): the iterative solver in
 * field.ts redoes the whole solve for every source set.
 *
 * Both systems are banded once nodes are numbered along the grid's shorter side (layers innermost), so a plain
 * banded Cholesky does: cost N·b²/2 to factor, N·b per solve, b = shorter side × layers. On a 1 mm grid that is
 * a few hundred ms to factor and a few ms per query.
 *
 * Step 1 (c²M + tL)u = δ is an M-matrix: its Cholesky factor has non-positive off-diagonals, so both triangular solves
 * only ever add positive terms. Tiny u far from the source keeps its relative accuracy, which the normalised gradient
 * needs.
 * Step 3 uses the Neumann Laplacian of the whole free space (a tiny diagonal shift makes it definite), so it does not
 * depend on the sources; φ is shifted so its smallest value on the sources is 0.
 */
import type { Grid } from "./field"

interface Band { N: number; b: number; W: number; a: Float64Array }

function factor(B: Band) {
  const { N, b, W, a } = B
  for (let i = 0; i < N; i++) {
    const ri = i * W
    const j0 = Math.max(0, i - b)
    for (let j = j0; j <= i; j++) {
      const rj = j * W
      let s = a[ri + i - j]!
      const k0 = Math.max(j0, j - b)
      // Σ L[i][k] L[j][k], k = k0 .. j-1
      let pi = ri + i - k0, pj = rj + j - k0
      for (let k = k0; k < j; k++, pi--, pj--) s -= a[pi]! * a[pj]!
      if (i === j) a[ri] = Math.sqrt(s > 1e-300 ? s : 1e-300)
      else a[ri + i - j] = s / a[rj]!
    }
  }
}
function solve(B: Band, x: Float64Array) {
  const { N, b, W, a } = B
  for (let i = 0; i < N; i++) {
    const ri = i * W
    let s = x[i]!
    const k0 = Math.max(0, i - b)
    for (let k = k0, p = ri + i - k0; k < i; k++, p--) s -= a[p]! * x[k]!
    x[i] = s / a[ri]!
  }
  for (let i = N - 1; i >= 0; i--) {
    let s = x[i]!
    const j1 = Math.min(N - 1, i + b)
    for (let j = i + 1; j <= j1; j++) s -= a[j * W + j - i]! * x[j]!
    x[i] = s / a[i * W]!
  }
}

export interface DirectInput { g: Grid; free: Uint8Array; c?: Float32Array; via?: Uint8Array; viaLen?: number; m?: number }
export interface HeatSolver {
  distance(sources: ArrayLike<number>): { phi: Float64Array; u: Float64Array; div: Float32Array; ms: number }
  factorMs: number
  bandwidth: number
  N: number
}

export function makeHeatSolver(inp: DirectInput): HeatSolver {
  const t0 = performance.now()
  const { g, free } = inp
  const { nx, ny, n, nl, h } = g
  const N = nl * n
  const t = ((inp.m ?? 2) * h) ** 2
  const wP = 1 / (h * h)
  const viaLen = inp.viaLen ?? 1
  const wZ = 1 / (viaLen * viaLen)
  const via = inp.via, c = inp.c
  // numbering: shorter side inner, layers innermost
  const rowMajor = nx <= ny
  const minor = rowMajor ? nx : ny
  const perm = new Int32Array(N)
  for (let l = 0; l < nl; l++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    perm[l * n + j * nx + i] = ((rowMajor ? j * nx + i : i * ny + j) * nl) + l
  }
  const b = minor * nl
  const W = b + 1
  const A1: Band = { N, b, W, a: new Float64Array(N * W) }
  const A3: Band = { N, b, W, a: new Float64Array(N * W) }
  const put = (B: Band, p: number, q: number, v: number) => { const i = Math.max(p, q), j = Math.min(p, q); B.a[i * W + i - j] += v }
  for (let k = 0; k < N; k++) {
    const pk = perm[k]!
    if (!free[k]) { A1.a[pk * W] = 1; A3.a[pk * W] = 1; continue }
    const ck = c ? c[k]! : 1
    put(A1, pk, pk, ck * ck)
    put(A3, pk, pk, 1e-7 * wP)
    const l = (k / n) | 0, cell = k - l * n, i = cell % nx, j = (cell / nx) | 0
    const link = (k2: number, w: number) => {
      // each edge once (from its lower node)
      if (k2 < k || !free[k2]) return
      const p2 = perm[k2]!
      put(A1, pk, pk, t * w); put(A1, p2, p2, t * w); put(A1, pk, p2, -t * w)
      put(A3, pk, pk, w); put(A3, p2, p2, w); put(A3, pk, p2, -w)
    }
    if (i < nx - 1) link(k + 1, wP)
    if (j < ny - 1) link(k + nx, wP)
    if (via && via[cell] && l < nl - 1) link(k + n, wZ)
  }
  factor(A1)
  factor(A3)
  const factorMs = performance.now() - t0
  const x = new Float64Array(N)

  function distance(sources: ArrayLike<number>) {
    const s0 = performance.now()
    // step 1
    x.fill(0)
    for (let q = 0; q < sources.length; q++) { const k = sources[q]!; const ck = c ? c[k]! : 1; x[perm[k]!] = ck * ck }
    solve(A1, x)
    const u = new Float64Array(N)
    for (let k = 0; k < N; k++) u[k] = free[k] ? Math.max(0, x[perm[k]!]!) : 0
    // step 2: normalised gradient of log u in metric units (as field.ts)
    const reach = new Uint8Array(N)
    for (let k = 0; k < N; k++) reach[k] = free[k] && u[k]! > 0 ? 1 : 0
    const Gx = new Float32Array(N), Gy = new Float32Array(N), Gz = new Float32Array(N)
    const Xx = new Float32Array(N), Xy = new Float32Array(N)
    const lg = new Float64Array(N)
    for (let k = 0; k < N; k++) lg[k] = reach[k] ? Math.log(u[k]!) : 0
    for (let k = 0; k < N; k++) {
      if (!reach[k]) continue
      const l = (k / n) | 0, cell = k - l * n, i = cell % nx, j = (cell / nx) | 0
      const L = i > 0 && reach[k - 1], R = i < nx - 1 && reach[k + 1]
      const D = j > 0 && reach[k - nx], U = j < ny - 1 && reach[k + nx]
      const lu = lg[k]!
      const gx = L && R ? (lg[k + 1]! - lg[k - 1]!) / (2 * h) : R ? (lg[k + 1]! - lu) / h : L ? (lu - lg[k - 1]!) / h : 0
      const gy = D && U ? (lg[k + nx]! - lg[k - nx]!) / (2 * h) : U ? (lg[k + nx]! - lu) / h : D ? (lu - lg[k - nx]!) / h : 0
      let gz = 0
      if (via && via[cell] && nl > 1) {
        const up = l < nl - 1 && reach[k + n], dn = l > 0 && reach[k - n]
        gz = up && dn ? (lg[k + n]! - lg[k - n]!) / (2 * viaLen) : up ? (lg[k + n]! - lu) / viaLen : dn ? (lu - lg[k - n]!) / viaLen : 0
      }
      const ck = c ? c[k]! : 1
      const mx = gx / ck, my = gy / ck
      const norm = Math.hypot(mx, my, gz)
      if (norm === 0) continue
      Xx[k] = -mx / norm; Xy[k] = -my / norm
      Gx[k] = ck * Xx[k]!; Gy[k] = ck * Xy[k]!; Gz[k] = -gz / norm
    }
    // step 3: right-hand side = -(edge differences of G), solve with the prefactored Laplacian
    x.fill(0)
    for (let k = 0; k < N; k++) {
      if (!reach[k]) continue
      const l = (k / n) | 0, cell = k - l * n, i = cell % nx, j = (cell / nx) | 0
      let bb = 0
      if (i > 0 && reach[k - 1]) bb += wP * h * (Gx[k]! + Gx[k - 1]!) / 2
      if (i < nx - 1 && reach[k + 1]) bb -= wP * h * (Gx[k]! + Gx[k + 1]!) / 2
      if (j > 0 && reach[k - nx]) bb += wP * h * (Gy[k]! + Gy[k - nx]!) / 2
      if (j < ny - 1 && reach[k + nx]) bb -= wP * h * (Gy[k]! + Gy[k + nx]!) / 2
      if (via && via[cell]) {
        if (l > 0 && reach[k - n]) bb += wZ * viaLen * (Gz[k]! + Gz[k - n]!) / 2
        if (l < nl - 1 && reach[k + n]) bb -= wZ * viaLen * (Gz[k]! + Gz[k + n]!) / 2
      }
      x[perm[k]!] = bb
    }
    solve(A3, x)
    const phi = new Float64Array(N)
    let lo = Infinity
    for (let q = 0; q < sources.length; q++) lo = Math.min(lo, x[perm[sources[q]!]!]!)
    for (let k = 0; k < N; k++) phi[k] = reach[k] ? Math.max(0, x[perm[k]!]! - lo) : Infinity
    for (let q = 0; q < sources.length; q++) phi[sources[q]!] = 0
    const div = new Float32Array(N)
    for (let k = 0; k < N; k++) {
      if (!reach[k]) continue
      const cell = k % n, i = cell % nx, j = (cell / nx) | 0
      if (i === 0 || j === 0 || i === nx - 1 || j === ny - 1) continue
      if (!reach[k - 1] || !reach[k + 1] || !reach[k - nx] || !reach[k + nx]) continue
      div[k] = ((Xx[k + 1]! - Xx[k - 1]!) + (Xy[k + nx]! - Xy[k - nx]!)) / (2 * h)
    }
    return { phi, u, div, ms: performance.now() - s0 }
  }
  return { distance, factorMs, bandwidth: b, N }
}

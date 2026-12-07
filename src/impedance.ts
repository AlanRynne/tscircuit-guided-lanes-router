import { GuidedLanesError } from "./errors"
import type { BoardRules } from "./rules"
import { dielectricAround, stackupCopper, type DielectricSide, type Stackup } from "./stackup"

/**
 * Trace geometry for an impedance target, from the board's stackup.
 *
 * Closed-form, quasi-static formulas (no frequency dispersion, no conductor loss), all from Wadell,
 * "Transmission Line Design Handbook" (1991) and IPC-2141A (2004):
 *
 * - Microstrip (an outer layer, nothing above it): Hammerstad and Jensen (1980), with their strip-thickness
 *   correction. Z0 within 0.03 % and εeff within 0.2 % of field solutions for 0.01 ≤ w/h ≤ 100, εr < 128
 *   (zero thickness); within about 1 % with copper thickness. Stated accuracy: 1 %.
 * - Embedded microstrip (an outer layer under soldermask the stackup gives a thickness and Dk for):
 *   Hammerstad–Jensen for the uncoated line, then εeff moves toward the coated value as
 *   1 − exp(−1.55·c/h) (IPC-2141A's embedded-microstrip factor, c the coating thickness). Stated accuracy: 5 %.
 * - Stripline (an inner layer, copper both sides): Wheeler (1978) for a centred strip with thickness
 *   (Wadell 3.5.1.1, within 0.5 % for w'/(b−t) < 10); an off-centre strip is the parallel combination of
 *   the two centred striplines with b = 2h + t on each side (Cohn's offset approximation, IPC-2141A §4.2.3).
 *   Stated accuracy: 1 % centred, 3 % off centre.
 * - Edge-coupled microstrip (pairs): Hammerstad and Jensen's even/odd-mode formulas (1980), within 1 % for
 *   0.1 ≤ w/h ≤ 10, s/h ≥ 0.01 (Steer, "Microwave and RF Design II", §5.6); thickness by the single
 *   line's width correction. Stated accuracy: 2 %.
 * - Edge-coupled stripline (pairs): Cohn's exact zero-thickness even/odd forms (elliptic integrals), scaled by
 *   Wheeler's thickness correction of the single line, combined per side as for an offset strip.
 *   Stated accuracy: 3 % centred, 5 % off centre.
 *
 * Width (and a pair's gap) come from bisection on these: Z falls monotonically as the line widens.
 */

export interface LineGeometry {
  /** Trace width, mm. */
  width: number
  /** Edge-to-edge gap to the pair's other line, mm (pairs). */
  gap?: number
  layer: string
}

export interface ImpedanceInput {
  /** Ω: single-ended Z0 for `single`, differential Zdiff for `differential`. */
  target: number
  kind: "single" | "differential"
  layer: string
  stackup: Stackup
  /** Ω either side of the target that is acceptable. Default 10 % of the target (IPC's usual class). */
  tolerance?: number
  /** A pair's gap, when tscircuit fixes it (`pcbTraceGap`): only the width is solved. */
  gap?: number
  /** A pair without a fixed gap: the gap as a multiple of the width (default 1, s = w). */
  gapRatio?: number
  /** A pair whose centre-to-centre pitch is fixed (a layer change keeps the pitch): gap = pitch − width. */
  pitch?: number
  /** A pair whose width is fixed (the board's minimum, say): only the gap is solved. */
  width?: number
}

export interface ImpedanceResult extends LineGeometry {
  /** Single-ended Z0 at this geometry (a pair: each line's own, uncoupled). */
  z0: number
  /** Differential impedance, 2·Z0,odd (pairs). */
  zdiff?: number
  /** Effective Dk of the mode that carries the signal (odd mode for a pair), for delay. */
  epsEff: number
  model: "microstrip" | "stripline" | "embedded-microstrip"
  /** The formula's stated relative accuracy (0.01 = 1 %). */
  accuracy: number
}

/** η0, free-space wave impedance, Ω. */
const ETA0 = 376.730313668
/** c in mm/ps. */
const C_MM_PER_PS = 0.299792458

// ---------- microstrip (Hammerstad & Jensen 1980) ----------

/** Z0 of a microstrip in air, w/h = u. */
const z01 = (u: number) => {
  const f = 6 + (2 * Math.PI - 6) * Math.exp(-Math.pow(30.666 / u, 0.7528))
  return (ETA0 / (2 * Math.PI)) * Math.log(f / u + Math.sqrt(1 + 4 / (u * u)))
}
const hjA = (u: number) =>
  1 + Math.log((u ** 4 + (u / 52) ** 2) / (u ** 4 + 0.432)) / 49 + Math.log(1 + (u / 18.1) ** 3) / 18.7
const hjB = (er: number) => 0.564 * Math.pow((er - 0.9) / (er + 3), 0.053)
const epsEffMs = (u: number, er: number) => (er + 1) / 2 + ((er - 1) / 2) * Math.pow(1 + 10 / u, -hjA(u) * hjB(er))

/** The thickness-corrected widths u1 (air) and ur (dielectric), normalised to h. */
function msWidths(u: number, tn: number, er: number) {
  if (tn <= 0) return { u1: u, ur: u }
  const coth = (x: number) => 1 / Math.tanh(x)
  const du1 = (tn / Math.PI) * Math.log(1 + (4 * Math.E) / (tn * coth(Math.sqrt(6.517 * u)) ** 2))
  const dur = 0.5 * (1 + 1 / Math.cosh(Math.sqrt(er - 1))) * du1
  return { u1: u + du1, ur: u + dur }
}

/** Microstrip Z0 and εeff, with copper thickness t, on height h of Dk er. */
export function microstrip(w: number, h: number, t: number, er: number): { z0: number; epsEff: number } {
  const { u1, ur } = msWidths(w / h, t / h, er)
  const eR = epsEffMs(ur, er)
  const z0 = z01(ur) / Math.sqrt(eR)
  const epsEff = eR * (z01(u1) / z01(ur)) ** 2
  return { z0, epsEff }
}

/** Edge-coupled microstrip, even and odd modes (Hammerstad & Jensen 1980, as in Steer §5.6). */
export function coupledMicrostrip(w: number, s: number, h: number, t: number, er: number) {
  // Zero-thickness forms; thickness enters below through the single line's correction.
  const u = w / h
  const g = s / h
  const a = hjA(u)
  const b = hjB(er)
  const z0air = z01(u)
  const phi = 0.8645 * Math.pow(u, 0.172)
  const psi = 1 + g / 1.45 + Math.pow(g, 2.09) / 3.95
  const alpha = 0.5 * Math.exp(-g)
  const m = 0.2175 + Math.pow(4.113 + Math.pow(20.36 / g, 6), -0.251) + Math.log(g ** 10 / (1 + (g / 13.8) ** 10)) / 323
  const phiE = phi / (psi * (alpha * Math.pow(u, m) + (1 - alpha) * Math.pow(u, -m)))
  const theta = 1.729 + 1.175 * Math.log(1 + 0.627 / (g + 0.327 * Math.pow(g, 2.17)))
  const beta = 0.2306 + Math.log(g ** 10 / (1 + (g / 3.73) ** 10)) / 301.8 + Math.log(1 + 0.646 * Math.pow(g, 1.175)) / 5.3
  const n = (1 / 17.7 + Math.exp(-6.424 - 0.76 * Math.log(g) - Math.pow(g / 0.23, 5))) * Math.log((10 + 68.3 * g * g) / (1 + 32.5 * Math.pow(g, 3.093)))
  const phiO = phiE - (theta / psi) * Math.exp(beta * Math.pow(u, n) * Math.log(u))
  const mu = g * Math.exp(-g) + (u * (20 + g * g)) / (10 + g * g)
  const Fe = Math.pow(1 + 10 / mu, -a * b)
  const r = 1 + 0.15 * (1 - Math.exp(1 - (er - 1) ** 2 / 8.2) / (1 + Math.pow(g, -6)))
  const fo1 = 1 - Math.exp(-0.179 * Math.pow(g, 0.15) - (0.328 * Math.pow(g, r)) / Math.log(Math.E + (g / 7) ** 2.8))
  const p = Math.exp(-0.745 * Math.pow(g, 0.295)) / Math.cosh(Math.pow(g, 0.68))
  const q = Math.exp(-1.366 - g)
  const fo = fo1 * Math.exp(p * Math.log(u) + q * Math.sin((Math.PI * Math.log(u)) / Math.LN10))
  const Fo = fo * Math.pow(1 + 10 / u, -a * b)
  const epsE = (er + 1) / 2 + ((er - 1) / 2) * Fe
  const epsO = (er + 1) / 2 + ((er - 1) / 2) * Fo
  const zE = z0air / (1 - (z0air * phiE) / ETA0) / Math.sqrt(epsE)
  const zO = z0air / (1 - (z0air * phiO) / ETA0) / Math.sqrt(epsO)
  // Thickness: scale both modes by what thickness does to the single line.
  const k = microstrip(w, h, t, er).z0 / microstrip(w, h, 0, er).z0
  return { zEven: zE * k, zOdd: zO * k, epsEven: epsE, epsOdd: epsO }
}

// ---------- stripline (Wheeler 1978; Cohn) ----------

/** Centred stripline Z0·√εr (Wheeler 1978, Wadell 3.5.1.1): strip w × t between planes b apart. */
function striplineAir(w: number, b: number, t: number): number {
  const x = t / b
  let wEff = w
  if (x > 0) {
    const nexp = 2 / (1 + ((2 / 3) * x) / (1 - x))
    const dw =
      (x / (Math.PI * (1 - x))) *
      (1 - 0.5 * Math.log((x / (2 - x)) ** 2 + Math.pow((0.0796 * x) / (w / b + 1.1 * x), nexp))) *
      (b - t)
    wEff = w + dw
  }
  const m = (b - t) / wEff
  const k = (8 / Math.PI) * m
  return 30 * Math.log(1 + (4 / Math.PI) * m * (k + Math.sqrt(k * k + 6.27)))
}

/** K(k)/K'(k) via the arithmetic-geometric mean: K(k) = π / (2·agm(1, k')). */
const ellipK = (k: number) => {
  let a = 1
  let b = Math.sqrt(1 - k * k)
  for (let i = 0; i < 40 && Math.abs(a - b) > 1e-15; i++) [a, b] = [(a + b) / 2, Math.sqrt(a * b)]
  return Math.PI / (2 * a)
}
const kRatio = (k: number) => ellipK(Math.sqrt(1 - k * k)) / ellipK(k)

/** Cohn's zero-thickness stripline in air: single, even and odd Z0·√εr for strips w, gap s, planes b apart. */
function cohnAir(w: number, s: number, b: number) {
  const tw = Math.tanh((Math.PI * w) / (2 * b))
  const tws = Math.tanh((Math.PI * (w + s)) / (2 * b))
  // Single strip: K(k)/K(k') with k = sech(πw/2b), which is K(k')/K(k) at k = tanh(πw/2b).
  const single = 30 * Math.PI * kRatio(tw)
  return { single, even: 30 * Math.PI * kRatio(tw * tws), odd: 30 * Math.PI * kRatio(tw / tws) }
}

/** Two symmetric halves in parallel (Cohn's offset-strip approximation): 1/Z = (1/Za + 1/Zb)/2. */
const parallel = (a: number, b: number) => (2 * a * b) / (a + b)

/** Stripline (possibly off centre) Z0 and εeff: dielectric h1 above and h2 below the strip of thickness t. */
export function stripline(w: number, h1: number, h2: number, t: number, er: number): { z0: number; epsEff: number } {
  const za = striplineAir(w, 2 * h1 + t, t)
  const zb = striplineAir(w, 2 * h2 + t, t)
  return { z0: parallel(za, zb) / Math.sqrt(er), epsEff: er }
}

/** Edge-coupled stripline (possibly off centre), even and odd modes. */
export function coupledStripline(w: number, s: number, h1: number, h2: number, t: number, er: number) {
  const side = (h: number) => {
    const b = 2 * h + t
    const c = cohnAir(w, s, b)
    const k = striplineAir(w, b, t) / c.single // thickness correction from the single line
    return { even: c.even * k, odd: c.odd * k }
  }
  const a = side(h1)
  const b = side(h2)
  const r = Math.sqrt(er)
  return { zEven: parallel(a.even, b.even) / r, zOdd: parallel(a.odd, b.odd) / r, epsEven: er, epsOdd: er }
}

// ---------- the layer's environment ----------

const noStackup = (layer: string, detail: string): never => {
  throw new GuidedLanesError("NO_STACKUP_FOR_IMPEDANCE", "(impedance)", detail, layer)
}

const dk = (side: DielectricSide, layer: string): number =>
  side.relativePermittivity ??
  noStackup(layer, `the dielectric between ${layer} and ${side.copper} has no Dk (relative_permittivity) in the stackup`)

/** What surrounds a copper layer, as the formulas take it. */
interface Environment {
  model: ImpedanceResult["model"]
  t: number
  /** Microstrip: height and Dk to the plane. */
  h?: number
  er: number
  /** Stripline: heights above and below. */
  h1?: number
  h2?: number
  /** Embedded microstrip: coating thickness and Dk. */
  cover?: { c: number; er: number }
}

function environment(layer: string, s: Stackup): Environment {
  const cu = stackupCopper(s, layer)
  if (!cu) return noStackup(layer, `the stackup has no copper layer ${layer} (it has ${s.copperLayers.join(", ")})`)
  const { above, below } = dielectricAround(s, layer)
  if (above && below) {
    // Thickness-weighted Dk of the two sides: exact for equal Dk, a fair mean otherwise.
    const er = (dk(above, layer) * above.height + dk(below, layer) * below.height) / (above.height + below.height)
    return { model: "stripline", t: cu.thickness, er, h1: above.height, h2: below.height }
  }
  const side = (above ?? below)!
  if (!side) return noStackup(layer, `${layer} has no dielectric to a neighbouring copper layer (a one-layer board)`)
  const mask = s.soldermask.find((m) => m.side === (above ? "bottom" : "top"))
  const cover =
    mask?.thickness !== undefined && mask.relativePermittivity !== undefined ? { c: mask.thickness, er: mask.relativePermittivity } : undefined
  return { model: cover ? "embedded-microstrip" : "microstrip", t: cu.thickness, er: dk(side, layer), h: side.height, ...(cover ? { cover } : {}) }
}

/** εeff of a coated microstrip: toward the value with the coating's Dk in place of air, by 1 − exp(−1.55·c/h). */
function coated(epsEff: number, u: number, env: Environment): number {
  if (!env.cover) return epsEff
  const { c, er: ec } = env.cover
  // H–J's εeff with the coating as the upper medium: (εr + εc)/2 + (εr − εc)/2 · F.
  const F = Math.pow(1 + 10 / u, -hjA(u) * hjB(env.er))
  const full = (env.er + ec) / 2 + ((env.er - ec) / 2) * F
  return epsEff + (full - epsEff) * (1 - Math.exp((-1.55 * c) / env.h!))
}

/** Z0 / εeff of a single line on a layer. */
function single(w: number, env: Environment) {
  if (env.model === "stripline") return stripline(w, env.h1!, env.h2!, env.t, env.er)
  const ms = microstrip(w, env.h!, env.t, env.er)
  if (!env.cover) return ms
  const e = coated(ms.epsEff, w / env.h!, env)
  return { z0: ms.z0 * Math.sqrt(ms.epsEff / e), epsEff: e }
}

/** Zdiff / odd-mode εeff of a pair on a layer. */
function pair(w: number, s: number, env: Environment) {
  if (env.model === "stripline") {
    const c = coupledStripline(w, s, env.h1!, env.h2!, env.t, env.er)
    return { zdiff: 2 * c.zOdd, epsEff: c.epsOdd }
  }
  const c = coupledMicrostrip(w, s, env.h!, env.t, env.er)
  if (!env.cover) return { zdiff: 2 * c.zOdd, epsEff: c.epsOdd }
  const e = coated(c.epsOdd, w / env.h!, env)
  return { zdiff: 2 * c.zOdd * Math.sqrt(c.epsOdd / e), epsEff: e }
}

const ACCURACY = {
  microstrip: { single: 0.01, differential: 0.02 },
  "embedded-microstrip": { single: 0.05, differential: 0.05 },
  stripline: { single: 0.01, differential: 0.03 },
} as const
const offCentre = (env: Environment) => env.model === "stripline" && Math.abs(env.h1! - env.h2!) > 0.02 * (env.h1! + env.h2!)

/** The stated accuracy of the formula used for a line on this layer. */
function accuracyOf(env: Environment, kind: ImpedanceInput["kind"]): number {
  if (offCentre(env)) return kind === "single" ? 0.03 : 0.05
  return ACCURACY[env.model][kind]
}

/** Smallest w in [lo, hi] where f(w) ≤ target, for f falling in w. */
function bisect(f: (w: number) => number, target: number, lo: number, hi: number): number | undefined {
  if (f(lo) < target || f(hi) > target) return undefined
  for (let i = 0; i < 80; i++) {
    const mid = Math.sqrt(lo * hi)
    if (f(mid) > target) lo = mid
    else hi = mid
    if (hi / lo - 1 < 1e-9) break
  }
  return (lo + hi) / 2
}

/** Z0 (single) or Zdiff (pair) at a given geometry: analysis, for checking a width tscircuit fixes. */
export function analyzeImpedance(geometry: LineGeometry & { kind: ImpedanceInput["kind"] }, stackup: Stackup): ImpedanceResult {
  const env = environment(geometry.layer, stackup)
  const z = single(geometry.width, env)
  const base = { layer: geometry.layer, width: geometry.width, z0: z.z0, model: env.model, accuracy: accuracyOf(env, geometry.kind) }
  if (geometry.kind === "single") return { ...base, epsEff: z.epsEff, ...(geometry.gap !== undefined ? { gap: geometry.gap } : {}) }
  if (geometry.gap === undefined) throw new Error("guided-lanes: a differential pair's impedance needs its gap")
  const p = pair(geometry.width, geometry.gap, env)
  return { ...base, gap: geometry.gap, zdiff: p.zdiff, epsEff: p.epsEff }
}

/**
 * The trace width (and a pair's gap) that gives `target` on `layer` of the stackup. A single-ended line
 * solves for width; a pair solves for width at the given gap (tscircuit's `pcbTraceGap`), or with
 * gap = gapRatio·width (never under the board's trace-to-trace clearance). Throws IMPEDANCE_UNREACHABLE when
 * no width in 0.01 … 20 mm gives the target, and NO_STACKUP_FOR_IMPEDANCE when the stackup lacks the layer
 * or a Dk.
 */
export function solveImpedance(input: ImpedanceInput, rules: BoardRules): ImpedanceResult {
  const { target, kind, layer, stackup } = input
  if (!(target > 0)) throw new Error(`guided-lanes: impedance target ${target} must be above zero`)
  const env = environment(layer, stackup)
  const minGap = rules.traceToTrace
  if (kind === "differential" && input.width !== undefined) {
    // Zdiff rises with the gap.
    const w = input.width
    const g = bisect((s) => -pair(w, s, env).zdiff, -target, minGap, 20)
    if (g === undefined)
      throw new GuidedLanesError(
        "IMPEDANCE_UNREACHABLE",
        "(impedance)",
        `${target} Ω differential isn't reachable on ${layer} (${env.model}) with ${w} mm traces: gaps from ${minGap} to 20 mm give ${pair(w, minGap, env).zdiff.toFixed(1)} to ${pair(w, 20, env).zdiff.toFixed(1)} Ω`,
        layer,
      )
    return analyzeImpedance({ kind, layer, width: w, gap: Math.round(g * 1e4) / 1e4 }, stackup)
  }
  const gapAt = (w: number) => (input.pitch !== undefined ? input.pitch - w : input.gap ?? Math.max(minGap, (input.gapRatio ?? 1) * w))
  const f = kind === "single" ? (w: number) => single(w, env).z0 : (w: number) => pair(w, gapAt(w), env).zdiff
  const hi = kind === "differential" && input.pitch !== undefined ? Math.min(20, input.pitch - minGap) : 20
  const w = hi > 0.01 ? bisect(f, target, 0.01, hi) : undefined
  if (w === undefined) {
    const zMax = f(0.01)
    const zMin = f(Math.max(hi, 0.0101))
    throw new GuidedLanesError(
      "IMPEDANCE_UNREACHABLE",
      "(impedance)",
      `${target} Ω ${kind === "single" ? "single-ended" : "differential"} isn't reachable on ${layer} (${env.model}): widths from 0.01 to ${+Math.max(hi, 0.01).toFixed(4)} mm give ${zMin.toFixed(1)} to ${zMax.toFixed(1)} Ω` +
        (input.pitch !== undefined ? ` at a pitch of ${input.pitch} mm` : input.gap !== undefined ? ` at a gap of ${input.gap} mm` : ""),
      layer,
    )
  }
  // Round to 0.1 µm so routed geometry is stable.
  const width = Math.round(w * 1e4) / 1e4
  return analyzeImpedance({ kind, layer, width, ...(kind === "differential" ? { gap: input.pitch !== undefined ? input.pitch - width : Math.round(gapAt(width) * 1e4) / 1e4 } : {}) }, stackup)
}

/** Whether a geometry's impedance meets a target: within tolerance (default 10 %), widened by the formula's accuracy. */
export function meetsTarget(result: ImpedanceResult, target: number, tolerance?: number): boolean {
  const z = result.zdiff ?? result.z0
  return Math.abs(z - target) <= (tolerance ?? 0.1 * target) + result.accuracy * target
}

/**
 * Propagation delay on a layer, ps/mm: √εeff / c. A stripline's εeff is its Dk whatever the width; a
 * microstrip's depends a little on the width, so pass the line's `width` when known (default: the 50 Ω width).
 */
export function delayPerMm(layer: string, stackup: Stackup, width?: number): number {
  const env = environment(layer, stackup)
  const w = width ?? (env.model === "stripline" ? 0.1 : bisect((x) => single(x, env).z0, 50, 0.01, 20) ?? env.h! * 2)
  return Math.sqrt(single(w, env).epsEff) / C_MM_PER_PS
}

/** An impedance target as written ("50ohm", "90Ω", "50±5ohm", "50 ± 10%", 50): Ω and tolerance in Ω. */
export function parseImpedance(v: number | string, what = "impedance"): { target: number; tolerance?: number } {
  if (typeof v === "number") {
    if (!(v > 0)) throw new Error(`guided-lanes: ${what} ${v} must be above zero`)
    return { target: v }
  }
  const m = /^\s*(\d*\.?\d+)\s*(?:(?:±|\+-|\+\/-)\s*(\d*\.?\d+)\s*(%)?)?\s*(?:ohms?|Ω|r)?\s*$/i.exec(v)
  if (!m) throw new Error(`guided-lanes: ${what} "${v}" isn't an impedance; write it as "50ohm", "50Ω" or "50±5ohm"`)
  const target = Number(m[1])
  if (!(target > 0)) throw new Error(`guided-lanes: ${what} "${v}" must be above zero`)
  if (m[2] === undefined) return { target }
  const tol = Number(m[2])
  return { target, tolerance: m[3] ? (tol / 100) * target : tol }
}

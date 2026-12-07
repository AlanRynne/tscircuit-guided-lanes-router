/**
 * Delay-domain matching (Phase 4 R): equal length isn't equal delay once lanes change layer, because a trace
 * on an outer layer (microstrip, part air) is faster than one buried between planes (stripline). A lane's
 * delay is the sum over its segments of length × delayPerMm(layer), plus each via barrel's delay.
 *
 * `delayPerMm` is injected (RouteContext / PipelineOptions). The default, `defaultDelayPerMm`, is the impedance
 * solver's (src/impedance.ts: √εeff / c, a microstrip's εeff at the lane's width on that layer). The
 * width-free `standInDelayPerMm` is kept as a cross-check and for callers without a width:
 *
 * - inner layer (stripline): t = √εr / c, εr the thickness-weighted Dk of the dielectric above and below.
 *   Exact for a homogeneous stripline whatever the width.
 * - outer layer (microstrip): t = √(0.475 εr + 0.67) / c, IPC-2141's width-free propagation delay for
 *   microstrip, εr the Dk under the layer. Within a few percent of the width-dependent εeff for the usual
 *   w/h of 0.5–3 (Hammerstad–Jensen); soldermask is not counted.
 *
 * c is the speed of light: 1 / c = 3.33564 ps/mm.
 */
import { GuidedLanesError } from "./errors"
import { delayPerMm as impedanceDelayPerMm } from "./impedance"
import { dielectricAround, stackupCopper, type Stackup } from "./stackup"

/** ps per mm in vacuum (1 / c). */
export const PS_PER_MM_VACUUM = 3.33564

/** Delay per mm of trace on a copper layer, in ps/mm. Phase 4 O's `delayPerMm` has this shape. */
export type DelayPerMmFn = (layer: string, stackup: Stackup, width?: number) => number

const noDk = (detail: string): never => {
  throw new GuidedLanesError("NO_STACKUP_FOR_DELAY", "(config)", detail)
}

/** The width-free estimate described above. Throws NO_STACKUP_FOR_DELAY when the stackup gives no Dk there. */
export const standInDelayPerMm: DelayPerMmFn = (layer, stackup) => {
  const { above, below } = dielectricAround(stackup, layer)
  const sides = [above, below].filter((s) => s !== undefined)
  if (sides.some((s) => s.relativePermittivity === undefined))
    noDk(`the stackup gives no Dk (relative_permittivity) for the dielectric next to ${layer}, so its delay is unknown`)
  if (sides.length === 2) {
    const h = sides[0]!.height + sides[1]!.height
    const er = (sides[0]!.relativePermittivity! * sides[0]!.height + sides[1]!.relativePermittivity! * sides[1]!.height) / h
    return PS_PER_MM_VACUUM * Math.sqrt(er)
  }
  if (sides.length === 1) return PS_PER_MM_VACUUM * Math.sqrt(0.475 * sides[0]!.relativePermittivity! + 0.67)
  return noDk(`copper ${layer} has no dielectric next to it`)
}

/**
 * The router's default: src/impedance.ts's width-aware `delayPerMm`. A stackup without Dk next to the layer
 * is NO_STACKUP_FOR_DELAY (checked first, so the message names delay, not impedance).
 */
export const defaultDelayPerMm: DelayPerMmFn = (layer, stackup, width) => {
  standInDelayPerMm(layer, stackup)
  return impedanceDelayPerMm(layer, stackup, width)
}

/**
 * Delay of a via barrel between two copper layers (ps): its length (stackup.viaBarrelLength) at the speed
 * of light in the dielectric it passes, √εr / c with εr thickness-weighted over the dielectrics between.
 * A first-order estimate: a via's pad and antipad capacitance add a little more.
 */
export function viaDelay(stackup: Stackup, from: string, to: string): number {
  if (from === to) return 0
  const a = stackupCopper(stackup, from)
  const b = stackupCopper(stackup, to)
  if (!a || !b) throw new Error(`guided-lanes: the stackup has no copper layer ${!a ? from : to} (it has ${stackup.copperLayers.join(", ")})`)
  const [hi, lo] = a.z <= b.z ? [a, b] : [b, a]
  let h = 0
  let weighted = 0
  for (const l of stackup.layers) {
    if (l.type !== "dielectric" || l.z < hi.z || l.z >= lo.z) continue
    if (l.relativePermittivity === undefined) noDk(`the stackup gives no Dk for a dielectric between ${from} and ${to}, so a via's delay is unknown`)
    h += l.thickness
    weighted += l.thickness * l.relativePermittivity!
  }
  const barrel = lo.z + lo.thickness - hi.z
  return barrel * PS_PER_MM_VACUUM * Math.sqrt(h > 0 ? weighted / h : 1)
}

/** A lane's delay (ps): its segments by layer, plus its via barrels. */
export function laneDelay(segs: { length: number; layer: string }[], vias: { from: string; to: string }[], stackup: Stackup, delayPerMm: DelayPerMmFn): number {
  const per = new Map<string, number>()
  const dpm = (layer: string) => per.get(layer) ?? (per.set(layer, delayPerMm(layer, stackup)), per.get(layer)!)
  return segs.reduce((s, x) => s + x.length * dpm(x.layer), 0) + vias.reduce((s, v) => s + viaDelay(stackup, v.from, v.to), 0)
}

/** Parse a time ("5ps", "0.01ns", 5 as ps) into ps. */
export function parseTime(v: number | string, what = "time"): number {
  if (typeof v === "number") return v
  const m = /^\s*(\d*\.?\d+(?:e-?\d+)?)\s*(ps|ns|fs)?\s*$/i.exec(v)
  if (!m) throw new Error(`guided-lanes: can't parse ${what} "${v}" (a time such as "5ps" or "0.01ns")`)
  const k = { ps: 1, ns: 1000, fs: 0.001 }[(m[2] ?? "ps").toLowerCase() as "ps" | "ns" | "fs"]
  return Number(m[1]) * k
}

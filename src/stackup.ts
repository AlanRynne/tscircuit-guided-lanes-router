import { GuidedLanesError } from "./errors"
import { circuitJsonOf } from "./names"
import type { GuidedLanesConfig, Length, SimpleRouteJsonInput } from "./types"
import { parseLength } from "./units"

/**
 * The board's stackup: its layers from top to bottom, with copper and dielectric thicknesses.
 *
 * Zero drift: tscircuit's own stackup comes first. tscircuit writes a `pcb_stackup` into the Circuit JSON
 * when the `<board>` has a `fabricatorPreset` (JLCPCB's stackup for the board's layer count and thickness),
 * or when the board is imported with one. The routing data doesn't carry it, so the router reads it through
 * the config's `circuit`. Only a board tscircuit has no stackup for takes one from the config (`stackup`),
 * in the same shape as Circuit JSON's; a config stackup that differs from tscircuit's is CONFIG_CONFLICT.
 */

/** One layer of a config stackup, top to bottom: Circuit JSON's `pcb_stackup` layer shape. Lengths may carry units ("35um", "1oz" for copper). */
export type StackupLayerInput =
  | {
      layer_type: "copper"
      /** "top", "inner1" … "inner8", "bottom", in order. */
      layer: string | { name: string }
      thickness: Length
      electrical_conductivity_s_per_m?: number
      rms_surface_roughness?: Length
    }
  | {
      layer_type: "dielectric"
      dielectric_type?: "core" | "prepreg"
      material_name?: string
      thickness: Length
      /** Dk. */
      relative_permittivity?: number
      /** Df. */
      loss_tangent?: number
      dielectric_properties_frequency_hz?: number
    }
  | { layer_type: "soldermask"; thickness?: Length; relative_permittivity?: number }

/** A stackup for a board tscircuit has none for. Circuit JSON's `pcb_stackup` shape, without its ids. */
export interface StackupInput {
  /** Top to bottom. Soldermask only at either end; a dielectric between each two copper layers. */
  layers: StackupLayerInput[]
  /** Copper on the walls of plated holes and via barrels. */
  plated_hole_copper_thickness?: Length
}

export interface StackupCopper {
  type: "copper"
  layer: string
  thickness: number
  /** Depth of the layer's top face below the top copper's top face (soldermask excluded), mm. */
  z: number
}
export interface StackupDielectric {
  type: "dielectric"
  thickness: number
  z: number
  /** Dk, when the stackup gives it. */
  relativePermittivity?: number
  /** Df, when the stackup gives it. */
  lossTangent?: number
  material?: string
  construction?: "core" | "prepreg"
}
export interface StackupSoldermask {
  type: "soldermask"
  thickness?: number
  relativePermittivity?: number
  /** Which face it covers. */
  side: "top" | "bottom"
}

/** The stackup the router routes by, in mm. */
export interface Stackup {
  /** "tscircuit": the board's `pcb_stackup`; "config": the guidedLanes() `stackup`. */
  source: "tscircuit" | "config"
  /** Copper and dielectric layers, top to bottom (soldermask in `soldermask`). */
  layers: (StackupCopper | StackupDielectric)[]
  soldermask: StackupSoldermask[]
  /** Copper layer names, top to bottom. */
  copperLayers: string[]
  /** Top copper's top face to bottom copper's bottom face. */
  thickness: number
  platedHoleCopperThickness?: number
  /** The `<board>`'s own thickness and material, when the circuit is known. */
  board?: { thickness?: number; material?: string }
  /** E.g. the layers adding up to much less than the board's thickness. */
  warnings: string[]
}

const COPPER_NAMES = (n: number) => Array.from({ length: n }, (_, i) => (i === 0 ? "top" : i === n - 1 ? "bottom" : `inner${i}`))

/** "1oz" (copper weight, oz/ft²) as a thickness: 1 oz is 0.035 mm, the figure fabricators quote. */
const copperThickness = (v: Length, what: string) => {
  if (typeof v === "string") {
    const m = /^\s*(\d*\.?\d+)\s*oz\s*$/i.exec(v)
    if (m) return Number(m[1]) * 0.035
  }
  return parseLength(v, what)
}

const bad = (detail: string): never => {
  throw new GuidedLanesError("INVALID_STACKUP", "(config)", detail)
}

/** Validate and measure a stackup in Circuit JSON's layer shape. Throws INVALID_STACKUP. */
export function normalizeStackup(input: StackupInput, source: Stackup["source"]): Stackup {
  const where = source === "config" ? "the config stackup" : "tscircuit's pcb_stackup"
  if (!input || !Array.isArray(input.layers) || input.layers.length === 0) bad(`${where} has no layers`)
  const layers: Stackup["layers"] = []
  const soldermask: StackupSoldermask[] = []
  let z = 0
  let sawCopper = false
  input.layers.forEach((l, i) => {
    const at = `${where}, layer ${i + 1}`
    const len = (v: Length | undefined, copper = false): number => {
      if (v === undefined) return bad(`${at} (${l.layer_type}) has no thickness`)
      let n: number
      try {
        n = copper ? copperThickness(v, `${at} thickness`) : parseLength(v, `${at} thickness`)
      } catch (e) {
        return bad((e as Error).message.replace(/^guided-lanes: /, ""))
      }
      if (!(n > 0) || !Number.isFinite(n)) bad(`${at} (${l.layer_type}) has thickness ${v}; it must be above zero`)
      return n
    }
    if (l.layer_type === "soldermask") {
      const side = sawCopper ? "bottom" : "top"
      if (side === "bottom" && input.layers.slice(i + 1).some((r) => r.layer_type !== "soldermask"))
        bad(`${at}: soldermask can only cover the top or the bottom`)
      soldermask.push({
        type: "soldermask",
        side,
        ...(l.thickness !== undefined ? { thickness: len(l.thickness) } : {}),
        ...(l.relative_permittivity !== undefined ? { relativePermittivity: l.relative_permittivity } : {}),
      })
      return
    }
    if (soldermask.some((s) => s.side === "bottom")) bad(`${at}: nothing can come below the bottom soldermask`)
    if (l.layer_type === "copper") {
      const prev = layers[layers.length - 1]
      if (prev?.type === "copper") bad(`${at}: copper ${prev.layer} and the next copper layer need a dielectric between them`)
      const layer = typeof l.layer === "string" ? l.layer : l.layer?.name
      if (typeof layer !== "string") bad(`${at}: a copper layer needs its name ("top", "inner1", …, "bottom")`)
      const t = len(l.thickness, true)
      layers.push({ type: "copper", layer: layer!, thickness: t, z })
      z += t
      sawCopper = true
      return
    }
    if (l.layer_type === "dielectric") {
      if (!sawCopper) bad(`${at}: a dielectric above the top copper isn't part of the board; start with copper (or soldermask)`)
      const t = len(l.thickness)
      if (l.relative_permittivity !== undefined && !(l.relative_permittivity >= 1)) bad(`${at}: relative_permittivity (Dk) ${l.relative_permittivity} must be at least 1`)
      layers.push({
        type: "dielectric",
        thickness: t,
        z,
        ...(l.relative_permittivity !== undefined ? { relativePermittivity: l.relative_permittivity } : {}),
        ...(l.loss_tangent !== undefined ? { lossTangent: l.loss_tangent } : {}),
        ...(l.material_name !== undefined ? { material: l.material_name } : {}),
        ...(l.dielectric_type !== undefined ? { construction: l.dielectric_type } : {}),
      })
      z += t
      return
    }
    bad(`${at}: unknown layer_type "${(l as { layer_type?: string }).layer_type}" (copper, dielectric or soldermask)`)
  })
  if (layers[layers.length - 1]?.type !== "copper") bad(`${where} must end with the bottom copper (then soldermask, if any)`)
  const copperLayers = layers.filter((l): l is StackupCopper => l.type === "copper").map((l) => l.layer)
  const expected = COPPER_NAMES(copperLayers.length)
  if (copperLayers.join() !== expected.join())
    bad(`${where} names its copper ${copperLayers.join(", ")}; top to bottom they must be ${expected.join(", ")}`)
  let plated: number | undefined
  if (input.plated_hole_copper_thickness !== undefined) {
    plated = copperThickness(input.plated_hole_copper_thickness, "plated_hole_copper_thickness")
    if (!(plated > 0)) bad(`${where}: plated_hole_copper_thickness must be above zero`)
  }
  return {
    source,
    layers,
    soldermask,
    copperLayers,
    thickness: z,
    ...(plated !== undefined ? { platedHoleCopperThickness: plated } : {}),
    warnings: [],
  }
}

/** The pcb_board and pcb_stackup of the board this phase routes, from the circuit. */
function fromCircuit(srj: SimpleRouteJsonInput, circuitJson: readonly unknown[]) {
  const all = circuitJson as any[]
  const stackups = all.filter((e) => e?.type === "pcb_stackup")
  const copperCount = (s: any) => (s.layers ?? []).filter((l: any) => l?.layer_type === "copper").length
  // One board per phase in practice; with several, the one whose copper count is the phase's.
  const stackup = stackups.find((s) => copperCount(s) === srj.layerCount) ?? stackups[0]
  const boards = all.filter((e) => e?.type === "pcb_board")
  const board = (stackup && boards.find((b) => b.pcb_board_id === stackup.pcb_board_id)) ?? boards.find((b) => b.num_layers === srj.layerCount) ?? boards[0]
  return { stackup, board }
}

const close = (a: number | undefined, b: number | undefined) => (a === undefined) === (b === undefined) && (a === undefined || Math.abs(a - b!) < 1e-6)

/** Where two stackups differ, in words, or undefined when they are the same. */
function difference(a: Stackup, b: Stackup): string | undefined {
  if (a.layers.length !== b.layers.length) return `${a.layers.length} copper and dielectric layers against ${b.layers.length}`
  for (let i = 0; i < a.layers.length; i++) {
    const x = a.layers[i]!
    const y = b.layers[i]!
    const above = a.layers.slice(0, i).filter((l): l is StackupCopper => l.type === "copper").pop()
    const name = x.type === "copper" ? `copper ${x.layer}` : `the dielectric under ${above?.layer ?? "top"}`
    if (x.type !== y.type) return `layer ${i + 1} is ${x.type} against ${y.type}`
    if (!close(x.thickness, y.thickness)) return `${name} is ${x.thickness} mm thick against ${y.thickness} mm`
    if (x.type === "dielectric" && y.type === "dielectric" && x.relativePermittivity !== undefined && !close(x.relativePermittivity, y.relativePermittivity))
      return `${name} has Dk ${x.relativePermittivity} against ${y.relativePermittivity ?? "none"}`
  }
  return undefined
}

/**
 * The stackup of a routing phase's board: tscircuit's (`pcb_stackup`, found through `config.circuit`),
 * else the config's `stackup`, else none. Throws INVALID_STACKUP for a malformed stackup, and
 * CONFIG_CONFLICT when the config's disagrees with tscircuit's stackup or layer count.
 */
export function resolveStackup(srj: SimpleRouteJsonInput, config: Pick<GuidedLanesConfig, "stackup" | "circuit">): Stackup | undefined {
  const circuit = config.circuit ? fromCircuit(srj, circuitJsonOf(config.circuit)) : undefined
  const theirs = circuit?.stackup ? normalizeStackup(circuit.stackup, "tscircuit") : undefined
  const ours = config.stackup !== undefined ? normalizeStackup(config.stackup, "config") : undefined
  if (ours && ours.copperLayers.length !== srj.layerCount)
    throw new GuidedLanesError(
      "CONFIG_CONFLICT",
      "(config)",
      `the config stackup has ${ours.copperLayers.length} copper layers but the board has ${srj.layerCount} (<board layers>)`,
    )
  if (ours && theirs) {
    const diff = difference(ours, theirs)
    if (diff)
      throw new GuidedLanesError(
        "CONFIG_CONFLICT",
        "(config)",
        `the config stackup differs from tscircuit's pcb_stackup (from the <board fabricatorPreset>): ${diff}; the router only uses tscircuit's`,
      )
  }
  const s = theirs ?? ours
  if (!s) return undefined
  const board = circuit?.board
  if (board) {
    const thickness = typeof board.thickness === "number" ? board.thickness : undefined
    s.board = { ...(thickness !== undefined ? { thickness } : {}), ...(board.material ? { material: board.material } : {}) }
    // A fabricator's layers add up to a little under the finished board (plating and soldermask come on top):
    // JLCPCB's 1.6 mm two-layer board is 1.49 mm of copper and core.
    if (thickness !== undefined && Math.abs(s.thickness - thickness) > 0.15 * thickness)
      s.warnings.push(`the stackup's layers add up to ${+s.thickness.toFixed(4)} mm, but the <board> is ${thickness} mm thick`)
  }
  return s
}

/** A copper layer of the stackup, or undefined when it has none of that name. */
export const stackupCopper = (s: Stackup, layer: string): StackupCopper | undefined =>
  s.layers.find((l): l is StackupCopper => l.type === "copper" && l.layer === layer)

/**
 * Length of a via barrel between two copper layers: from the top face of the upper layer to the bottom
 * face of the lower one. A through via (top to bottom) is `stackup.thickness`.
 */
export function viaBarrelLength(s: Stackup, from: string, to: string): number {
  const a = stackupCopper(s, from)
  const b = stackupCopper(s, to)
  if (!a || !b) throw new Error(`guided-lanes: the stackup has no copper layer ${!a ? from : to} (it has ${s.copperLayers.join(", ")})`)
  const [hi, lo] = a.z <= b.z ? [a, b] : [b, a]
  return lo.z + lo.thickness - hi.z
}

/** The dielectric directly above or below a copper layer, as microstrip and stripline formulas take it. */
export interface DielectricSide {
  /** Distance to the neighbouring copper layer, face to face (mm). */
  height: number
  /** Thickness-weighted Dk of the dielectric between, when every layer of it gives one. */
  relativePermittivity?: number
  /** The neighbouring copper layer. */
  copper: string
}

/**
 * What lies directly above and below a copper layer: the dielectric to its neighbouring copper layers.
 * An outer layer has one side (microstrip); an inner layer has two (stripline).
 */
export function dielectricAround(s: Stackup, layer: string): { above?: DielectricSide; below?: DielectricSide } {
  const i = s.layers.findIndex((l) => l.type === "copper" && l.layer === layer)
  if (i < 0) throw new Error(`guided-lanes: the stackup has no copper layer ${layer} (it has ${s.copperLayers.join(", ")})`)
  const side = (dir: 1 | -1): DielectricSide | undefined => {
    let height = 0
    let weighted = 0
    let allDk = true
    for (let j = i + dir; j >= 0 && j < s.layers.length; j += dir) {
      const l = s.layers[j]!
      if (l.type === "copper")
        return { height, copper: l.layer, ...(allDk && height > 0 ? { relativePermittivity: weighted / height } : {}) }
      height += l.thickness
      if (l.relativePermittivity === undefined) allDk = false
      else weighted += l.relativePermittivity * l.thickness
    }
    return undefined
  }
  const above = side(-1)
  const below = side(1)
  return { ...(above ? { above } : {}), ...(below ? { below } : {}) }
}

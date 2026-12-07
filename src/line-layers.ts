import type { Pt } from "./geometry"
import { along } from "./order"
import { layerChanges, type LayerChange } from "./viarow"
import type { GuidedPt } from "./types"

/**
 * Which copper layer each line of a bundle's tree runs on, at any distance along it: the one place stage 1 asks
 * "what layer is this lane on here" (refactor step C, on the per-line layers from PR 40).
 *
 * The trunk starts on the bundle's layer and changes where its guide does. A branch starts on the layer its first
 * vertex names; if it names none, on the layer its parent runs on where it merges (or the bundle's layer when only
 * later vertices name one). A branch must arrive on its parent's layer where it merges.
 */

/** A layer change on a line, with its distance `s` along that line. */
export type LineChange = LayerChange & { s: number }

/** One line's layers: where it starts, and each change along it in order. */
export interface LineLayer {
  base: string
  ch: LineChange[]
}

export class LineLayers {
  constructor(readonly lines: LineLayer[]) {}

  /** The layer line `ni` (0 = the trunk, i + 1 = branch i) runs on at distance `s` along it; a change counts past its own point. */
  at(ni: number, s: number): string {
    const L = this.lines[ni]!
    return L.ch.reduce((l, c) => (s > c.s + 1e-9 ? c.to : l), L.base)
  }

  /** The layer line `ni` starts on. */
  base(ni: number): string {
    return this.lines[ni]!.base
  }

  /** Every layer change of every line, trunk first, each with its line. */
  changes(): { ni: number; ch: LineChange }[] {
    return this.lines.flatMap((L, ni) => L.ch.map((ch) => ({ ni, ch })))
  }
}

export interface LineLayersInput {
  /** The bundle's layer (the trunk's first). */
  layer: string
  /** Every line: the trunk's centerline first, then each branch as cleaned (its vertices keep the layers they name). */
  nodeLines: Pt[][]
  /** Each line's parent (the line it merges into); unused for the trunk. */
  parentOf: number[]
  /** The trunk's layer changes (on its guide). */
  trunkChanges: LayerChange[]
  /** Each branch as drawn, for the layers its vertices name. */
  rawBranches: GuidedPt[][]
  /** Called when a branch arrives on another layer than its parent runs on where it merges. */
  mismatch: (branch: number, arrives: string, parentLayer: string) => never
}

/** Builds every line's layers, parents before children. */
export function buildLineLayers(input: LineLayersInput): LineLayers {
  const { layer, nodeLines, parentOf, trunkChanges, rawBranches, mismatch } = input
  const lines: LineLayer[] = []
  const result = new LineLayers(lines)
  const build = (ni: number) => {
    if (lines[ni]) return
    if (ni === 0) {
      lines[0] = { base: layer, ch: trunkChanges.map((c) => ({ ...c, s: along(nodeLines[0]!, c.at).s })) }
      return
    }
    const par = parentOf[ni]!
    build(par)
    const bp = nodeLines[ni]!
    const raw = rawBranches[ni - 1]!
    const mergeLayer = result.at(par, along(nodeLines[par]!, bp[bp.length - 1]!).s)
    const named = raw.some((q) => q.layer !== undefined)
    const base = raw[0]!.layer ?? (named ? layer : mergeLayer)
    const lc = layerChanges(bp, base)
    const endL = lc.layers[lc.layers.length - 1]!
    if (endL !== mergeLayer) mismatch(ni - 1, endL, mergeLayer)
    lines[ni] = { base, ch: lc.changes.map((c) => ({ ...c, s: along(bp, c.at).s })) }
  }
  nodeLines.forEach((_, ni) => build(ni))
  return result
}

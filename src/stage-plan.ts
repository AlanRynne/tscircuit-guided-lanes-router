import type { Pt } from "./geometry"
import type { TreePlan } from "./tree"
import type { BundleConfig, SrjPoint } from "./types"

/**
 * What a planner hands stage 1 (refactor step D): the tree to route and how to reach it. A plan travels beside
 * the bundle's config; `stageConfig` is the one place it becomes stage 1's input.
 */
export type StagePlan = TreePlan & {
  /** Guides planner, merged nets: the pads stage 1 sees for each net (its tap pad and end pads). */
  netPoints?: Record<string, SrjPoint[]>
}

/** The tree part of a plan that stage 1 routes. */
export type StageTree = Pick<TreePlan, "path" | "branches" | "tapPoints" | "approach" | "vias">

/**
 * Stage 1's config for a planned tree: the bundle's own, with the plan's trunk, branches, tap points, approach
 * bends and start vias in place of `tree: "auto"`. A plan's vias go in as each line's planned via (stage 1's
 * `plannedVias`), with an empty explicit via list.
 */
export function stageConfig(cfg: BundleConfig, plan: StageTree): BundleConfig {
  return { ...cfg, tree: undefined, ...viaCfg(plan.vias), path: plan.path, branches: plan.branches, tapPoints: plan.tapPoints, approach: plan.approach }
}

const viaCfg = (v?: Record<string, Pt>) => (v ? { vias: [] as Pt[][], plannedVias: v } : {})

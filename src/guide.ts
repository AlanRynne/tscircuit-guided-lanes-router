import type { Pt } from "./geometry"
import type { BundleConfig, BundleInput, BundlePart, GuidedPt } from "./types"

/**
 * The guide a bundle was actually routed on (`report.guide`, `report.guides`), as a config entry to pass back.
 *
 * It starts from the entry as the user wrote it and puts in what the router decided about the geometry: the path
 * stage 1 last routed (relaxed, snapped, shoved off another bundle, planned by `path: "auto"`), a planned tree
 * (`path`, `branches`, `tapPoints`, `approach`, the tap vias by connection), the stretch a planner widened
 * `maxUncoupled` to, and a bus routed in parts (`parts`). Planner switches that are now done (`tree`,
 * `path: "auto"`) are dropped, so passing the guide back routes without planning again; with `relax: false` it
 * routes the same copper.
 *
 * It never holds rules the router read from the board or a `<GuidedBus>` (widths, pitch, clearances, the
 * stackup): those stay where tscircuit has them, so a guide written back into the source adds no drift.
 */

/** Fields the router sets on a bundle for itself; never part of a guide. */
const INTERNAL = ["autoPath", "lines", "part", "guardNetId", "declared", "traceConnection", "pairIndex", "resolvedStackup", "plannedVias", "replay", "savedMiss", "matchWith"] as const

/** Geometry stage 1 routed on, copied from the config it routed from. */
const GEOMETRY = ["path", "layer", "branches", "tapPoints", "approach", "entry", "geometry", "maxUncoupled"] as const

const json = <T>(v: T): T => JSON.parse(JSON.stringify(v))

/** Only x, y and a layer where one is given (a vertex may carry other fields while routing). */
const vertex = (p: GuidedPt): GuidedPt => (p.layer !== undefined ? { x: p.x, y: p.y, layer: p.layer } : { x: p.x, y: p.y })
const pt = (p: Pt): Pt => ({ x: p.x, y: p.y })

/** The entry as the user wrote it: no router-internal fields, no planner switches. */
function userEntry(cfg: BundleConfig): BundleInput {
  const out: Record<string, unknown> = { ...cfg }
  for (const k of INTERNAL) delete out[k]
  // A planned bus keeps its planner switch: the entry as written is `path: "auto"`, so a failed bus loops back to the
  // same plan, and its fixes (split, brief D-011) see that it was planned.
  if (cfg.autoPath && out.path === undefined) out.path = "auto"
  return out as BundleInput
}

/** The geometry a route was made on, as guide fields. */
function geometryOf(used: BundleConfig): Partial<BundleInput> {
  const out: Record<string, unknown> = {}
  for (const k of GEOMETRY) if (used[k] !== undefined) out[k] = used[k]
  if (used.path) out.path = used.path.map(vertex)
  if (used.branches) out.branches = used.branches.map((b) => b.map(vertex))
  if (used.tapPoints) out.tapPoints = Object.fromEntries(Object.entries(used.tapPoints).map(([k, p]) => [k, pt(p)]))
  // A planned tree's tap vias, by connection; a drawn list stays as it was drawn.
  if (used.plannedVias && Object.keys(used.plannedVias).length) out.vias = Object.fromEntries(Object.entries(used.plannedVias).map(([k, p]) => [k, pt(p)]))
  else if (used.vias !== undefined) out.vias = used.vias
  return out as Partial<BundleInput>
}

/**
 * The guide of a bundle routed as one: the entry as written, with the geometry stage 1 routed on. Without a
 * route config (replayed saved routes), the entry as written.
 */
export function guideOf(cfg: BundleConfig, used?: BundleConfig): BundleInput {
  const base = userEntry(cfg)
  if (!used) return json(base)
  const g: Record<string, unknown> = { ...base, ...geometryOf(used) }
  // Planning is done: the tree, `path: "auto"` and its routes are now the geometry above. A merged-nets tree keeps
  // its planner, which joins each net's other pads to the lane (the guides planner takes path and branches as the
  // tree, so the plan comes out the same).
  const tree = typeof cfg.tree === "object" ? cfg.tree : undefined
  if (tree?.mergeNets) {
    for (const k of ["tapPoints", "approach"]) delete g[k]
    if (base.vias === undefined) delete g.vias
    else g.vias = base.vias
  } else delete g.tree
  return json(g as BundleInput)
}

/**
 * The guide of a bus routed in parts (around's fork or split, or `parts` as given): the bus's entry, with each part's
 * connections and the guide it was routed on. A single part carrying every lane (a detour) is just the bus on that
 * guide.
 */
export function partsGuideOf(cfg: BundleConfig, parts: { lines: string[]; used?: BundleConfig; cfg: BundleConfig }[]): BundleInput {
  if (parts.length === 1) return guideOf(cfg, parts[0]!.used ?? parts[0]!.cfg)
  const base: Record<string, unknown> = { ...userEntry(cfg) }
  delete base.path
  delete base.tree
  const out: BundlePart[] = parts.map((p) => {
    const used = p.used ?? p.cfg
    const geo = geometryOf(used)
    return {
      lines: [...p.lines],
      path: (geo.path as GuidedPt[] | undefined) ?? [],
      ...(used.layer !== undefined && used.layer !== cfg.layer ? { layer: used.layer } : {}),
    }
  })
  return json({ ...base, parts: out } as BundleInput)
}

/** Expand a bus given in `parts` into one bundle per part, as around does (src/around.ts). */
export function partsOf(cfg: BundleConfig): BundleConfig[] {
  const { parts, ...bus } = cfg
  return (parts ?? []).map((p, k) => ({
    ...bus,
    lines: [...p.lines],
    path: p.path,
    ...(p.layer !== undefined ? { layer: p.layer } : {}),
    part: String(k + 1),
    around: false,
  }))
}

import * as checks from "@tscircuit/checks"

/**
 * What @tscircuit/checks really enforces on a board: for each rule, the smallest gap (mm) its check lets
 * pass, found by bisection on a two-element circuit carrying the board's own pcb_board record. Measured,
 * not copied from the checks source, so a checks release that changes a default or a key shows up as drift.
 */
export interface DrcThresholds {
  traceToTrace: number
  traceToPad: number
  traceToHole: number
  boardEdge: number
  viaToTrace: number
  viaToPad: number
  viaToVia: number
}

const net = (n: string) => ({ type: "source_net", source_net_id: n, name: n, member_source_group_ids: [] })
const W = 0.2
const trace = (id: string, n: string, y: number, x0 = -2, x1 = 2) => [
  net(n),
  { type: "source_trace", source_trace_id: `st_${id}`, connected_source_port_ids: [], connected_source_net_ids: [n] },
  {
    type: "pcb_trace",
    pcb_trace_id: id,
    source_trace_id: `st_${id}`,
    route: [
      { route_type: "wire", x: x0, y, width: W, layer: "top" },
      { route_type: "wire", x: x1, y, width: W, layer: "top" },
    ],
  },
]
/** A 1 mm square pad centred at (0, y). */
const pad = (y: number) => [
  { type: "source_port", source_port_id: "sp", name: "p", source_component_id: "sc" },
  { type: "pcb_port", pcb_port_id: "pp", source_port_id: "sp", x: 0, y, layers: ["top"] },
  { type: "pcb_smtpad", pcb_smtpad_id: "pad", pcb_port_id: "pp", shape: "rect", x: 0, y, width: 1, height: 1, layer: "top" },
]
/** A 1 mm non-plated hole centred at (0, y). */
const hole = (y: number) => [{ type: "pcb_hole", pcb_hole_id: "h", hole_shape: "circle", hole_diameter: 1, x: 0, y }]
/** A 0.6 / 0.3 mm via. */
const via = (id: string, x: number, y: number) => ({ type: "pcb_via", pcb_via_id: id, x, y, outer_diameter: 0.6, hole_diameter: 0.3, layers: ["top", "bottom"] })

/** The smallest gap in [0, 4] mm that `flags` doesn't flag. */
const threshold = (flags: (gap: number) => boolean) => {
  let lo = 0
  let hi = 4
  if (flags(hi)) return Infinity
  for (let i = 0; i < 30; i++) {
    const m = (lo + hi) / 2
    if (flags(m)) lo = m
    else hi = m
  }
  return hi
}

const cache = new Map<string, DrcThresholds>()

/** The DRC's thresholds for `board` (a pcb_board record); its outline is replaced by a 100 mm square around the origin. */
export function drcThresholds(board: Record<string, unknown>): DrcThresholds {
  const b = { ...board, center: { x: 0, y: 0 }, width: 100, height: 100, outline: undefined }
  const key = JSON.stringify(Object.entries(b).filter(([k]) => k.startsWith("min_")).sort())
  const hit = cache.get(key)
  if (hit) return hit
  const run = (f: (cj: any[]) => unknown[], elements: unknown[]) => f([b, ...elements]).length > 0
  const edgeY = 50
  const t: DrcThresholds = {
    traceToTrace: threshold((g) => run(checks.checkEachPcbTraceNonOverlapping as any, [...trace("a", "n1", 0), ...trace("b", "n2", W + g)])),
    traceToPad: threshold((g) => run(checks.checkPadTraceClearance as any, [...trace("a", "n1", 0), ...pad(W / 2 + 0.5 + g)])),
    traceToHole: threshold((g) => run(checks.checkHoleTraceClearance as any, [...trace("a", "n1", 0), ...hole(W / 2 + 0.5 + g)])),
    boardEdge: threshold((g) => run(checks.checkPcbTracesOutOfBoard as any, [...trace("a", "n1", edgeY - W / 2 - g)])),
    viaToTrace: threshold((g) => run(checks.checkViaTraceClearance as any, [...trace("a", "n1", 0), via("v", 0, W / 2 + 0.3 + g)])),
    viaToPad: threshold((g) => run(checks.checkViaPadClearance as any, [...pad(0), via("v", 0, 0.5 + 0.3 + g)])),
    viaToVia: threshold((g) => run(checks.checkDifferentNetViaSpacing as any, [via("v1", 0, 0), via("v2", 0.6 + g, 0)])),
  }
  cache.set(key, t)
  return t
}

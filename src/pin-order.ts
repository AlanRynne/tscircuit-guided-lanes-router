import type { ReactElement } from "react"
import { CAPTURE, type CaptureHook } from "./capture"
import { bundleLabel } from "./bundle"
import { planBundle } from "./router"
import type { BundleConfig, BundleInput, GuidedLanesConfig, SimpleRouteJsonInput } from "./types"
import { bundleFromInput } from "./bundle"
import { applyDeclarations } from "./declared"
import type { Declarations } from "./wrapper"

export interface PinOrderSuggestion {
  /** The trace names in the order to wire them to the far-end pins, `wiring[i].pin` first to last. */
  order: string[]
  /** Pin by pin, far-end pins in natural order (J1.pin1, J1.pin2, ...): the trace to wire to each. */
  wiring: { pin: string; connection: string }[]
}

// Kept out of the bundler's reach: @tscircuit/core is a peer dependency, loaded only when this runs.
const CORE = "@tscircuit/core"

/**
 * For pins that really are free (an MCU's GPIOs, a header you haven't wired yet): which trace to wire to
 * which far-end pin so the bundle gets its cheapest tree. Renders `board` once with tscircuit, with nothing
 * routed in the bundle's phase, and plans the bundle with `pins: "free"`.
 *
 * `board` is the board as you'd render it, with its `guidedLanes()` phase. `bundle` picks the bundle: its
 * bus (or pair) name, or a config to plan with instead of the board's. Default: the first `tree` bundle.
 * The board can be wired in any order; wire it as `wiring` says, then route it to check.
 */
export async function suggestPinOrder(
  board: ReactElement,
  bundle?: string | BundleConfig | BundleInput,
): Promise<PinOrderSuggestion> {
  let found: { srj: SimpleRouteJsonInput; cfg: BundleConfig; index: number; declarations?: Declarations } | undefined
  const asked = typeof bundle === "object" ? bundleFromInput(bundle) : bundle
  const pick = (config: GuidedLanesConfig) => {
    const raw = config.bundles ?? []
    const bundles = raw.map(bundleFromInput)
    const match = (b: BundleConfig, i: number) =>
      bundle === undefined ? !!b.tree : typeof bundle === "string" ? bundleLabel(b, i) === bundle || b.pair === bundle : raw[i] === bundle || (bundle.bus !== undefined && b.bus === bundle.bus) || (bundle.pair !== undefined && b.pair === bundle.pair)
    const index = bundles.findIndex(match)
    return index >= 0 ? { cfg: asked && typeof asked === "object" ? asked : bundles[index]!, index } : undefined
  }
  const hook: CaptureHook = (srj, config, declarations) => {
    if (found) return false
    const hit = pick(config)
    if (!hit) return false
    found = { srj, ...hit, declarations }
    return true
  }

  const { RootCircuit } = (await import(/* @vite-ignore */ CORE)) as {
    RootCircuit: new () => { schematicDisabled: boolean; add(el: ReactElement): void; renderUntilSettled(): Promise<void>; getCircuitJson(): unknown[] }
  }
  const g = globalThis as { [CAPTURE]?: CaptureHook }
  const before = g[CAPTURE]
  g[CAPTURE] = hook
  let cj: any[]
  try {
    const circuit = new RootCircuit()
    // The schematic has no effect on the PCB and is most of the render on some boards (CROSS-2L: 26 of 27 s).
    circuit.schematicDisabled = true
    circuit.add(board)
    await circuit.renderUntilSettled()
    cj = circuit.getCircuitJson() as any[]
  } finally {
    g[CAPTURE] = before
  }
  if (!found)
    throw new Error(
      `suggestPinOrder: no guidedLanes() phase on the board holds ${typeof bundle === "string" ? `bundle "${bundle}"` : asked && typeof asked === "object" ? `bundle "${bundleLabel(asked, 0)}"` : "a bundle with a tree"}`,
    )
  const { srj, index, declarations } = found
  // What the board's <GuidedBus>/<GuidedPair> declared for the bundle (its pitch, say).
  const cfg = applyDeclarations(srj, { bundles: [found.cfg] }, declarations)[0]!
  if (!cfg.path?.length) throw new Error(`suggestPinOrder: bundle "${bundleLabel(cfg, index)}" needs a path (its last point is the far end)`)

  const plan = planBundle(srj, { ...cfg, tree: { ...(typeof cfg.tree === "object" ? cfg.tree : {}), pins: "free" } }, index)
  const byId = (type: string, key: string) => new Map(cj.filter((e) => e.type === type).map((e) => [e[key], e]))
  const traces = byId("source_trace", "source_trace_id")
  const pcbPorts = byId("pcb_port", "pcb_port_id")
  const sourcePorts = byId("source_port", "source_port_id")
  const components = byId("source_component", "source_component_id")
  const end = cfg.path[cfg.path.length - 1]!
  // A connection's far-end pin: its pad nearest the bundle's end.
  const endPin = (conn: string) => {
    const pts = srj.connections.find((x) => x.name === conn)!.pointsToConnect
    const near = pts.reduce((m, q) => (Math.hypot(q.x - end.x, q.y - end.y) < Math.hypot(m.x - end.x, m.y - end.y) ? q : m))
    const sp = sourcePorts.get(pcbPorts.get(near.pcb_port_id)?.source_port_id)
    return sp ? `${components.get(sp.source_component_id)?.name ?? "?"}.${sp.name}` : (near.pcb_port_id ?? `${near.x},${near.y}`)
  }
  const traceName = (conn: string) => traces.get(conn)?.name ?? traces.get(conn)?.display_name ?? conn
  // Line plan.order[i] lands on the pad plan.slots[i] is wired to now.
  const wiring = plan.order
    .map((conn, i) => ({ pin: endPin(plan.slots![i]!), connection: traceName(conn) }))
    .sort((a, b) => a.pin.localeCompare(b.pin, undefined, { numeric: true }))
  return { order: wiring.map((w) => w.connection), wiring }
}

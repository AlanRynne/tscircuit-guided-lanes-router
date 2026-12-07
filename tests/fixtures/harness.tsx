import { RootCircuit } from "@tscircuit/core"
import { runAllRoutingChecks } from "@tscircuit/checks"
import type { ReactElement } from "react"
import { guidedLanes } from "../../src"
import type { BundleConfig, GuidedLanesAlgorithm, GuidedLanesConfig, GuidedLanesReport, SimpleRouteJsonInput } from "../../src"

export interface RenderResult {
  circuitJson: any[]
  report?: GuidedLanesReport
  /** Error elements core recorded (routing errors included). */
  errors: any[]
  traces: any[]
  drc: any[]
  /** The routing data tscircuit handed the lanes phase. */
  srj?: SimpleRouteJsonInput
}

/** Render a board whose phase 1 is routed by guided-lanes, then run tscircuit's routing DRC. */
export async function renderWithLanes(
  board: (lanesPhase: ReactElement, phase?: GuidedLanesAlgorithm) => ReactElement,
  bundles: BundleConfig[],
  options: Omit<GuidedLanesConfig, "bundles"> = {},
  /** passCircuit: hand the router the circuit (`config.circuit`), so a bundle can name a `<trace name>`. */
  how: { passCircuit?: boolean } = {},
): Promise<RenderResult> {
  let report: GuidedLanesReport | undefined
  let srj: SimpleRouteJsonInput | undefined
  const c = new RootCircuit()
  const lanes = guidedLanes({ ...options, ...(how.passCircuit ? { circuit: c } : {}), bundles, onReport: (r) => (report = r) })
  const algorithmFn = (s: any) => ((srj = s), lanes(s))
  const phase = <autoroutingphase name="lanes" phaseIndex={1} algorithmFn={algorithmFn} />
  c.add(board(phase, lanes))
  await c.renderUntilSettled()
  const circuitJson = c.getCircuitJson() as any[]
  const drc = await runAllRoutingChecks(circuitJson as any)
  return {
    circuitJson,
    report,
    errors: circuitJson.filter((e) => String(e.type).endsWith("_error")),
    traces: circuitJson.filter((e) => e.type === "pcb_trace"),
    drc,
    srj,
  }
}

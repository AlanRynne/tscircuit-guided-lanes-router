import { RootCircuit } from "@tscircuit/core"
import { runAllRoutingChecks } from "@tscircuit/checks"
import type { ReactElement } from "react"
import { guidedLanes } from "../../src"
import type { BundleConfig, GuidedLanesReport } from "../../src"

export interface RenderResult {
  circuitJson: any[]
  report?: GuidedLanesReport
  /** Error elements core recorded (routing errors included). */
  errors: any[]
  traces: any[]
  drc: any[]
}

/** Render a board whose phase 1 is routed by guided-lanes, then run tscircuit's routing DRC. */
export async function renderWithLanes(
  board: (lanesPhase: ReactElement) => ReactElement,
  bundles: BundleConfig[],
): Promise<RenderResult> {
  let report: GuidedLanesReport | undefined
  const algorithmFn = guidedLanes({ bundles, onReport: (r) => (report = r) })
  const phase = <autoroutingphase name="lanes" phaseIndex={1} algorithmFn={algorithmFn} />
  const c = new RootCircuit()
  c.add(board(phase))
  await c.renderUntilSettled()
  const circuitJson = c.getCircuitJson() as any[]
  const drc = await runAllRoutingChecks(circuitJson as any)
  return {
    circuitJson,
    report,
    errors: circuitJson.filter((e) => String(e.type).endsWith("_error")),
    traces: circuitJson.filter((e) => e.type === "pcb_trace"),
    drc,
  }
}

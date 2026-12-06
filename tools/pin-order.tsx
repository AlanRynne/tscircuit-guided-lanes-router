import { RootCircuit } from "@tscircuit/core"
import type { ReactElement } from "react"
import { noRouting } from "../examples/lib"
import { planBundle, type BundleConfig } from "../src"

export interface PinSuggestion {
  /** The trace's name (or its display name when it has none). */
  trace: string
  /** The end pin to wire it to, e.g. "U1.pin5". */
  pin: string
}

/**
 * For pins that really are free (an MCU's GPIOs): plan the bundle's tree without holding it to the
 * current wiring, and say which end pin each trace should go to so the board gets that cheapest tree.
 * Renders the board once with nothing routed, so it costs about one render.
 */
export async function suggestPinOrder(
  board: (phase: ReactElement) => ReactElement,
  bundle: BundleConfig,
  phaseIndex = 1,
): Promise<PinSuggestion[]> {
  let srj: any
  const capture = async (input: any) => {
    srj ??= input
    return noRouting(input)
  }
  const c = new RootCircuit()
  c.add(board(<autoroutingphase name="pin-order" phaseIndex={phaseIndex} algorithmFn={capture} />))
  await c.renderUntilSettled()
  if (!srj) throw new Error(`phase ${phaseIndex} routed nothing: is the bundle in it?`)
  const cj = c.getCircuitJson() as any[]
  const byId = (type: string, key: string) => new Map(cj.filter((e) => e.type === type).map((e) => [e[key], e]))
  const traces = byId("source_trace", "source_trace_id")
  const pcbPorts = byId("pcb_port", "pcb_port_id")
  const sourcePorts = byId("source_port", "source_port_id")
  const components = byId("source_component", "source_component_id")

  const plan = planBundle(srj, { ...bundle, tree: { ...(typeof bundle.tree === "object" ? bundle.tree : {}), pins: "free" } })
  const end = bundle.path![bundle.path!.length - 1]!
  const endPin = (conn: string) => {
    const pts = srj.connections.find((x: any) => x.name === conn).pointsToConnect as any[]
    const near = pts.reduce((m, q) => (Math.hypot(q.x - end.x, q.y - end.y) < Math.hypot(m.x - end.x, m.y - end.y) ? q : m))
    const sp = sourcePorts.get(pcbPorts.get(near.pcb_port_id)?.source_port_id)
    return `${components.get(sp?.source_component_id)?.name ?? "?"}.${sp?.name ?? near.pcb_port_id}`
  }
  const traceName = (conn: string) => {
    const t = traces.get(conn)
    return t?.name ?? t?.display_name ?? conn
  }
  return plan.order.map((conn, i) => ({ trace: traceName(conn), pin: endPin(plan.slots![i]!) }))
}

if (import.meta.main) {
  const { allFixtures } = await import("../examples/fixtures")
  const id = process.argv[2]
  const f = allFixtures.find((x) => x.id === id)
  const bundle = f?.bundles.find((b) => b.tree)
  if (!f || !bundle) {
    console.error(`usage: bun run pin-order <fixture id>; fixtures with tree: "auto": ${allFixtures.filter((x) => x.bundles.some((b) => b.tree)).map((x) => x.id).join(", ")}`)
    process.exit(1)
  }
  for (const s of await suggestPinOrder(f.board, bundle)) console.log(`${s.pin.padEnd(10)} ${s.trace}`)
}

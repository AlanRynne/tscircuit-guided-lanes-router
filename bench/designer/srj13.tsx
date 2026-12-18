/**
 * srj13 boards (tscircuit/dataset-srj13, MIT) staged for the designer benchmark.
 *
 * The dataset renders each board from a placement JSON with every trace left to the autorouter. Here the same
 * parts and traces are built into a board where chosen buses go to our phase as tscircuit `<bus>`es, and
 * everything else is left to the default autorouter (`routeRemaining`), as a designer would stage it.
 */
import type { ReactElement } from "react"
import { stageBoard, type StagedBus } from "./stage"
import type { GuidedLanesAlgorithm } from "../../src"
import { join } from "node:path"
import { DATA } from "./fetch"

const DIR = join(DATA, "srj13")

export interface PlacementTrace {
  from: string
  to: string
}

export interface Placement {
  id: string
  board: { width: number; height: number }
  components: any[]
  traces: PlacementTrace[]
}

/** A bus on an srj13 board: every two-pin trace between two parts (optionally only some of `a`'s pins). */
export interface Srj13Bus {
  name: string
  /** The two parts, by reference designator. */
  a: string
  b: string
  /** Only these pins of `a` (by name, as in the trace selector), when the pair has more lines than the bus. */
  pins?: string[]
  /** Bus trace width and spacing (tscircuit `<bus>` props); left unset, the board's own. */
  pcbTraceWidth?: string
  pcbTraceSpacing?: string
}

export const loadPlacement = async (id: string): Promise<Placement> =>
  (await import(join(DIR, "dataset/placements", `${id}.placement.json`))).default

const partOf = (sel: string) => /^\.([^ ]+) > \./.exec(sel)?.[1]
const pinOf = (sel: string) => /> \.(.+)$/.exec(sel)?.[1]

/**
 * The bus's lines, in pin order of `a`: traces between `a` and `b` whose two ends take part in no other trace
 * (a pin that also goes to a decoupling cap or a net is a multi-drop net, not a bus line).
 */
export function busLines(p: Placement, bus: Srj13Bus): PlacementTrace[] {
  const uses = new Map<string, number>()
  for (const t of p.traces) for (const s of [t.from, t.to]) uses.set(s, (uses.get(s) ?? 0) + 1)
  const out: PlacementTrace[] = []
  for (const t of p.traces) {
    const [fa, ta] = [partOf(t.from), partOf(t.to)]
    const ab = fa === bus.a && ta === bus.b ? t : fa === bus.b && ta === bus.a ? { from: t.to, to: t.from } : undefined
    if (!ab || uses.get(t.from)! > 1 || uses.get(t.to)! > 1) continue
    if (bus.pins && !bus.pins.includes(pinOf(ab.from)!)) continue
    out.push(ab)
  }
  const num = (s: string) => Number(/(\d+)$/.exec(pinOf(s) ?? "")?.[1] ?? 0)
  return out.sort((x, y) => num(x.from) - num(y.from))
}

/** The board as the dataset draws it: every trace for the autorouter, routing off until staged. */
export async function srj13Element(id: string): Promise<ReactElement> {
  const p = await loadPlacement(id)
  const { renderComponent } = await import(join(DIR, "src/renderDatasetCircuit.tsx"))
  return (
    <board width={`${p.board.width}mm`} height={`${p.board.height}mm`} routingDisabled>
      {p.components.map(renderComponent)}
      {/* maxLength: core 0.0.2536 gives a decoupling cap's traces a 1 mm limit, which the dataset's placements
          break, and then skips autorouting the whole board. The benchmark isn't about decoupling. */}
      {p.traces.map((t, k) => (
        <trace key={k} from={t.from} to={t.to} maxLength="1000mm" />
      ))}
    </board>
  )
}

/** srj13 buses as staged buses (their lines picked by `busLines`). */
export async function srj13Buses(id: string, buses: Srj13Bus[]): Promise<StagedBus[]> {
  const p = await loadPlacement(id)
  return buses.map((b) => ({ name: b.name, lines: busLines(p, b), pcbTraceWidth: b.pcbTraceWidth, pcbTraceSpacing: b.pcbTraceSpacing }))
}

/** Staged srj13 board (see stageBoard). */
export async function srj13Board(
  id: string,
  buses: Srj13Bus[],
  phase?: ReactElement,
  routeRest: boolean | "near" = true,
  guided?: GuidedLanesAlgorithm,
): Promise<ReactElement> {
  // "near": the hand-off on a part of the board: besides the buses, only the traces on the buses' own parts.
  const parts = new Set(buses.flatMap((b) => [b.a, b.b]))
  const rest = routeRest === "near" ? (f: string, t: string) => parts.has(partOf(f)!) || parts.has(partOf(t)!) : routeRest
  return stageBoard(await srj13Element(id), await srj13Buses(id, buses), phase, rest, guided)
}

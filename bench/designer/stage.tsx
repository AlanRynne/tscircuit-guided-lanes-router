/**
 * Stage a dataset board (a tscircuit `<board>` element as the dataset wrote it) for the designer benchmark:
 * routing on, the chosen traces named and tagged with our phase, grouped in a `<bus>`, and the rest either left to
 * the default autorouter or left unrouted.
 */
import { Children, cloneElement, isValidElement, type ReactElement } from "react"
import { GuidedBus, type GuidedLanesAlgorithm } from "../../src"

export interface StagedBus {
  name: string
  /** The bus's traces, as `from`/`to` selectors (either order), in lane order. */
  lines: { from: string; to: string }[]
  pcbTraceWidth?: string
  pcbTraceSpacing?: string
}

export const lineName = (bus: string, i: number) => `${bus}_${i + 1}`

/** Every `<trace>` in a board element, in order. */
export function tracesOf(board: ReactElement): { from: string; to: string }[] {
  const out: { from: string; to: string }[] = []
  const walk = (el: any) =>
    Children.forEach(el?.props?.children, (c: any) => {
      if (!isValidElement(c)) return
      if ((c as any).type === "trace") out.push({ from: (c.props as any).from, to: (c.props as any).to })
      else walk(c)
    })
  walk(board)
  return out
}

/**
 * The staged board. `phase` (our `<autoroutingphase>`, or one with no algorithmFn for the default router on the
 * same buses) is added as the board's first child. `routeRest: false` leaves every other trace unrouted; a function keeps the traces it accepts.
 */
export function stageBoard(
  board: ReactElement,
  buses: StagedBus[],
  phase: ReactElement | undefined,
  routeRest: boolean | ((from: string, to: string) => boolean),
  /** Our phase, when it routes the buses: each bus is a <GuidedBus> so its spacing reaches the phase. */
  guided?: GuidedLanesAlgorithm,
): ReactElement {
  // LATER_BUSLANES=A,B: these buses go to a second phase run by tscircuit's bus-lanes solver (after ours), the way a
  // designer would hand buses our router can't place to the bus solver before any autorouter.
  const later = new Set(process.env.LATER_BUSLANES?.split(",") ?? [])
  const phaseOf = (bus: string) => (later.has(bus) ? 2 : 1)
  const staged = new Map<string, [string, number]>()
  for (const b of buses)
    b.lines.forEach((t, i) => {
      staged.set(`${t.from}|${t.to}`, [lineName(b.name, i), phaseOf(b.name)])
      staged.set(`${t.to}|${t.from}`, [lineName(b.name, i), phaseOf(b.name)])
    })
  let k = 0
  const mapChildren = (children: any): any =>
    Children.map(children, (c: any) => {
      if (!isValidElement(c)) return c
      const p: any = c.props
      if ((c as any).type === "trace") {
        const hit = staged.get(`${p.from}|${p.to}`)
        if (hit) return cloneElement(c as any, { key: `t${k++}`, name: hit[0], routingPhaseIndex: hit[1] } as any)
        return routeRest === true || (typeof routeRest === "function" && routeRest(p.from, p.to)) || process.env.KEEP_REST ? c : null
      }
      return p?.children ? cloneElement(c as any, {}, mapChildren(p.children)) : c
    })
  const props: any = board.props
  const rest = mapChildren(props.children)
  return cloneElement(
    board as any,
    { routingDisabled: false, routeRemaining: routeRest ? true : undefined } as any,
    phase,
    later.size ? <autoroutingphase key="buslanes-later" name="buslanes" phaseIndex={2} autorouter="bus-lanes" /> : null,
    rest,
    ...buses.map((b) => {
      const props: any = {
        key: `bus-${b.name}`,
        name: b.name,
        routingPhaseIndex: phaseOf(b.name),
        ...(b.pcbTraceWidth ? { pcbTraceWidth: b.pcbTraceWidth } : {}),
        ...(b.pcbTraceSpacing ? { pcbTraceSpacing: b.pcbTraceSpacing } : {}),
        connections: b.lines.map((_, i) => lineName(b.name, i)),
      }
      return guided && !later.has(b.name) ? <GuidedBus {...props} phase={guided} /> : <bus {...props} />
    }),
  )
}

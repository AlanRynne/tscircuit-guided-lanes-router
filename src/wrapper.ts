import { createElement } from "react"
import type { BusProps, DifferentialPairProps } from "@tscircuit/props"
import type { DeclaredRules } from "./types"

/**
 * `<GuidedBus>` and `<GuidedPair>`: tscircuit's own `<bus>` and `<differentialpair>`, rendered with every
 * prop as given, which also hand the props tscircuit doesn't send to a routing phase (lane pitch, spacing
 * to other signals, impedance targets) to the guidedLanes() phase they name. Each value is written once,
 * and the board, its DRC and the router read the same one.
 */

export const DECLARATIONS = Symbol.for("guided-lanes.declarations")

/** What `<GuidedBus>` and `<GuidedPair>` declared for one guidedLanes() phase, by bus or pair name. */
export class Declarations {
  readonly buses = new Map<string, DeclaredRules>()
  readonly pairs = new Map<string, DeclaredRules>()

  declare(d: DeclaredRules) {
    const into = d.kind === "bus" ? this.buses : this.pairs
    const was = into.get(d.name)
    // A component may render more than once; the same props again are fine.
    if (was && JSON.stringify(was) !== JSON.stringify(d))
      throw new Error(`guided-lanes: two <${d.kind === "bus" ? "GuidedBus" : "GuidedPair"}> named "${d.name}" declare different values for one phase`)
    into.set(d.name, d)
  }
}

/** A guidedLanes() phase, as the `phase` prop of `<GuidedBus>`/`<GuidedPair>` takes it. */
export interface DeclaringPhase {
  readonly [DECLARATIONS]: Declarations
}

const declarationsOf = (phase: DeclaringPhase | undefined, what: string): Declarations => {
  const d = phase?.[DECLARATIONS]
  if (!d) throw new Error(`guided-lanes: <${what}> needs phase={...}: the value guidedLanes() returned, also given to <autoroutingphase algorithmFn>`)
  return d
}

const defined = <T extends object>(o: T): Partial<T> =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>

const plainLength = (v: unknown) => (typeof v === "number" || typeof v === "string" ? v : undefined)

export type GuidedBusProps = BusProps & {
  /** The guidedLanes() phase that routes this bus. */
  phase: DeclaringPhase
}

export type GuidedPairProps = DifferentialPairProps & {
  /** The guidedLanes() phase that routes this pair. Its traces still need that phase's `routingPhaseIndex`. */
  phase: DeclaringPhase
}

/**
 * A `<bus>` whose pitch (`pcbTraceSpacing`), spacing to other signals and impedance target reach the
 * guidedLanes() phase. Use it in place of `<bus>`, with the same props plus `phase`.
 */
export function GuidedBus(props: GuidedBusProps) {
  const { phase, ...bus } = props
  if (!bus.name) throw new Error("guided-lanes: <GuidedBus> needs a name; the bundle config names it with `bus`")
  declarationsOf(phase, "GuidedBus").declare({
    kind: "bus",
    name: bus.name,
    ...defined({
      pcbTraceSpacing: bus.pcbTraceSpacing as string | number | undefined,
      pcbSpacingToOtherSignals: bus.pcbSpacingToOtherSignals as string | number | undefined,
      targetImpedance: bus.targetImpedance as string | number | undefined,
    }),
  })
  return createElement("bus", bus)
}

/**
 * A `<differentialpair>` whose spacing to other signals and differential impedance target reach the
 * guidedLanes() phase. Use it in place of `<differentialpair>`, with the same props plus `phase`.
 * Name it, and name the bundle's `pair` the same.
 */
export function GuidedPair(props: GuidedPairProps) {
  const { phase, ...pair } = props
  if (!pair.name) throw new Error("guided-lanes: <GuidedPair> needs a name; the bundle config names it with `pair`")
  declarationsOf(phase, "GuidedPair").declare({
    kind: "pair",
    name: pair.name,
    positiveConnection: pair.positiveConnection,
    negativeConnection: pair.negativeConnection,
    ...defined({
      pcbSpacingToOtherSignals: pair.pcbSpacingToOtherSignals as string | number | undefined,
      // Length bounds tscircuit's DRC checks on a pair but doesn't send to a phase. A bound relative to the
      // pads ({ reference: "longest_manhattan" }) isn't read here yet.
      minLength: plainLength(pair.minLength),
      maxLength: plainLength(pair.maxLength),
      targetLength: plainLength(pair.targetLength),
      lengthTolerance: plainLength(pair.lengthTolerance),
      targetDifferentialImpedance: pair.targetDifferentialImpedance as string | number | undefined,
    }),
  })
  return createElement("differentialpair", pair)
}

import type { ReactElement } from "react"
import { guidedLanes, type BundleConfig, type BundleInput, type GuidedLanesAlgorithm, type GuidedLanesConfig } from "../src"

export type AlgorithmFn = (srj: any) => Promise<any>
export interface Fixture {
  id: string
  title: string
  bundles: BundleInput[]
  /** Phase options besides the bundles (`unguided: "pass"`). */
  options?: Omit<GuidedLanesConfig, "bundles">
  /** Pass the rendered circuit as the config's `circuit`, so the router reads tscircuit's stackup (`fabricatorPreset`) and pair names. */
  withCircuit?: boolean
  /** `phase` is the guidedLanes() phase, for a board's <GuidedBus>/<GuidedPair>; absent when another router renders the board. */
  board: (lanesPhase: ReactElement, phase?: GuidedLanesAlgorithm) => ReactElement
}

/** Default export for a fixture's .circuit.tsx: the board with its lanes phase wired to guided-lanes. */
export const circuitOf = (f: Fixture) => () => {
  const phase = guidedLanes({ ...f.options, bundles: f.bundles })
  return f.board(lanesPhase(phase), phase)
}

/** A guidedLanes() phase that routes nothing, for <GuidedBus>/<GuidedPair> when another router renders the board. */
export const unusedPhase = () => guidedLanes({ bundles: [] })

export const lanesPhase = (algorithmFn: AlgorithmFn) => (
  <autoroutingphase name="lanes" phaseIndex={1} algorithmFn={algorithmFn} />
)

/** A generic part: a single row of bare SMT pads along its local y axis, pin1 at the bottom. */
export const PadRow = (p: {
  name: string
  n: number
  pitch?: number
  x: number
  y: number
  rotation?: number
  padLength?: number
  padWidth?: number
  /** The side the part sits on. Default top. */
  layer?: "top" | "bottom"
}) => {
  const pitch = p.pitch ?? 1.27
  return (
    <chip
      name={p.name}
      pcbX={p.x}
      pcbY={p.y}
      pcbRotation={p.rotation ?? 0}
      layer={p.layer}
      footprint={
        <footprint>
          {Array.from({ length: p.n }, (_, k) => (
            <smtpad
              key={k}
              portHints={[`pin${k + 1}`]}
              pcbX={0}
              pcbY={(k - (p.n - 1) / 2) * pitch}
              width={`${p.padLength ?? 1.5}mm`}
              height={`${p.padWidth ?? 0.6}mm`}
              shape="rect"
            />
          ))}
        </footprint>
      }
    />
  )
}

/** A generic part with arbitrary bare pads, given in local mm coordinates. */
export const Pads = (p: { name: string; x: number; y: number; pads: { x: number; y: number; w: number; h: number }[] }) => (
  <chip
    name={p.name}
    pcbX={p.x}
    pcbY={p.y}
    footprint={
      <footprint>
        {p.pads.map((q, k) => (
          <smtpad key={k} portHints={[`pin${k + 1}`]} pcbX={q.x} pcbY={q.y} width={`${q.w}mm`} height={`${q.h}mm`} shape="rect" />
        ))}
      </footprint>
    }
  />
)

/** Traces from A.pin(k) to B.pin(map(k)), named `${prefix}${k}`, k from 1. */
export const laneTraces = (prefix: string, n: number, a: string, b: string, map: (k: number) => number = (k) => k, phase?: number) =>
  Array.from({ length: n }, (_, i) => (
    <trace key={i} name={`${prefix}${i + 1}`} from={`.${a} > .pin${i + 1}`} to={`.${b} > .pin${map(i + 1)}`} routingPhaseIndex={phase} />
  ))

export const laneNames = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`)

/** A bus of n lanes between two facing pad rows at x = ±dx. */
export const busBoard =
  (o: { n: number; dx?: number; y0?: number; y1?: number; width?: string; maxLengthSkew?: string; map?: (k: number) => number; extra?: ReactElement[]; w?: number; h?: number; rotB?: number; xB?: number }) =>
  (phase: ReactElement) => (
    <board width={`${o.w ?? 80}mm`} height={`${o.h ?? 40}mm`}>
      {phase}
      <PadRow name="J1" n={o.n} x={-(o.dx ?? 30)} y={o.y0 ?? 0} />
      <PadRow name="J2" n={o.n} x={o.xB ?? o.dx ?? 30} y={o.y1 ?? 0} rotation={o.rotB} />
      {laneTraces("L", o.n, "J1", "J2", o.map)}
      <bus name="BUS" routingPhaseIndex={1} pcbTraceWidth={o.width ?? "0.2mm"} maxLengthSkew={o.maxLengthSkew} connections={laneNames("L", o.n)} />
      {o.extra}
    </board>
  )

/** A differential pair between two 2-pad parts. */
export const pairBoard =
  (o: { a: { x: number; y: number; rotation?: number }; b: { x: number; y: number; rotation?: number }; skew?: string; swap?: boolean; w?: number; h?: number; extra?: ReactElement[] }) =>
  (phase: ReactElement) => (
    <board width={`${o.w ?? 60}mm`} height={`${o.h ?? 40}mm`}>
      {phase}
      <PadRow name="U1" n={2} pitch={0.65} padLength={1.2} padWidth={0.35} x={o.a.x} y={o.a.y} rotation={o.a.rotation} />
      <PadRow name="U2" n={2} pitch={0.65} padLength={1.2} padWidth={0.35} x={o.b.x} y={o.b.y} rotation={o.b.rotation} />
      <trace name="DP" from=".U1 > .pin1" to={o.swap ? ".U2 > .pin2" : ".U2 > .pin1"} routingPhaseIndex={1} />
      <trace name="DM" from=".U1 > .pin2" to={o.swap ? ".U2 > .pin1" : ".U2 > .pin2"} routingPhaseIndex={1} />
      <differentialpair name="USB" positiveConnection="DP" negativeConnection="DM" pcbTraceGap="0.15mm" maxLengthSkew={o.skew ?? "0.635mm"} maxUncoupledLength="4mm" />
      {o.extra}
    </board>
  )

/** An algorithmFn that routes nothing: for nets a copper pour connects. */
export const noRouting: AlgorithmFn = async (srj: any) => {
  const listeners: Record<string, ((e: any) => void)[]> = {}
  return {
    input: srj,
    isRouting: false,
    start: () => setTimeout(() => (listeners.complete ?? []).forEach((cb) => cb({ type: "complete", traces: [] })), 0),
    stop: () => {},
    on: (ev: string, cb: (e: any) => void) => void (listeners[ev] ??= []).push(cb),
    solveSync: () => [],
  }
}

/** The routing phase that carries the ground net: after the lanes, and it routes nothing. */
export const GROUND_PHASE = 2

/**
 * Ground by copper pour: the GND net is assigned to a phase that routes nothing, and a pour on the
 * bottom layer connects every through-hole pin on it. (A pour alone isn't enough: tscircuit would
 * still route the net with traces.) tscircuit's DRC counts pour contact as connection, so it checks
 * that every pin really touches the pour.
 */
export const groundPour = (pins: string[], outline?: { x: number; y: number }[]) => [
  <autoroutingphase key="gnd-phase" name="ground-pour" phaseIndex={GROUND_PHASE} algorithmFn={noRouting} />,
  <net key="gnd-net" name="GND" routingPhaseIndex={GROUND_PHASE} />,
  ...pins.map((p) => <trace key={`gnd-${p}`} from={p} to="net.GND" routingPhaseIndex={GROUND_PHASE} />),
  <copperpour key="gnd-pour" layer="bottom" connectsTo="net.GND" outline={outline} />,
]

/** A single through-hole ground pad: the board's ground entry (a stand-in for its connector). */
export const GroundPad = (p: { name: string; x: number; y: number }) => (
  <chip
    name={p.name}
    pcbX={p.x}
    pcbY={p.y}
    footprint={
      <footprint>
        <platedhole portHints={["pin1"]} pcbX={0} pcbY={0} shape="circle" holeDiameter="1.5mm" outerDiameter="2.5mm" />
      </footprint>
    }
  />
)

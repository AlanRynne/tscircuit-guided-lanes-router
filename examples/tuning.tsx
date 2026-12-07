import type { ReactElement } from "react"
import type { BundleConfig } from "../src"
import { PadRow, laneNames, laneTraces, type Fixture } from "./lib"

/**
 * Bus tuning zones (Phase 4 brief N): skew stub tuning can't absorb, taken by a zone on a straight of the guide.
 *
 * TZ1/TZ2: a 16-line bus (0.15 mm traces at the default 3w = 0.45 mm pitch) between two 0.8 mm-pitch
 * connectors, with one 90° bend: E9's shape at four times the lanes. The bend leaves the inner lanes up to
 * 1.66 × 15 × 0.45 ≈ 11 mm short, against a 0.1 mm maxLengthSkew. The headers are entered straight at their
 * own pitch, so the stubs have no meander room (E9's limit); the zone fans the bus out on the long straight,
 * meanders the short lanes and closes it back to 0.45 mm. TZ1 places it itself (`at: "auto"`), TZ2 where the
 * designer says. TZ4 is TZ1 with `tune: true`: no zone, so it fails as E9 does.
 *
 * TZ3: an 8-line bus matched (`lengthMatchTo`) to a strobe pair that has to go around a mounting hole, so the
 * pair is about 5 mm longer than the straight bus. The pair routes first; the bus's zone brings every lane
 * within 0.25 mm of it.
 */
export const TZ_N = 16

export const tzBoard = (o: { skew?: string } = {}) => (phase: ReactElement) => (
  <board width="110mm" height="75mm">
    {phase}
    <PadRow name="J1" n={TZ_N} pitch={0.8} padLength={1.2} padWidth={0.4} x={-48} y={-20} />
    <PadRow name="J2" n={TZ_N} pitch={0.8} padLength={1.2} padWidth={0.4} x={36} y={28} rotation={90} />
    {laneTraces("D", TZ_N, "J1", "J2")}
    <bus name="DATA" routingPhaseIndex={1} pcbTraceWidth="0.15mm" maxLengthSkew={o.skew ?? "0.1mm"} connections={laneNames("D", TZ_N)} />
  </board>
)
export const tzPath = [{ x: -44, y: -20 }, { x: 36, y: -20 }, { x: 36, y: 24 }]
export const tzBundles = (extra: Partial<BundleConfig> = {}): BundleConfig[] => [{ bus: "DATA", path: tzPath, tune: { at: "auto" }, ...extra }]

export const tzAutoFixture: Fixture = {
  id: "TZ1",
  title: "Tuning zone: a 16-line bus's bend skew taken on its long straight (at: auto)",
  bundles: tzBundles(),
  board: tzBoard(),
}

export const tzAtFixture: Fixture = {
  id: "TZ2",
  title: "Tuning zone placed by the designer (at a point on the guide)",
  bundles: tzBundles({ tune: { at: { x: -6, y: -20 } } }),
  board: tzBoard(),
}

export const tzNoZoneFixture: Fixture & { expect: string } = {
  id: "TZ4",
  title: "The same bus with stub tuning only: the bend's skew is too much",
  expect: "SKEW_EXCEEDED",
  bundles: tzBundles({ tune: true }),
  board: tzBoard(),
}

const STROBE_HOLE = { x: 0, y: 14, d: 5 }
export const tzMatchBoard = () => (phase: ReactElement) => (
  <board width="100mm" height="45mm">
    {phase}
    <PadRow name="J1" n={8} pitch={0.8} padLength={1.2} padWidth={0.4} x={-40} y={-4} />
    <PadRow name="J2" n={8} pitch={0.8} padLength={1.2} padWidth={0.4} x={40} y={-4} />
    <PadRow name="U1" n={2} pitch={0.65} padLength={1.2} padWidth={0.35} x={-40} y={14} />
    <PadRow name="U2" n={2} pitch={0.65} padLength={1.2} padWidth={0.35} x={40} y={14} />
    {laneTraces("A", 8, "J1", "J2")}
    <trace name="SP" from=".U1 > .pin1" to=".U2 > .pin1" routingPhaseIndex={1} />
    <trace name="SN" from=".U1 > .pin2" to=".U2 > .pin2" routingPhaseIndex={1} />
    <differentialpair name="STB" positiveConnection="SP" negativeConnection="SN" pcbTraceGap="0.15mm" maxLengthSkew="0.1mm" maxUncoupledLength="4mm" />
    <bus name="ADDR" routingPhaseIndex={1} pcbTraceWidth="0.15mm" maxLengthSkew="0.25mm" lengthMatchTo="STB" connections={laneNames("A", 8)} />
    <hole name="H1" diameter={`${STROBE_HOLE.d}mm`} pcbX={STROBE_HOLE.x} pcbY={STROBE_HOLE.y} />
  </board>
)
export const tzMatchBundles = (extra: Partial<BundleConfig> = {}): BundleConfig[] => [
  // The strobe pair goes around the hole (above it), so it routes first and the bus matches it.
  { pair: "STB", path: [{ x: -37, y: 14 }, { x: -12, y: 14 }, { x: -5, y: 21 }, { x: 5, y: 21 }, { x: 12, y: 14 }, { x: 37, y: 14 }] },
  { bus: "ADDR", path: [{ x: -36, y: -4 }, { x: 36, y: -4 }], tune: { at: "auto" }, ...extra },
]
export const tzMatchFixture: Fixture = {
  id: "TZ3",
  title: "Tuning zone: an 8-line bus matched to a strobe pair that goes around a hole",
  bundles: tzMatchBundles(),
  board: tzMatchBoard(),
}

export const tuningFixtures = [tzAutoFixture, tzAtFixture, tzMatchFixture]

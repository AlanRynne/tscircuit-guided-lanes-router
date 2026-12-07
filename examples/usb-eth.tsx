import type { ReactElement } from "react"
import { GuidedPair, type BundleConfig, type GuidedLanesAlgorithm } from "../src"
import type { Pt } from "../src/geometry"
import { PadRow, type Fixture } from "./lib"

/**
 * USB-ETH-4L, a Phase 4 gate board: impedance-controlled pairs on a 4-layer JLCPCB board.
 *
 * - USB 2.0: D+/D− from the connector (J1) to the MCU (U1), 90 Ω differential (±10%).
 * - Ethernet (100BASE-TX): the TX and RX pairs from the MCU's PHY pins to the magnetics (J2), 100 Ω
 *   differential (±10%).
 * - Each pair is length-matched within itself (`maxLengthSkew`); each guide makes a 45° jog, so one line of
 *   every pair runs on the inside of each bend.
 * - The impedance targets reach the router through `<GuidedPair>`. The pairs set no width and no gap: those
 *   come from the board's stackup (tscircuit's, from `fabricatorPreset`) once Phase 4 O solves them; a width
 *   or gap written here as well would have to agree with the solve.
 *
 * A benchmark board (BENCH_BOARDS) and on the site since Phase 4 U; `bun run bench --gate 4` measures it.
 */
/** Pad pitch of every pair's pins (mm): wider than any pair pitch the solve gives, so each line jogs in clearly. */
const PAIR_PITCH = 1
/** The MCU's pins: pins 1–2 the USB pair facing left, pins 1–4 on the right TX+/TX−, then RX+/RX−. */
const U1 = { x: 0, y: 0 }
const J1 = { x: -40, y: 12 }
const J2 = { x: 40, y: 0 }
/** Ethernet pairs: centre heights at U1 and at J2 (mm). */
const TX = { at: 1.2, to: 8 }
const RX = { at: -1.2, to: -8 }

/** A guide from (x0, y0) to (x1, y1) along x, with one 45° jog between `jogAt` and the far height. */
const jogGuide = (x0: number, y0: number, x1: number, y1: number, jogAt: number): Pt[] => {
  const dir = Math.sign(x1 - x0)
  return [
    { x: x0, y: y0 },
    { x: jogAt, y: y0 },
    { x: jogAt + dir * Math.abs(y1 - y0), y: y1 },
    { x: x1, y: y1 },
  ]
}

export const usbPath = jogGuide(J1.x + 4, J1.y, U1.x - 8, U1.y, -26)
export const ethTxPath = jogGuide(U1.x + 7, U1.y + TX.at, J2.x - 4, TX.to, 14)
export const ethRxPath = jogGuide(U1.x + 7, U1.y + RX.at, J2.x - 4, RX.to, 14)

export const usbEthBundles: BundleConfig[] = [
  { pair: "USB", path: usbPath },
  { pair: "ETH_TX", path: ethTxPath },
  { pair: "ETH_RX", path: ethRxPath },
]

/** A two-pin pad group at the pair pitch: pin 1 at the bottom. */
const PairPads = (p: { name: string; x: number; y: number; n?: number; rotation?: number; pitch?: number }) => (
  <PadRow name={p.name} n={p.n ?? 2} pitch={p.pitch ?? PAIR_PITCH} padLength={1.2} padWidth={Math.min(0.5, 0.6 * (p.pitch ?? PAIR_PITCH))} x={p.x} y={p.y} rotation={p.rotation} />
)

type PairDecl = { name: string; p: string; n: string; impedance: string; skew: string }
const pairs: PairDecl[] = [
  { name: "USB", p: "USB_DP", n: "USB_DM", impedance: "90±9ohm", skew: "0.15mm" },
  { name: "ETH_TX", p: "TX_P", n: "TX_N", impedance: "100±10ohm", skew: "0.1mm" },
  { name: "ETH_RX", p: "RX_P", n: "RX_N", impedance: "100±10ohm", skew: "0.1mm" },
]

/**
 * The board. `gap` writes a pcbTraceGap on every pair: only for checking the board's geometry before the
 * impedance solve (Phase 4 O) fills the gap in; the gate board itself leaves it out.
 */
/** `padPitch`: every pair's pads at this pitch (default 1 mm); at a connector's 0.65 mm each line necks in with a short jog. */
export const usbEthBoardWith = (o: { gap?: string; padPitch?: number } = {}) => (phase: ReactElement, lanes?: GuidedLanesAlgorithm) => (
  <board width="100mm" height="40mm" layers={4} fabricatorPreset="jlcpcb_standard">
    {phase}
    {/* J1 (USB connector) and the MCU's USB pins, facing each other. */}
    <PairPads name="J1" x={J1.x} y={J1.y} pitch={o.padPitch} />
    <PairPads name="U1A" x={U1.x - 6} y={U1.y} pitch={o.padPitch} />
    {/* The MCU's PHY pins and the magnetics. */}
    <PairPads name="U1B" x={U1.x + 6} y={U1.y + TX.at} pitch={o.padPitch} />
    <PairPads name="U1C" x={U1.x + 6} y={U1.y + RX.at} pitch={o.padPitch} />
    <PairPads name="J2A" x={J2.x} y={TX.to} pitch={o.padPitch} />
    <PairPads name="J2B" x={J2.x} y={RX.to} pitch={o.padPitch} />
    <trace name="USB_DP" from=".J1 > .pin2" to=".U1A > .pin2" routingPhaseIndex={1} />
    <trace name="USB_DM" from=".J1 > .pin1" to=".U1A > .pin1" routingPhaseIndex={1} />
    <trace name="TX_P" from=".U1B > .pin2" to=".J2A > .pin2" routingPhaseIndex={1} />
    <trace name="TX_N" from=".U1B > .pin1" to=".J2A > .pin1" routingPhaseIndex={1} />
    <trace name="RX_P" from=".U1C > .pin2" to=".J2B > .pin2" routingPhaseIndex={1} />
    <trace name="RX_N" from=".U1C > .pin1" to=".J2B > .pin1" routingPhaseIndex={1} />
    {pairs.map((d) =>
      lanes ? (
        <GuidedPair key={d.name} phase={lanes} name={d.name} positiveConnection={d.p} negativeConnection={d.n} targetDifferentialImpedance={d.impedance} maxLengthSkew={d.skew} maxUncoupledLength="4mm" pcbTraceGap={o.gap} />
      ) : (
        <differentialpair key={d.name} name={d.name} positiveConnection={d.p} negativeConnection={d.n} targetDifferentialImpedance={d.impedance} maxLengthSkew={d.skew} maxUncoupledLength="4mm" pcbTraceGap={o.gap} />
      ),
    )}
  </board>
)
export const usbEthBoard = usbEthBoardWith()

export const usbEthFixture: Fixture = {
  id: "USB-ETH-4L",
  title: "USB 2.0 (90 Ω) and Ethernet (100 Ω) pairs on a 4-layer board, each pair length-matched",
  bundles: usbEthBundles,
  board: usbEthBoard,
  // The impedance solve needs tscircuit's stackup (fabricatorPreset), read from the circuit.
  withCircuit: true,
}

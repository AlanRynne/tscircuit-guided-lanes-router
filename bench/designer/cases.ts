/**
 * The designer benchmark's boards and buses (brief D-015; plan: https://claude.ai/artifact/FjQXt1qyifpGrVMhyAnYfr).
 *
 * Buses a designer would actually bundle, each with a guide as a designer (or a planner, written back) would give
 * it. Guides live in guides.json, keyed by board id, in the shape `guidedLanes({ bundles })` takes.
 *
 *   A  connector to connector: srj12 samples 006-010 (MIT), one 19-line HDMI bus each
 *   B  MCU boards: srj13 examples 04, 20, 24 (MIT), five buses each, all in one phase
 *   C  breakout first: our boards with a real <fanout>/<breakout> stage before the lanes
 *   D  matched groups and pairs: our boards
 */
import type { Srj13Bus } from "./srj13"

export type BoardSource =
  | { kind: "srj12"; sample: string; pcbTraceSpacing?: string }
  | { kind: "srj13"; id: string; buses: Srj13Bus[] }
  | { kind: "fixture"; id: string; extraBuses?: { name: string; connections: string[] }[] }

export interface BoardCase {
  /** Board id, also the key into guides.json. */
  id: string
  group: "A" | "B" | "C" | "D"
  title: string
  source: BoardSource
  /** Whole-board hand-off grade applies (the board has other nets for the default router). */
  handoff?: boolean
}

const srj12 = (n: string): BoardCase => ({
  id: `srj12-${n}`,
  group: "A",
  title: `srj12 sample ${n}: HDMI connector to a 19-pin header`,
  // HDMI pins are at 0.5 mm: a designer sets the bus pitch (pcbTraceSpacing, centre to centre) to 0.3 mm.
  source: { kind: "srj12", sample: `sample${n}`, pcbTraceSpacing: "0.3mm" },
})

/** A bus between two parts on an srj13 board; its name is the pair. */
const pair = (a: string, b: string): Srj13Bus => ({ name: `${a}_${b}`, a, b })

export const CASES: BoardCase[] = [
  ...["006", "007", "008", "009", "010"].map(srj12),
  // The same boards with a hand-drawn guide (via row to bottom near the HDMI connector): for the router-built local
  // fixes of a drawn guide (D-019). The bare ids above use path "auto".
  ...["007", "008", "009", "010"].map((n) => ({ ...srj12(n), id: `srj12-${n}-hand`, title: `srj12 sample ${n}, hand-drawn guide` })),
  {
    id: "srj13-04",
    group: "B",
    title: "srj13 example-04: three MCUs, FPC and header buses",
    source: { kind: "srj13", id: "example-04", buses: [pair("J12", "U3"), pair("J7", "U2"), pair("J11", "U2"), pair("J9", "U2"), pair("J4", "U2")] },
    handoff: true,
  },
  {
    id: "srj13-20",
    group: "B",
    title: "srj13 example-20: FPC and header buses into two MCUs",
    source: { kind: "srj13", id: "example-20", buses: [pair("J8", "U1"), pair("J9", "U2"), pair("J5", "U2"), pair("J7", "U1"), pair("J4", "U2")] },
    handoff: true,
  },
  // srj13-20 with every part-to-part group of 3+ lines as a bus (Alan, 18 Dec: "is there more nets we could route?").
  {
    id: "srj13-20-more",
    group: "B",
    title: "srj13 example-20, every bus we can route (not the QFN-20 groups)",
    source: {
      kind: "srj13",
      id: "example-20",
      buses: [
        pair("J8", "U1"), pair("J9", "U2"), pair("J5", "U2"), pair("J7", "U1"), pair("J4", "U2"),
        pair("J1", "U1"), pair("U_AUX13", "U1"), pair("U_AUX8", "U3"), pair("J2", "U1"), pair("J2", "U2"),
        pair("J6", "U2"), pair("J6", "U3"), pair("J10", "U3"), pair("J13", "U3"),
        // Left out: the QFN-20 groups (U_AUX9, U_AUX11, U_AUX14) have pins on all four sides, a fanout job first.
      ],
    },
  },
  {
    id: "srj13-24",
    group: "B",
    title: "srj13 example-24: FPC and header buses into three MCUs",
    source: { kind: "srj13", id: "example-24", buses: [pair("J1", "U1"), pair("J9", "U2"), pair("J13", "U3"), pair("J12", "U3"), pair("J3", "U1")] },
    handoff: true,
  },
  { id: "FANOUT-QFN", group: "C", title: "QFN-64 with a <fanout> escape, 16-line bus on bottom", source: { kind: "fixture", id: "FANOUT-QFN" } },
  { id: "F1", group: "C", title: "<fanout> region escapes U1, the bus starts at its exits", source: { kind: "fixture", id: "F1" } },
  { id: "F2", group: "C", title: "fanout exits on bottom, a bottom-layer bus", source: { kind: "fixture", id: "F2" } },
  { id: "MEM32", group: "D", title: "32-bit memory bus, byte lanes matched", source: { kind: "fixture", id: "MEM32" } },
  { id: "USB-ETH-4L", group: "D", title: "USB and Ethernet pairs with impedance targets, 4 layers", source: { kind: "fixture", id: "USB-ETH-4L" } },
  { id: "MIXED-4L", group: "D", title: "mixed-signal showcase: buses, pairs, guards", source: { kind: "fixture", id: "MIXED-4L" } },
  // MIXED-4L as a designer would stage more of it: the SWD header and the ADC's SPI as buses too (Alan, 18 Dec),
  // both planned (path "auto"); the rest still goes to the default router.
  {
    id: "MIXED-4L-more",
    group: "D",
    title: "mixed-signal showcase, plus SWD and ADC SPI as buses",
    source: { kind: "fixture", id: "MIXED-4L", extraBuses: [{ name: "SWD", connections: ["SWDIO", "SWCLK", "NRST"] }, { name: "ADC_SPI", connections: ["ADC_CS", "ADC_SCLK", "ADC_DIN", "ADC_DOUT"] }] },
  },
  { id: "CROSS-HOLE", group: "D", title: "a bus forked round a mounting hole", source: { kind: "fixture", id: "CROSS-HOLE" } },
]

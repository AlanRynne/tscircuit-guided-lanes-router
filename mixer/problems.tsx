import React from "react"
import type { BundleConfig } from "../src/types"
import { p1Board, P1_LINES } from "./p1"

type Problem = { views?: Record<string, any>; lines: string[]; phases: (mk: (i: number, bundles: BundleConfig[]) => any) => any; board: (phases: any) => any }
/** The bundle's maxUncoupled: MAXU overrides the board's value; MAXU=unset leaves it to the planner's default (and its retry ladder). */
const maxu = (d: string) => (process.env.MAXU === "unset" ? undefined : process.env.MAXU ?? d)
const P1_BUNDLE: BundleConfig = {
  bus: "CTRL1", entry: "taps", tree: "auto", layer: "top", pcbTraceSpacing: "0.4mm", maxUncoupled: maxu("10mm"),
  // Up the strip's left from the fader top (the wiper joins there) to the breakout row.
  path: [{ x: -8.95, y: 20 }, { x: -8.95, y: 57 }],
  tree: { ...(process.env.PINS ? { pins: process.env.PINS } : {}), ...(process.env.PLANNER ? { planner: process.env.PLANNER } : {}) } as any,
}
export const problems: Record<string, Problem> = {
  p1: { lines: P1_LINES, phases: (mk) => mk(0, [P1_BUNDLE]), board: p1Board },
}
import { p2Board, P2_LINES } from "./p2"
const lane = (bus: string, path: { x: number; y: number }[], branches?: { x: number; y: number }[][]): BundleConfig => ({ branches,
  bus, entry: "taps", tree: { ...(process.env.GRID ? { gridStep: process.env.GRID } : {}), ...(process.env.PINS ? { pins: process.env.PINS } : {}) } as any, layer: "top", pcbTraceSpacing: process.env.PITCH ?? "0.4mm", maxUncoupled: "10mm", path,
})
problems.p2 = {
  lines: P2_LINES,
  phases: (mk) => [
    mk(0, [lane("CTRL1", [{ x: -72.53, y: 3 }, { x: -72.53, y: 41.73 }, { x: -61.66, y: 41.73 }], process.env.GUIDE ? [[{ x: -58.78, y: 10 }, { x: -62.53, y: 10 }, { x: -62.53, y: 13 }, { x: -72.53, y: 13 }]] : undefined)]),
    mk(1, [lane("CTRL2", [{ x: -50.39, y: 3 }, { x: -50.39, y: 36.5 }, { x: -47.39, y: 36.5 }, { x: -47.39, y: 41.08 }, { x: -54.76, y: 41.08 }], process.env.GUIDE ? [[{ x: -36.64, y: 10 }, { x: -40.39, y: 10 }, { x: -40.39, y: 13 }, { x: -50.39, y: 13 }]] : undefined)]),
  ],
  board: p2Board,
}
problems.p2.views = { 0: { minX: -76, minY: -2, maxX: -28, maxY: 52 }, 1: { minX: -76, minY: -2, maxX: -28, maxY: 52 } }
import { p3Board, P3_LINES } from "./p3"
const L = (bus: string, path: { x: number; y: number }[], branches?: { x: number; y: number }[][]): BundleConfig => ({ ...lane(bus, path), branches })
const B_GUIDE = (x: number, trunk: number) => [[{ x: x + 2.5, y: 10 }, { x: x - 1.25, y: 10 }, { x: x - 1.25, y: 13 }, { x: trunk, y: 13 }]]
problems.p3 = {
  lines: P3_LINES,
  phases: (mk) => [
    mk(0, [L("CTRL1", [{ x: -72.53, y: 3 }, { x: -72.53, y: 41.73 }, { x: -61.66, y: 41.73 }], B_GUIDE(-61.28, -72.53))]),
    mk(1, [L("CTRL2", [{ x: -50.39, y: 3 }, { x: -50.39, y: 36.5 }, { x: -47.39, y: 36.5 }, { x: -47.39, y: 41.08 }, { x: -54.76, y: 41.08 }], B_GUIDE(-39.14, -50.39))]),
    mk(2, [L("CTRL3", [{ x: -28.25, y: 3 }, { x: -28.25, y: 39.72 }, { x: -21.95, y: 39.72 }], B_GUIDE(-17, -28.25))]),
    mk(3, [L("CTRL4", [{ x: -6.11, y: 3 }, { x: -6.11, y: 34.5 }, { x: -3.11, y: 34.5 }, { x: -3.11, y: 39.075 }, { x: -15.04, y: 39.075 }], B_GUIDE(5.14, -6.11))]),
    mk(4, [
      L("CTRL5", [{ x: 35, y: 7 }, { x: 35, y: 17.73 }, { x: 39.55, y: 17.73 }]),
      L("TP_BUS", [{ x: 49.5, y: -47 }, { x: 49.5, y: 14 }, { x: 52.5, y: 14 }, { x: 52.5, y: 17.075 }, { x: 46.45, y: 17.075 }]),
      { ...L("NAV_BUS", [{ x: 49.5, y: 53 }, { x: 49.5, y: 22.5 }, { x: 52.5, y: 22.5 }, { x: 52.5, y: 19.35 }, { x: 46.45, y: 19.35 }]), pcbTraceSpacing: "0.65mm" },
    ]),
  ],
  board: (ph) => p3Board(ph),
  views: { 0: { minX: -76, minY: -2, maxX: -28, maxY: 52 }, 1: { minX: -76, minY: -2, maxX: -28, maxY: 52 }, 2: { minX: -32, minY: -2, maxX: 14, maxY: 52 }, 3: { minX: -32, minY: -2, maxX: 14, maxY: 52 }, 4: { minX: 14, minY: -52, maxX: 64, maxY: 68 } },
}
import { p4Board, P4_LINES, BO } from "./p4"
problems.p4 = {
  lines: P4_LINES,
  phases: (mk) => mk(0, [{
    bus: "ALL", entry: "taps", layer: "top", pcbTraceSpacing: "0.4mm", maxUncoupled: maxu("12mm"),
    tree: { ...(process.env.PINS ? { pins: process.env.PINS } : {}), ...(process.env.GW ? { guideWeight: +process.env.GW } : {}), ...(process.env.MERGE ? { merge: +process.env.MERGE } : {}), } as any,
    path: process.env.GPATH ? JSON.parse(process.env.GPATH) : [{ x: 40, y: -47.5 }, { x: 40, y: 33 }, { x: BO.x, y: 33 }, { x: BO.x, y: BO.y }],
    // The user's sketch: verticals at the key column and between strips 1|2 and 3|4, a left run into the stub.
    branches: [
      // Stage 1 can't merge at a bend: the NAV keys drop onto the trunk clear of its corner.
      [{ x: 40, y: 66 }, { x: 40, y: 38 }, { x: 30, y: 38 }, { x: 30, y: 33 }],
      [{ x: -51, y: -28 }, { x: -51, y: 42.5 }],
      [{ x: -6, y: -34 }, { x: -6, y: 33 }],
      // Into the stub clear of its corner (a 38-lane corner needs 9.4 mm of straight either side).
      [{ x: -57.5, y: 42.5 }, { x: BO.x, y: 42.5 }],
    ],
  }]),
  board: (ph) => p4Board(ph),
  views: { 0: { minX: -76, minY: -84, maxX: 64, maxY: 78 } },
}

import { p5Board, P5_LINES, BO as BO5 } from "./p5"
problems.p5 = {
  lines: P5_LINES,
  phases: (mk) => mk(0, [{
    bus: "STRIPS", entry: "taps", layer: "top", pcbTraceSpacing: "0.4mm", maxUncoupled: maxu("12mm"),
    tree: { ...(process.env.PINS ? { pins: process.env.PINS } : {}), ...(process.env.MERGE ? { merge: +process.env.MERGE } : {}), bendCost: process.env.BEND ?? "5mm", ...(process.env.QUICK ? { thorough: false } : {}), ...(process.env.PLANNER ? { planner: process.env.PLANNER } : {}) } as any,
    // Up the middle between the two strips, from the fader tops to the breakout row.
    path: [{ x: BO5.x, y: -10 }, { x: BO5.x, y: BO5.y }],
  }]),
  board: (ph) => p5Board(ph),
  views: { 0: { minX: -76, minY: -16, maxX: -28, maxY: 40 } },
}

import { p6Board, P6_LINES, BO as BO6, RUN_Y as RUN6, GAP_X as GAP6 } from "./p6"
import { CH_X as CH6 } from "./mech"
problems.p6 = {
  lines: P6_LINES,
  phases: (mk) => mk(0, [{
    bus: "STRIPS", entry: "taps", layer: "top", pcbTraceSpacing: "0.4mm", maxUncoupled: maxu("12mm"),
    tree: { ...(process.env.PINS ? { pins: process.env.PINS } : {}), bendCost: process.env.BEND ?? "5mm", ...(process.env.PLANNER ? { planner: process.env.PLANNER } : {}) } as any,
    // Up between strips 1|2 to the run across the top, along it to the centre, up into the breakout row;
    // strips 3|4 come up their own gap and along the run from the right.
    ...(process.env.PLANNER === "guides"
      ? {
          // Guides planner: a plain tree. A short trunk up to the row, a run each way over the encoders,
          // the two pair gaps feeding the runs.
          path: [{ x: BO6.x, y: RUN6 - 3 }, { x: BO6.x, y: BO6.y }],
          branches: [
            [{ x: CH6[0]! - 6, y: RUN6 }, { x: BO6.x, y: RUN6 }],
            [{ x: CH6[3]! + 6, y: RUN6 }, { x: BO6.x, y: RUN6 }],
            [{ x: GAP6[0]!, y: -10 }, { x: GAP6[0]!, y: RUN6 }],
            [{ x: GAP6[1]!, y: -10 }, { x: GAP6[1]!, y: RUN6 }],
          ],
        }
      : {
          path: [{ x: GAP6[0]!, y: -10 }, { x: GAP6[0]!, y: RUN6 }, { x: BO6.x, y: RUN6 }, { x: BO6.x, y: BO6.y }],
          branches: [[{ x: GAP6[1]!, y: -10 }, { x: GAP6[1]!, y: RUN6 }, { x: BO6.x, y: RUN6 }]],
        }),
  }]),
  board: (ph) => p6Board(ph),
  views: { 0: { minX: -76, minY: -16, maxX: 16, maxY: 42 } },
}

import { p7Board, P7_LINES, BO as BO7, RUN_Y as RUN7, GAP_X as GAP7, KEY_GUIDE_X, NAV_GUIDE_X, GNDTRACE, V3TRACE } from "./p7"
import { CH_X as CH7 } from "./mech"
problems.p7 = {
  lines: P7_LINES,
  phases: (mk) => mk(0, [{
    bus: "STRIPS", entry: "taps", layer: "top", pcbTraceSpacing: "0.4mm", maxUncoupled: maxu("14mm"),
    tree: { ...(process.env.PINS ? { pins: process.env.PINS } : {}), bendCost: process.env.BEND ?? "5mm", planner: process.env.PLANNER ?? "guides", ...(GNDTRACE || V3TRACE ? { mergeNets: true } : {}) } as any,
    // A plain tree: the trunk from the runs up to the row, a run from each side over the encoders,
    // the pair gaps into the runs, the key column into the right run (TRANSPORT below, NAV above).
    path: [{ x: BO7.x, y: V3TRACE ? +(process.env.V3Y ?? -80) : process.env.TRUNKHIGH || process.env.TWOGAPS ? RUN7 - 3 : -10 }, { x: BO7.x, y: BO7.y }],
    branches: [
      // TWOGAPS: the strips only feed the gaps between 1–2 and 3–4 (the left run stays over the encoders).
      process.env.TWOGAPS
        ? [{ x: CH7[0]! - 6, y: RUN7 }, { x: BO7.x, y: RUN7 }]
        : [{ x: CH7[0]! - +(process.env.LEFTD ?? 12.5), y: -10 }, { x: CH7[0]! - +(process.env.LEFTD ?? 12.5), y: RUN7 }, { x: BO7.x, y: RUN7 }],
      [{ x: KEY_GUIDE_X, y: -50 }, { x: KEY_GUIDE_X, y: RUN7 }, { x: BO7.x, y: RUN7 }],
      [{ x: GAP7[0]!, y: -10 }, { x: GAP7[0]!, y: RUN7 }],
      [{ x: GAP7[1]!, y: -10 }, { x: GAP7[1]!, y: RUN7 }],
      [{ x: NAV_GUIDE_X, y: 64 }, { x: NAV_GUIDE_X, y: RUN7 }],
    ],
  }]),
  board: (ph) => p7Board(ph),
  views: { 0: { minX: -76, minY: -54, maxX: 63.5, maxY: 66 } },
}

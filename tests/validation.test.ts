import { describe, expect, test } from "bun:test"
import { GuidedLanesError, planBundle, solveGuidedLanes, type BundleConfig, type SimpleRouteJsonInput } from "../src"

/** Bad config or bus data must come back as a GuidedLanesError with the right code, never a TypeError or a hang. */
const pad = (name: string, x: number, y: number, id: string) => ({
  type: "rect", layers: ["top"], center: { x, y }, width: 1.5, height: 0.6, connectedTo: [name], circuitJsonMetadata: { pcb_port_id: id },
})
const board = (names = ["a", "b"], connectionNames = names): SimpleRouteJsonInput => {
  const obstacles: any[] = []
  const connections = names.map((n, i) => {
    obstacles.push(pad(n, -20, i * 1.27, `${n}_a`), pad(n, 20, i * 1.27, `${n}_b`))
    return { name: n, pointsToConnect: [{ x: -20, y: i * 1.27, layer: "top", pcb_port_id: `${n}_a` }, { x: 20, y: i * 1.27, layer: "top", pcb_port_id: `${n}_b` }] }
  })
  const buses = [{ busId: "BUS", name: "BUS", connectionNames, traceWidth: 0.2 }]
  return { layerCount: 2, minTraceWidth: 0.15, minTraceToPadEdgeClearance: 0.15, obstacles, connections, bounds: { minX: -40, maxX: 40, minY: -30, maxY: 30 }, buses } as SimpleRouteJsonInput
}
const trunk = [{ x: -25, y: 0 }, { x: 25, y: 0 }]
const cfg = (extra: Partial<BundleConfig> = {}): BundleConfig => ({ bus: "BUS", path: trunk, entry: "taps", maxUncoupled: "10mm", tree: "auto", ...extra })
const tree = (t: object, extra: Partial<BundleConfig> = {}) => cfg({ tree: t as any, ...extra })
const nan = Number.NaN

const cases: [string, () => SimpleRouteJsonInput, BundleConfig, string][] = [
  ["unknown tree.planner", board, tree({ planner: "magic" }), "UNKNOWN_BUNDLE"],
  ["unknown tree.pins", board, tree({ pins: "sideways" }), "UNKNOWN_BUNDLE"],
  ["tree is a string other than auto", board, cfg({ tree: "fast" as any }), "UNKNOWN_BUNDLE"],
  ["non-numeric maxUncoupled", board, cfg({ maxUncoupled: "far" }), "UNKNOWN_BUNDLE"],
  ["maxUncoupled of the wrong type", board, cfg({ maxUncoupled: {} as any }), "UNKNOWN_BUNDLE"],
  ["negative maxUncoupled", board, cfg({ maxUncoupled: -1 }), "UNKNOWN_BUNDLE"],
  ["NaN maxUncoupled", board, cfg({ maxUncoupled: nan }), "UNKNOWN_BUNDLE"],
  ["gridStep 0", board, tree({ gridStep: 0 }), "UNKNOWN_BUNDLE"],
  ["negative gridStep", board, tree({ gridStep: "-1mm" }), "UNKNOWN_BUNDLE"],
  ["negative rounds", board, tree({ rounds: -1 }), "UNKNOWN_BUNDLE"],
  ["fractional rounds", board, tree({ rounds: 1.5 }), "UNKNOWN_BUNDLE"],
  ["merge above 1", board, tree({ merge: 2 }), "UNKNOWN_BUNDLE"],
  ["negative viaCost", board, tree({ viaCost: -3 }), "UNKNOWN_BUNDLE"],
  ["empty path", board, cfg({ path: [] }), "UNSUPPORTED_ANGLE"],
  ["single-point path", board, cfg({ path: [{ x: 0, y: 0 }] }), "UNSUPPORTED_ANGLE"],
  ["path of one repeated point", board, cfg({ path: [{ x: 0, y: 0 }, { x: 0, y: 0 }] }), "UNSUPPORTED_ANGLE"],
  ["NaN path coordinate", board, cfg({ path: [{ x: nan, y: 0 }, { x: 25, y: 0 }] }), "UNKNOWN_BUNDLE"],
  ["Infinity path coordinate", board, cfg({ path: [{ x: -25, y: 0 }, { x: Infinity, y: 0 }] }), "UNKNOWN_BUNDLE"],
  ["NaN branch coordinate", board, cfg({ branches: [[{ x: 0, y: nan }, { x: 0, y: 0 }]] }), "UNKNOWN_BUNDLE"],
  ["single-point branch", board, cfg({ branches: [[{ x: 0, y: 5 }]] }), "UNSUPPORTED_ANGLE"],
  ["branch that doesn't end on the tree (guides)", board, tree({ planner: "guides" }, { branches: [[{ x: 0, y: -20 }, { x: 0, y: -5 }]] }), "TAP_OFF_PATH"],
  ["duplicate connection names in a bus", () => board(["a", "b"], ["a", "b", "a"]), cfg(), "UNKNOWN_BUNDLE"],
  ["bus with zero connections", () => board(["a", "b"], []), cfg(), "UNKNOWN_BUNDLE"],
  ["bus naming a missing connection", () => board(["a", "b"], ["a", "zz"]), cfg(), "UNKNOWN_BUNDLE"],
  ["unknown bus", board, cfg({ bus: "NOPE" }), "UNKNOWN_BUNDLE"],
  ["bus and pair together", board, cfg({ pair: 0 }), "UNKNOWN_BUNDLE"],
  ["unknown geometry", board, cfg({ geometry: "curvy" as any }), "UNKNOWN_BUNDLE"],
  ["unknown corners", board, cfg({ corners: "round" as any }), "UNKNOWN_BUNDLE"],
]

describe("config validation", () => {
  for (const [name, mk, c, code] of cases)
    for (const [api, run] of [
      ["planBundle", (s: SimpleRouteJsonInput) => planBundle(s, c)],
      ["solveGuidedLanes", (s: SimpleRouteJsonInput) => solveGuidedLanes(s, { bundles: [c] })],
    ] as const)
      test(`${name} (${api}) -> ${code}`, () => {
        let err: unknown
        try {
          run(mk())
        } catch (e) {
          err = e
        }
        expect(err).toBeInstanceOf(GuidedLanesError)
        expect((err as GuidedLanesError).code).toBe(code as any)
      })
})

/** A bad length anywhere in the config is a GuidedLanesError naming the field and the value, never a bare Error. */
const lengthFields: [field: string, make: (v: any) => BundleConfig][] = [
  ["maxUncoupled", (v) => cfg({ maxUncoupled: v })],
  ["maxUncoupledLength", (v) => cfg({ maxUncoupledLength: v })],
  ["viaDiameter", (v) => cfg({ viaDiameter: v })],
  ["viaHoleDiameter", (v) => cfg({ viaHoleDiameter: v })],
  ["pcbTraceWidth", (v) => cfg({ pcbTraceWidth: v })],
  ["pcbTraceGap", (v) => cfg({ pcbTraceGap: v })],
  ["clearance", (v) => cfg({ clearance: v })],
  ["pcbTraceSpacing", (v) => cfg({ pcbTraceSpacing: v })],
  ["maxLengthSkew", (v) => cfg({ maxLengthSkew: v })],
  ["cornerLength", (v) => cfg({ cornerLength: v })],
  ["cornerRadius", (v) => cfg({ cornerRadius: v })],
  ["maxChordError", (v) => cfg({ maxChordError: v })],
  ["tree.gridStep", (v) => tree({ gridStep: v })],
  ["tree.bendCost", (v) => tree({ bendCost: v })],
  ["tree.viaCost", (v) => tree({ viaCost: v })],
]
const badLengths: [what: string, value: unknown, shown: string][] = [
  ["garbage", "far", "far"],
  ["unknown unit", "3furlongs", "3furlongs"],
  ["empty string", "", ""],
  ["unit only", "mm", "mm"],
  ["two numbers", "1mm 2mm", "1mm 2mm"],
  ["object", {}, ""],
]
describe("bad length strings", () => {
  for (const [field, make] of lengthFields)
    for (const [what, value, shown] of badLengths)
      for (const [api, run] of [
        ["planBundle", (c: BundleConfig) => planBundle(board(), c)],
        ["solveGuidedLanes", (c: BundleConfig) => solveGuidedLanes(board(), { bundles: [c] })],
      ] as const)
        test(`${field}: ${what} (${api})`, () => {
          let err: unknown
          try {
            run(make(value))
          } catch (e) {
            err = e
          }
          expect(err).toBeInstanceOf(GuidedLanesError)
          const e = err as GuidedLanesError
          expect(e.code).toBe("UNKNOWN_BUNDLE")
          expect(e.message).toContain(field)
          if (shown) expect(e.message).toContain(`"${shown}"`)
        })

  test("pcbTraceSpacing takes a width multiple, and refuses a bad one", () => {
    // This board has no route, but a good spacing is not what stops it.
    expect(() => planBundle(board(), cfg({ pcbTraceSpacing: "4w" }))).toThrow(/TREE_NO_ROUTE/)
    for (const v of ["0w", "xw", "-2w"]) expect(() => planBundle(board(), cfg({ pcbTraceSpacing: v }))).toThrow(GuidedLanesError)
  })

  test("a bad tap point is a GuidedLanesError", () => {
    for (const q of [{ x: nan, y: 0 }, { x: 0 }, null])
      expect(() => planBundle(board(), cfg({ tapPoints: { a: q as any } }))).toThrow(GuidedLanesError)
    expect(() => planBundle(board(), cfg({ tapPoints: [] as any }))).toThrow(GuidedLanesError)
  })
})

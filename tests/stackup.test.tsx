import { describe, expect, test } from "bun:test"
import { RootCircuit } from "@tscircuit/core"
import {
  dielectricAround,
  guidedLanes,
  normalizeStackup,
  resolveStackup,
  solveGuidedLanes,
  viaBarrelLength,
  type GuidedLanesReport,
  type SimpleRouteJsonInput,
  type StackupInput,
} from "../src"
import { PadRow, laneNames, laneTraces } from "../examples/lib"

/** Four lanes between pad rows on a board with the given props, routed by guidedLanes() with `extra` config. */
async function route(boardProps: Record<string, unknown>, extra: { stackup?: StackupInput; withCircuit?: boolean } = {}) {
  const circuit = new RootCircuit()
  // The schematic has no effect on the PCB and is most of the render on some boards (CROSS-2L: 26 of 27 s).
  circuit.schematicDisabled = true
  let report: GuidedLanesReport | undefined
  const lanes = guidedLanes({
    bundles: [{ bus: "BUS", path: [{ x: -25, y: 0 }, { x: 25, y: 0 }] }],
    onReport: (r) => (report = r),
    ...(extra.withCircuit === false ? {} : { circuit }),
    ...(extra.stackup ? { stackup: extra.stackup } : {}),
  })
  circuit.add(
    <board width="80mm" height="30mm" {...boardProps}>
      <autoroutingphase name="lanes" phaseIndex={1} algorithmFn={lanes} />
      <PadRow name="J1" n={4} x={-30} y={0} />
      <PadRow name="J2" n={4} x={30} y={0} />
      {laneTraces("L", 4, "J1", "J2", undefined, 1)}
      <bus name="BUS" routingPhaseIndex={1} pcbTraceWidth="0.2mm" connections={laneNames("L", 4)} />
    </board>,
  )
  await circuit.renderUntilSettled()
  const cj = circuit.getCircuitJson() as any[]
  const errors = cj.filter((e) => e.type === "pcb_autorouting_error").map((e) => e.message as string)
  return { report, errors, cj }
}

/** JLCPCB's 4-layer 1.6 mm stackup (JLC04161H-3313), as tscircuit core 0.0.2543 writes it (core 0.0.2543 added loss_tangent to dielectrics). */
const JLC4: StackupInput = {
  plated_hole_copper_thickness: 0.018,
  layers: [
    { layer_type: "soldermask", thickness: 0.01524, relative_permittivity: 3.8 },
    { layer_type: "copper", layer: "top", thickness: 0.035 },
    { layer_type: "dielectric", dielectric_type: "prepreg", material_name: "3313 RC57%", thickness: 0.0994, relative_permittivity: 4.1, loss_tangent: 0.015 },
    { layer_type: "copper", layer: "inner1", thickness: 0.0152 },
    { layer_type: "dielectric", dielectric_type: "core", material_name: "NP-155F core", thickness: 1.265, relative_permittivity: 4.42, loss_tangent: 0.015 },
    { layer_type: "copper", layer: "inner2", thickness: 0.0152 },
    { layer_type: "dielectric", dielectric_type: "prepreg", material_name: "3313 RC57%", thickness: 0.0994, relative_permittivity: 4.1, loss_tangent: 0.015 },
    { layer_type: "copper", layer: "bottom", thickness: 0.035 },
    { layer_type: "soldermask", thickness: 0.01524, relative_permittivity: 3.8 },
  ],
}

const TWO: StackupInput = {
  layers: [
    { layer_type: "soldermask", thickness: "15um", relative_permittivity: 3.8 },
    { layer_type: "copper", layer: "top", thickness: "1oz" },
    { layer_type: "dielectric", thickness: "1.5mm", relative_permittivity: 4.5 },
    { layer_type: "copper", layer: "bottom", thickness: "1oz" },
    { layer_type: "soldermask" },
  ],
}

/** Hand-built routing data with no circuit: the stackup can only come from the config. */
const srj = (layerCount: number): SimpleRouteJsonInput => ({
  layerCount,
  minTraceWidth: 0.15,
  obstacles: [],
  connections: [],
  bounds: { minX: -10, maxX: 10, minY: -10, maxY: 10 },
})
const codeOf = (fn: () => unknown) => {
  try {
    fn()
  } catch (e) {
    return (e as { code?: string }).code ?? (e as Error).message
  }
  return "no error"
}
const withLayers = (layers: StackupInput["layers"]): StackupInput => ({ layers })

describe("stackup from tscircuit", () => {
  test("a <board fabricatorPreset> stackup reaches the report through `circuit`", async () => {
    const { report, errors } = await route({ fabricatorPreset: "jlcpcb_standard", layers: 4 })
    expect(errors).toEqual([])
    const s = report!.stackup!
    expect(s.source).toBe("tscircuit")
    expect(s.copperLayers).toEqual(["top", "inner1", "inner2", "bottom"])
    expect(s.platedHoleCopperThickness).toBe(0.018)
    expect(s.board).toEqual({ thickness: 1.6, material: "fr4" })
    expect(s.warnings).toEqual([])
    // Same as JLC04161H-3313, which tscircuit picks for a 4-layer 1.6 mm board.
    expect(s).toEqual({ ...normalizeStackup(JLC4, "tscircuit"), board: s.board })
  })

  test("a config stackup equal to tscircuit's is accepted; a different one is CONFIG_CONFLICT", async () => {
    const same = await route({ fabricatorPreset: "jlcpcb_standard", layers: 4 }, { stackup: JLC4 })
    expect(same.errors).toEqual([])
    expect(same.report!.stackup!.source).toBe("tscircuit")

    const thicker = structuredClone(JLC4)
    ;(thicker.layers[4] as { thickness: number }).thickness = 1.2
    const diff = await route({ fabricatorPreset: "jlcpcb_standard", layers: 4 }, { stackup: thicker })
    expect(diff.errors.join()).toContain("CONFIG_CONFLICT")
    expect(diff.errors.join()).toContain("the dielectric under inner1 is 1.2 mm thick against 1.265 mm")
  })

  test("without a fabricatorPreset tscircuit has no stackup, and the config's is used", async () => {
    const none = await route({})
    expect(none.errors).toEqual([])
    expect(none.report!.stackup).toBeUndefined()

    const ours = await route({}, { stackup: TWO })
    expect(ours.errors).toEqual([])
    const s = ours.report!.stackup!
    expect(s.source).toBe("config")
    expect(s.board).toEqual({ thickness: 1.6, material: "fr4" })
    expect(s.thickness).toBeCloseTo(1.57, 9)
    expect(s.soldermask.map((m) => m.side)).toEqual(["top", "bottom"])
  })

  test("a preset with no template for the board's thickness leaves the config's in use", async () => {
    const { report, errors, cj } = await route({ fabricatorPreset: "jlcpcb_standard", thickness: "1.3mm" }, { stackup: TWO })
    expect(errors).toEqual([])
    expect(cj.some((e) => e.type === "source_property_ignored_warning" && e.property_name === "fabricatorPreset")).toBe(true)
    expect(report!.stackup!.source).toBe("config")
  })

  test("layers far thinner or thicker than the <board> are a warning", async () => {
    const thin = withLayers([
      { layer_type: "copper", layer: "top", thickness: 0.035 },
      { layer_type: "dielectric", thickness: 0.8 },
      { layer_type: "copper", layer: "bottom", thickness: 0.035 },
    ])
    const { report, errors } = await route({}, { stackup: thin })
    expect(errors).toEqual([])
    expect(report!.stackup!.warnings).toEqual(["the stackup's layers add up to 0.87 mm, but the <board> is 1.6 mm thick"])
  })

  test("without `circuit` the router can't see tscircuit's stackup", async () => {
    const { report, errors } = await route({ fabricatorPreset: "jlcpcb_standard" }, { withCircuit: false })
    expect(errors).toEqual([])
    expect(report!.stackup).toBeUndefined()
  })
})

describe("config stackup", () => {
  test("copper count must be the board's layer count", () => {
    expect(codeOf(() => resolveStackup(srj(4), { stackup: TWO }))).toBe("CONFIG_CONFLICT")
    expect(resolveStackup(srj(2), { stackup: TWO })!.copperLayers).toEqual(["top", "bottom"])
    expect(resolveStackup(srj(2), {})).toBeUndefined()
  })

  test("a solve with a mismatched stackup fails before routing", () => {
    expect(codeOf(() => solveGuidedLanes(srj(4), { bundles: [], stackup: TWO }))).toBe("CONFIG_CONFLICT")
  })

  test("units: lengths and copper weight", () => {
    const s = normalizeStackup(TWO, "config")
    expect(s.layers.map((l) => +l.thickness.toFixed(6))).toEqual([0.035, 1.5, 0.035])
    expect(s.soldermask[0]!.thickness).toBeCloseTo(0.015, 9)
  })

  test.each([
    ["no layers", withLayers([])],
    ["copper on copper", withLayers([{ layer_type: "copper", layer: "top", thickness: 0.035 }, { layer_type: "copper", layer: "bottom", thickness: 0.035 }])],
    ["wrong names", withLayers([{ layer_type: "copper", layer: "bottom", thickness: 0.035 }, { layer_type: "dielectric", thickness: 1 }, { layer_type: "copper", layer: "top", thickness: 0.035 }])],
    ["zero thickness", withLayers([{ layer_type: "copper", layer: "top", thickness: 0 }, { layer_type: "dielectric", thickness: 1 }, { layer_type: "copper", layer: "bottom", thickness: 0.035 }])],
    ["dielectric first", withLayers([{ layer_type: "dielectric", thickness: 1 }, { layer_type: "copper", layer: "top", thickness: 0.035 }])],
    ["ends on dielectric", withLayers([{ layer_type: "copper", layer: "top", thickness: 0.035 }, { layer_type: "dielectric", thickness: 1 }])],
    ["Dk under 1", withLayers([{ layer_type: "copper", layer: "top", thickness: 0.035 }, { layer_type: "dielectric", thickness: 1, relative_permittivity: 0.5 }, { layer_type: "copper", layer: "bottom", thickness: 0.035 }])],
    ["soldermask inside", withLayers([{ layer_type: "copper", layer: "top", thickness: 0.035 }, { layer_type: "soldermask" }, { layer_type: "dielectric", thickness: 1 }, { layer_type: "copper", layer: "bottom", thickness: 0.035 }])],
    ["bad unit", withLayers([{ layer_type: "copper", layer: "top", thickness: "3parsec" }, { layer_type: "dielectric", thickness: 1 }, { layer_type: "copper", layer: "bottom", thickness: 0.035 }])],
  ] as [string, StackupInput][])("%s is INVALID_STACKUP", (_, input) => {
    expect(codeOf(() => normalizeStackup(input, "config"))).toBe("INVALID_STACKUP")
  })
})

describe("stackup queries", () => {
  const s = normalizeStackup(JLC4, "config")

  test("via barrel length, face to face", () => {
    expect(viaBarrelLength(s, "top", "bottom")).toBeCloseTo(s.thickness, 9)
    expect(viaBarrelLength(s, "top", "inner1")).toBeCloseTo(0.035 + 0.0994 + 0.0152, 9)
    expect(viaBarrelLength(s, "inner2", "inner1")).toBeCloseTo(0.0152 + 1.265 + 0.0152, 9)
    expect(() => viaBarrelLength(s, "top", "inner3")).toThrow("no copper layer inner3")
  })

  test("dielectric around a layer: microstrip outside, stripline inside", () => {
    expect(dielectricAround(s, "top")).toEqual({ below: { height: 0.0994, relativePermittivity: 4.1, copper: "inner1" } })
    const inner = dielectricAround(s, "inner1")
    expect(inner.above).toEqual({ height: 0.0994, relativePermittivity: 4.1, copper: "top" })
    expect(inner.below!.height).toBeCloseTo(1.265, 9)
    expect(inner.below!.copper).toBe("inner2")
    // Thickness-weighted Dk across two dielectrics; none when any lacks one.
    const mixed = normalizeStackup(
      withLayers([
        { layer_type: "copper", layer: "top", thickness: 0.035 },
        { layer_type: "dielectric", thickness: 0.1, relative_permittivity: 4 },
        { layer_type: "dielectric", thickness: 0.3, relative_permittivity: 4.4 },
        { layer_type: "copper", layer: "bottom", thickness: 0.035 },
      ]),
      "config",
    )
    expect(dielectricAround(mixed, "top").below!.relativePermittivity).toBeCloseTo(4.3, 9)
    const noDk = normalizeStackup(withLayers([{ layer_type: "copper", layer: "top", thickness: 0.035 }, { layer_type: "dielectric", thickness: 1 }, { layer_type: "copper", layer: "bottom", thickness: 0.035 }]), "config")
    expect(dielectricAround(noDk, "bottom")).toEqual({ above: { height: 1, copper: "top" } })
  })
})

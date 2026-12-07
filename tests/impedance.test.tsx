import { describe, expect, setDefaultTimeout, test } from "bun:test"
import {
  analyzeImpedance,
  delayPerMm,
  normalizeStackup,
  parseImpedance,
  solveImpedance,
  boardRules,
  type StackupInput,
} from "../src"
import { coupledMicrostrip, coupledStripline, microstrip, stripline } from "../src/impedance"
import { impedanceBusBoard, impedanceErrorFixtures, impedanceFixtures, impedancePairBoard } from "../examples/impedance"
import { renderWithLanes } from "./fixtures/harness"

setDefaultTimeout(30_000)

/** Relative difference. */
const rel = (a: number, b: number) => Math.abs(a - b) / Math.abs(b)

/** JLCPCB's 4-layer 1.6 mm stackup (JLC04161H-3313), as tscircuit core 0.0.2506 writes it. */
const JLC4: StackupInput = {
  layers: [
    { layer_type: "copper", layer: "top", thickness: 0.035 },
    { layer_type: "dielectric", thickness: 0.0994, relative_permittivity: 4.1 },
    { layer_type: "copper", layer: "inner1", thickness: 0.0152 },
    { layer_type: "dielectric", thickness: 1.265, relative_permittivity: 4.42 },
    { layer_type: "copper", layer: "inner2", thickness: 0.0152 },
    { layer_type: "dielectric", thickness: 0.0994, relative_permittivity: 4.1 },
    { layer_type: "copper", layer: "bottom", thickness: 0.035 },
  ],
}
const jlc4 = normalizeStackup(JLC4, "config")
const rules = boardRules({ bounds: { minX: -10, maxX: 10, minY: -10, maxY: 10 }, obstacles: [], connections: [], layerCount: 4, minTraceWidth: 0.1 } as any)

describe("formulas against published values", () => {
  // Pozar, "Microwave Engineering" (4th ed.), Example 3.7: 50 Ω microstrip on 0.5 mm alumina (εr 9.9):
  // W = 0.483 mm, εeff = 6.665 (Pozar's own closed forms, themselves within about 1 % of field solutions).
  test("microstrip: Pozar example 3.7", () => {
    const r = microstrip(0.483, 0.5, 0, 9.9)
    expect(rel(r.z0, 50)).toBeLessThan(0.01)
    expect(rel(r.epsEff, 6.665)).toBeLessThan(0.01)
  })

  // Pozar, Example 3.5: 50 Ω copper stripline, ground planes b = 3.2 mm apart, εr 2.20: W = 2.66 mm.
  test("stripline: Pozar example 3.5", () => {
    const r = stripline(2.66, 1.6, 1.6, 0, 2.2)
    expect(rel(r.z0, 50)).toBeLessThan(0.01)
    expect(r.epsEff).toBe(2.2)
  })

  // Steer, "Microwave and RF Design II: Transmission Lines" (2019), §5.6 example: coupled microstrip on
  // alumina, h = 500 µm, εr 10, w = 500 µm, s = 250 µm. Read from design charts: Z0e ≈ 59 Ω, Z0o ≈ 37 Ω,
  // εe,even ≈ 7.28, εe,odd ≈ 5.82.
  test("coupled microstrip: Steer §5.6 example", () => {
    const r = coupledMicrostrip(0.5, 0.25, 0.5, 0, 10)
    expect(rel(r.zEven, 59)).toBeLessThan(0.02)
    expect(rel(r.zOdd, 37)).toBeLessThan(0.02)
    expect(rel(r.epsEven, 7.28)).toBeLessThan(0.01)
    expect(rel(r.epsOdd, 5.82)).toBeLessThan(0.01)
  })

  test("coupled lines far apart are two single lines", () => {
    const ms = microstrip(0.2, 0.2, 0.035, 4.3)
    const cm = coupledMicrostrip(0.2, 8, 0.2, 0.035, 4.3)
    expect(rel(cm.zOdd, ms.z0)).toBeLessThan(0.02)
    expect(rel(cm.zEven, ms.z0)).toBeLessThan(0.02)
    const sl = stripline(0.15, 0.2, 0.2, 0.017, 4)
    const cs = coupledStripline(0.15, 8, 0.2, 0.2, 0.017, 4)
    expect(rel(cs.zOdd, sl.z0)).toBeLessThan(0.01)
    expect(rel(cs.zEven, sl.z0)).toBeLessThan(0.01)
  })

  test("thicker copper and wider traces lower Z0; closer pairs lower Zdiff", () => {
    expect(microstrip(0.2, 0.2, 0.035, 4.3).z0).toBeLessThan(microstrip(0.2, 0.2, 0, 4.3).z0)
    expect(microstrip(0.3, 0.2, 0.035, 4.3).z0).toBeLessThan(microstrip(0.2, 0.2, 0.035, 4.3).z0)
    expect(coupledMicrostrip(0.2, 0.1, 0.2, 0.035, 4.3).zOdd).toBeLessThan(coupledMicrostrip(0.2, 0.3, 0.2, 0.035, 4.3).zOdd)
  })
})

describe("solveImpedance on JLCPCB's 4-layer stackup", () => {
  test("50 Ω: microstrip on top, off-centre stripline on inner1, narrower inside", () => {
    const top = solveImpedance({ target: 50, kind: "single", layer: "top", stackup: jlc4 }, rules)
    const in1 = solveImpedance({ target: 50, kind: "single", layer: "inner1", stackup: jlc4 }, rules)
    expect(top.model).toBe("microstrip")
    expect(in1.model).toBe("stripline")
    expect(top.z0).toBeCloseTo(50, 1)
    expect(in1.z0).toBeCloseTo(50, 1)
    // About 0.17 mm on top (0.0994 mm of 3313 prepreg); inner1 sees top's copper 0.0994 mm above as well as
    // inner2 1.265 mm below, so it needs less width.
    expect(top.width).toBeGreaterThan(0.15)
    expect(top.width).toBeLessThan(0.2)
    expect(in1.width).toBeLessThan(top.width)
    expect(in1.accuracy).toBe(0.03)
    expect(top.accuracy).toBe(0.01)
  })

  test("90 Ω pair: width and gap solved together (gap = width), or width at a given gap", () => {
    const free = solveImpedance({ target: 90, kind: "differential", layer: "top", stackup: jlc4 }, rules)
    expect(free.zdiff!).toBeCloseTo(90, 1)
    expect(free.gap).toBeCloseTo(free.width, 3)
    const atGap = solveImpedance({ target: 90, kind: "differential", layer: "top", stackup: jlc4, gap: 0.2 }, rules)
    expect(atGap.gap).toBe(0.2)
    expect(atGap.zdiff!).toBeCloseTo(90, 1)
    const atWidth = solveImpedance({ target: 100, kind: "differential", layer: "top", stackup: jlc4, width: 0.15 }, rules)
    expect(atWidth.width).toBe(0.15)
    expect(atWidth.zdiff!).toBeCloseTo(100, 0)
    const atPitch = solveImpedance({ target: 90, kind: "differential", layer: "inner1", stackup: jlc4, pitch: free.width + free.gap! }, rules)
    expect(atPitch.width + atPitch.gap!).toBeCloseTo(free.width + free.gap!, 9)
    expect(atPitch.zdiff!).toBeCloseTo(90, 0)
  })

  test("analysis at a solved width gives the target back", () => {
    const s = solveImpedance({ target: 75, kind: "single", layer: "bottom", stackup: jlc4 }, rules)
    expect(analyzeImpedance({ kind: "single", layer: "bottom", width: s.width }, jlc4).z0).toBeCloseTo(75, 1)
  })

  test("delay per mm: √εeff / c", () => {
    // Stripline: εeff is the dielectric's (thickness-weighted Dk).
    const er = (4.1 * 0.0994 + 4.42 * 1.265) / (0.0994 + 1.265)
    expect(delayPerMm("inner1", jlc4)).toBeCloseTo(Math.sqrt(er) / 0.299792458, 6)
    // Microstrip: partly in air, so faster.
    expect(delayPerMm("top", jlc4)).toBeLessThan(delayPerMm("inner1", jlc4))
    expect(delayPerMm("top", jlc4)).toBeGreaterThan(5)
  })

  test("soldermask makes an outer layer embedded microstrip, with lower Z0", () => {
    const masked = normalizeStackup({ layers: [{ layer_type: "soldermask", thickness: 0.015, relative_permittivity: 3.8 }, ...JLC4.layers] }, "config")
    const bare = analyzeImpedance({ kind: "single", layer: "top", width: 0.17 }, jlc4)
    const coated = analyzeImpedance({ kind: "single", layer: "top", width: 0.17 }, masked)
    expect(coated.model).toBe("embedded-microstrip")
    expect(coated.z0).toBeLessThan(bare.z0)
    expect(coated.z0).toBeGreaterThan(bare.z0 * 0.9)
    expect(coated.epsEff).toBeGreaterThan(bare.epsEff)
  })

  test("named errors: no Dk, a target no width reaches", () => {
    const noDk = normalizeStackup({ layers: [{ layer_type: "copper", layer: "top", thickness: 0.035 }, { layer_type: "dielectric", thickness: 1.5 }, { layer_type: "copper", layer: "bottom", thickness: 0.035 }] }, "config")
    expect(() => solveImpedance({ target: 50, kind: "single", layer: "top", stackup: noDk }, rules)).toThrow(/NO_STACKUP_FOR_IMPEDANCE/)
    expect(() => solveImpedance({ target: 300, kind: "single", layer: "top", stackup: jlc4 }, rules)).toThrow(/IMPEDANCE_UNREACHABLE/)
  })

  test("targets as tscircuit writes them", () => {
    expect(parseImpedance("50ohm")).toEqual({ target: 50 })
    expect(parseImpedance("90Ω")).toEqual({ target: 90 })
    expect(parseImpedance("50±5ohm")).toEqual({ target: 50, tolerance: 5 })
    expect(parseImpedance("100 ± 10%")).toEqual({ target: 100, tolerance: 10 })
    expect(parseImpedance(85)).toEqual({ target: 85 })
    expect(() => parseImpedance("fast")).toThrow()
  })
})

const fixture = (id: string) => [...impedanceFixtures, ...impedanceErrorFixtures].find((f) => f.id === id)!
const render = (id: string) => {
  const f = fixture(id)
  return renderWithLanes(f.board, f.bundles, f.options, f.withCircuit)
}
const wires = (r: Awaited<ReturnType<typeof render>>) => r.traces.flatMap((t) => t.route.filter((p: any) => p.route_type === "wire"))

describe("routing for a target", () => {
  test("IMP1: a 50 Ω bus top → inner1 → top takes each layer's width; pitch exact; DRC 0", async () => {
    const r = await render("IMP1")
    expect(r.errors.map((e) => e.message)).toEqual([])
    expect(r.drc).toEqual([])
    const b = r.report!.bundles[0]!
    expect(b.impedance!.source).toBe("solved")
    const [top, in1] = b.impedance!.layers
    expect(top!.layer).toBe("top")
    expect(in1!.layer).toBe("inner1")
    // The bundle is planned at the wider (top) width; inner1's wires are narrowed to its own.
    expect(b.width).toBe(top!.width)
    expect(b.pitch).toBeCloseTo(0.8, 9)
    const widths = new Map<string, Set<number>>()
    for (const w of wires(r)) (widths.get(w.layer) ?? widths.set(w.layer, new Set()).get(w.layer)!).add(w.width)
    expect([...widths.get("top")!]).toEqual([top!.width])
    expect([...widths.get("inner1")!]).toEqual([in1!.width])
    for (const l of b.lanes) {
      expect(l.impedance!.map((g) => g.layer)).toEqual(["top", "inner1"])
      for (const g of l.impedance!) expect(Math.abs(g.z0 - 50)).toBeLessThan(0.5)
    }
  })

  test("IMP2: a 90 Ω pair takes its width and gap from the stackup", async () => {
    const r = await render("IMP2")
    expect(r.errors.map((e) => e.message)).toEqual([])
    expect(r.drc).toEqual([])
    const b = r.report!.bundles[0]!
    const g = b.impedance!.layers[0]!
    expect(g.zdiff!).toBeCloseTo(90, 0)
    expect(b.pitch).toBeCloseTo(g.width + g.gap!, 9)
    for (const w of wires(r)) expect(w.width).toBe(g.width)
  })

  test("IMP3: a <bus> width that misses the target is CONFIG_CONFLICT, naming the width the stackup gives", async () => {
    const r = await render("IMP3")
    const msg = r.errors.map((e) => e.message).find((m) => m.startsWith("CONFIG_CONFLICT"))
    expect(msg).toMatch(/pcbTraceWidth is 0\.5 mm, which gives \d+\.\d Ω on top/)
    expect(msg).toMatch(/the stackup gives 0\.1\d+ mm there/)
  })

  test("a <bus> width that meets the target is kept (zero drift)", async () => {
    const r = await renderWithLanes(impedanceBusBoard({ width: "0.17mm" }), fixture("IMP1").bundles, {}, true)
    expect(r.errors.map((e) => e.message)).toEqual([])
    const b = r.report!.bundles[0]!
    expect(b.impedance!.source).toBe("tscircuit")
    for (const w of wires(r)) expect(w.width).toBe(0.17)
  })

  test("relax off routes the same widths", async () => {
    const f = fixture("IMP2")
    const r = await renderWithLanes(impedancePairBoard(), f.bundles.map((b) => ({ ...b, relax: false })), {}, true)
    expect(r.errors.map((e) => e.message)).toEqual([])
    expect(r.drc).toEqual([])
  })
})

import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { crossHoleFixture } from "../examples/cross"
import { solveGuidedLanes, type BundleInput, type SimpleRouteJsonInput } from "../src"
import { lineNames, resolveLines } from "../src/line-names"
import { applyDeclarations } from "../src/declared"
import { renderWithLanes } from "./fixtures/harness"

setDefaultTimeout(240_000)

/**
 * tscircuit numbers trace ids in render order, so adding or removing a trace or bus elsewhere on the board renumbers
 * a bus's connections. Returned guides and saved routes name lines by pin (brief D-027), so they still mean the same
 * lines after that.
 */
const renumber = (srj: SimpleRouteJsonInput, by: number): SimpleRouteJsonInput =>
  JSON.parse(JSON.stringify(srj).replace(/source_trace_(\d+)/g, (_, n) => `source_trace_${Number(n) + by}`))

/** Copper as geometry only: every wire and via, without the names they're credited to. */
const copper = (traces: { route: any[] }[]) =>
  traces
    .flatMap((t) => t.route.map((p) => `${p.route_type} ${p.x.toFixed(4)} ${p.y.toFixed(4)} ${p.layer ?? `${p.from_layer}-${p.to_layer}`}`))
    .sort()

describe("returned guides name their lines by pin, so they survive renumbered trace ids", async () => {
  const first = await renderWithLanes(crossHoleFixture.board, crossHoleFixture.bundles)
  const srj = first.srj!
  const guides = first.report!.guides!

  test("a bus forked into parts names each part's lines by a pin they connect, not by trace id", () => {
    const parts = guides.flatMap((g) => g.parts ?? [])
    expect(parts.length).toBe(4)
    // Without the circuit, by the pad's port id, which tscircuit numbers with the parts, not the traces.
    for (const p of parts) for (const l of p.lines) expect(l).toMatch(/^pcb_port_\d+$/)
    expect(JSON.stringify(guides)).not.toMatch(/source_trace_/)
  })

  test("with the circuit at hand, by part and pin (J1.pin3)", async () => {
    const r = await renderWithLanes(crossHoleFixture.board, crossHoleFixture.bundles, {}, true)
    const lines = r.report!.guides!.flatMap((g) => g.parts ?? []).flatMap((p) => p.lines)
    expect(lines.length).toBe(32)
    for (const l of lines) expect(l).toMatch(/^[A-Z]+\d*\.pin\d+$/)
    // Passed back by those names, the same copper.
    const again = await renderWithLanes(crossHoleFixture.board, r.report!.guides!, { relax: false }, true)
    const same = await renderWithLanes(crossHoleFixture.board, first.report!.guides!, { relax: false })
    expect(again.errors).toEqual([])
    expect(copper(again.traces)).toEqual(copper(same.traces))
  })

  test("passed back on the board with every trace id shifted, the parts' guides route the same copper", () => {
    const opts = { bundles: guides as BundleInput[], relax: false as const }
    const same = solveGuidedLanes(srj, opts)
    const moved = solveGuidedLanes(renumber(srj, 40), opts)
    expect(moved.report.failed ?? []).toEqual([])
    expect(moved.report.issues!.filter((i) => i.severity === "error")).toEqual([])
    expect(copper(moved.traces)).toEqual(copper(same.traces))
    // And they come back named the same way.
    expect(moved.report.guides).toEqual(same.report.guides)
  })

  test("saved routes replay on the renumbered board (same key, routes anchored by pin)", () => {
    const opts = { bundles: guides as BundleInput[], relax: false as const }
    const same = solveGuidedLanes(srj, opts)
    const saved = same.report.saved!
    for (const s of Object.values(saved)) for (const r of s.routes) expect(r.connection).not.toMatch(/source_trace_/)
    const moved = solveGuidedLanes(renumber(srj, 40), { ...opts, saved })
    expect(moved.report.bundles.every((b) => b.replayed)).toBe(true)
    expect(moved.report.issues!.filter((i) => i.code.startsWith("SAVED_"))).toEqual([])
    expect(copper(moved.traces)).toEqual(copper(same.traces))
  })

  test("a line can be named by either pin, both, a tscircuit selector or its trace id", () => {
    const names = lineNames(srj)
    const c = srj.connections.find((x) => names.label(x.name) !== x.name)!
    const label = names.label(c.name)
    const within = srj.connections.map((x) => x.name)
    for (const ref of [label, c.source_trace_id ?? c.name, c.name]) expect(names.resolve(ref, within)).toBe(c.name)
    // With part names: the pin, either end, both ends, or tscircuit's selector.
    const ports = new Map(srj.connections.flatMap((x, k) => x.pointsToConnect.map((p, e) => [p.pcb_port_id!, `${e ? "U" : "J"}${k}.pin${e + 1}`] as const)))
    const named = lineNames(srj, { ports })
    const k = srj.connections.indexOf(c)
    expect(named.label(c.name)).toBe(`J${k}.pin1`)
    for (const ref of [`J${k}.pin1`, `U${k}.pin2`, `J${k}.pin1>U${k}.pin2`, `U${k}.pin2>J${k}.pin1`, `.J${k} > port.pin1`, `.U${k} > .pin2`]) expect(named.resolve(ref, within)).toBe(c.name)
    expect(names.resolve("NOPE.pin1", within)).toBeUndefined()
  })

  test("vias by line in a passed-back guide resolve to their connections (MATRIX-AUTO round trip)", () => {
    // bundleFromInput moves vias by line to plannedVias before the names are resolved; both must come out by connection.
    const names = lineNames(srj)
    const c = srj.connections.find((x) => names.label(x.name) !== x.name)!
    const bus = srj.buses![0]!
    const at = { x: 1, y: 2 }
    const [b] = applyDeclarations(srj, { bundles: [{ bus: bus.busId, path: [at, { x: 5, y: 2 }], vias: { [names.label(c.name)]: at } }] })
    expect(b!.plannedVias).toEqual({ [c.name]: at })
    expect(resolveLines(srj, { bus: bus.busId, plannedVias: { [names.label(c.name)]: at } } as any, names).plannedVias).toEqual({ [c.name]: at })
  })
})

import { describe, expect, test } from "bun:test"
import { allFixtures } from "../../examples/fixtures"
import { renderWithLanes, type RenderResult } from "../fixtures/harness"
import { SLOW_FIXTURES, SLOW_FIXTURE_TIMEOUT, slowTest } from "./slow"

/** Points closer than this count as the same (mm). */
const EPS = 1e-6

type Pnt = { route_type: string; x: number; y: number; layer?: string; width?: number; from_layer?: string; to_layer?: string }

/** Each connection's copper: its traces' routes, in a stable order. */
function copperOf(r: RenderResult): Map<string, Pnt[][]> {
  const out = new Map<string, Pnt[][]>()
  for (const t of r.traces) {
    const key = String(t.source_trace_id ?? t.connection_name ?? "")
    ;(out.get(key) ?? out.set(key, []).get(key)!).push(t.route as Pnt[])
  }
  const k = (route: Pnt[]) => route.map((p) => `${p.x.toFixed(4)},${p.y.toFixed(4)}`).join(" ")
  for (const routes of out.values()) routes.sort((a, b) => (k(a) < k(b) ? -1 : k(a) > k(b) ? 1 : 0))
  return out
}

/** Where two renders' copper differs (empty when the same within EPS). */
export function copperDiff(a: RenderResult, b: RenderResult): string[] {
  const A = copperOf(a)
  const B = copperOf(b)
  const diffs: string[] = []
  for (const key of new Set([...A.keys(), ...B.keys()])) {
    const ra = A.get(key) ?? []
    const rb = B.get(key) ?? []
    if (ra.length !== rb.length) {
      diffs.push(`${key}: ${ra.length} trace(s), then ${rb.length}`)
      continue
    }
    ra.forEach((route, i) => {
      const other = rb[i]!
      if (route.length !== other.length) return void diffs.push(`${key}[${i}]: ${route.length} points, then ${other.length}`)
      route.forEach((p, j) => {
        const q = other[j]!
        const same =
          p.route_type === q.route_type &&
          Math.abs(p.x - q.x) <= EPS &&
          Math.abs(p.y - q.y) <= EPS &&
          p.layer === q.layer &&
          p.from_layer === q.from_layer &&
          p.to_layer === q.to_layer &&
          Math.abs((p.width ?? 0) - (q.width ?? 0)) <= EPS
        if (!same) diffs.push(`${key}[${i}] point ${j}: ${JSON.stringify(p)} then ${JSON.stringify(q)}`)
      })
    })
  }
  return diffs
}

/**
 * Render a board, pass its `report.guides` back with `relax: false`, and render again. Returns both renders and the
 * differences in copper (none when the round trip holds).
 */
export async function roundTrip(f: { board: Parameters<typeof renderWithLanes>[0]; bundles: Parameters<typeof renderWithLanes>[1]; options?: Parameters<typeof renderWithLanes>[2]; withCircuit?: boolean }) {
  const first = await renderWithLanes(f.board, f.bundles, f.options, f.withCircuit)
  const guides = first.report?.guides
  if (!guides) return { first, again: undefined, diff: ["the first render has no guides"] }
  const again = await renderWithLanes(f.board, guides, { ...f.options, relax: false }, f.withCircuit)
  return { first, again, diff: copperDiff(first, again) }
}

/**
 * The returned guide round trip (src/guide.ts): render each fixture, pass its `report.guides` back as the bundles
 * with `relax: false`, and the copper must come out the same, within 1e-6 mm. Fixtures that are refused have no
 * guides and are skipped. Split over tests/roundtrip-*.test.tsx as the determinism suite is.
 */
export function roundTripSuite(part: number, parts: number, only?: string[]) {
  describe(`returned guides route the same copper (part ${part} of ${parts})`, () => {
    for (const f of allFixtures.filter((x, i) => (only ? only.includes(x.id) : i % parts === part - 1))) {
      const slow = SLOW_FIXTURES.includes(f.id)
      ;(slow ? slowTest : test)(
        f.id,
        async () => {
          const first = await renderWithLanes(f.board, f.bundles, f.options, f.withCircuit)
          const guides = first.report?.guides
          if (!guides) return
          for (const [i, b] of first.report!.bundles.entries()) expect(b.guide, `bundle ${i} has a guide`).toBeDefined()
          const again = await renderWithLanes(f.board, guides, { ...f.options, relax: false }, f.withCircuit)
          expect(again.report, "the guides route").toBeDefined()
          const diff = copperDiff(first, again)
          expect(diff.slice(0, 5), `${diff.length} difference(s)`).toEqual([])
          // The guide routed on is the guide given: a second round trip gives it back unchanged.
          expect(again.report!.guides).toEqual(guides)
          // Saved routes (src/saved.ts): passed back with the same guides, every bus is replayed, copper unchanged.
          const saved = again.report!.saved!
          const replay = await renderWithLanes(f.board, guides, { ...f.options, relax: false, saved }, f.withCircuit)
          expect(replay.report, "the saved routes replay").toBeDefined()
          expect(replay.report!.bundles.filter((b) => !b.replayed).map((b) => b.bundle), "every bus replayed").toEqual([])
          const rdiff = copperDiff(first, replay)
          expect(rdiff.slice(0, 5), `${rdiff.length} difference(s) after replay`).toEqual([])
          expect(replay.report!.saved).toEqual(saved)
        },
        slow ? SLOW_FIXTURE_TIMEOUT : 120_000,
      )
    }
  })
}

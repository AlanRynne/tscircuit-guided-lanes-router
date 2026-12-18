import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { readFileSync } from "node:fs"
import Ajv from "ajv"
import { autoPathBoard, autoPathBundles, autoPathViasBoard } from "../examples/auto-path"
import { lanesPhase } from "../examples/lib"
import { guidedLanes, solveGuidedLanes, type BundleInput } from "../src"
import { checkBoard, summary } from "../src/cli"

setDefaultTimeout(240_000)

const validate = new Ajv({ allErrors: true, strict: false }).compile(JSON.parse(readFileSync("schema/lanes-file.schema.json", "utf8")))

/** A path: "auto" board with its lanes phase on these guides. */
const boardOf = (make: typeof autoPathBoard, bundles: BundleInput[]) => {
  const phase = guidedLanes({ bundles })
  return make(lanesPhase(phase))
}

describe("design time (D-025)", () => {
  for (const [id, make] of [
    ["AUTO-PATH", autoPathBoard],
    ["AUTO-PATH-VIAS", autoPathViasBoard],
  ] as const)
    test(`${id}: check writes the guide's grade and runners-up that route, each a different guide`, async () => {
      const file = await checkBoard(boardOf(make, autoPathBundles({ path: "auto" })))
      expect(validate(file)).toBe(true)
      const e = file.buses.BUS!
      expect(e.status).toBe("routed")
      expect(e.quality?.grade).toMatch(/[A-F]/)
      expect(e.candidates?.length).toBeGreaterThan(0)
      expect(e.candidates!.length).toBeLessThanOrEqual(2)
      const scores = e.candidates!.map((c) => c.quality.score)
      expect([...scores].sort((a, b) => b - a)).toEqual(scores)
      const paths = [e.guide, ...e.candidates!.map((c) => c.guide)].map((g) => JSON.stringify(g.path))
      expect(new Set(paths).size).toBe(paths.length)
      expect(summary(file).some((l) => l.startsWith("  candidate 1:"))).toBe(true)
      // Taking a runner-up: put its guide in the bus's entry. It routes, to the grade it was listed with.
      for (const c of e.candidates!) {
        expect(c.guide.path).not.toBe("auto")
        const again = await checkBoard(boardOf(make, [c.guide]), { candidates: 0 })
        expect(again.buses.BUS!.status).toBe("routed")
        expect(again.buses.BUS!.quality?.score).toBe(c.quality.score)
        expect(again.buses.BUS!.candidates).toBeUndefined()
      }
    })

  test("a build (no candidates asked) routes once and reports none", async () => {
    const file = await checkBoard(boardOf(autoPathBoard, autoPathBundles({ path: "auto" })), { candidates: 0 })
    expect(file.buses.BUS!.candidates).toBeUndefined()
    expect(file.buses.BUS!.quality).toBeDefined()
  })

  test("candidates leave the router's pick unchanged (srj12 sample 007)", () => {
    const srj = JSON.parse(readFileSync(new URL("./fixtures/srj12-sample007.json", import.meta.url), "utf8"))
    const bundles = [{ bus: srj.buses[0].busId, path: "auto" as const, maxUncoupled: "15mm" }]
    const a = solveGuidedLanes(srj, { bundles })
    const b = solveGuidedLanes(srj, { bundles, candidates: 2 })
    expect(b.report.guides).toEqual(a.report.guides)
    expect(a.report.bundles[0]!.candidates).toBeUndefined()
  })
})

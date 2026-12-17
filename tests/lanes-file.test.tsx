import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { readFileSync } from "node:fs"
import Ajv from "ajv"
import { createGenerator } from "ts-json-schema-generator"
import { crossBundles, crossHoleEdgeFixture } from "../examples/cross"
import { lanesPhase } from "../examples/lib"
import { guidedLanes, type BundleInput } from "../src"
import { checkBoard, lanesPathOf, summary } from "../src/cli"
import { guidesOf, type LanesFile } from "../src/lanes-file"

setDefaultTimeout(240_000)

const SCHEMA = "schema/lanes-file.schema.json"
const schema = JSON.parse(readFileSync(SCHEMA, "utf8"))
const validate = new Ajv({ allErrors: true, strict: false }).compile(schema)

/** The CROSS-HOLE-EDGE board with its lanes phase on these guides. */
const board = (bundles: BundleInput[]) => {
  const phase = guidedLanes({ bundles })
  return crossHoleEdgeFixture.board(lanesPhase(phase), phase)
}

/** H can't fit past the hole as drawn (around: false); V routes. */
const broken = crossBundles.map((b) => (b.bus === "H" ? { ...b, around: false } : b))

describe("lanes file", () => {
  test("the committed JSON Schema is generated from the types (run `bun run schema` after changing them)", () => {
    const fresh = createGenerator({ path: "src/lanes-file.ts", type: "LanesFile", skipTypeCheck: true }).createSchema("LanesFile")
    expect(JSON.parse(JSON.stringify(fresh))).toEqual(schema)
  })

  test("lanesPathOf puts the file beside the board", () => {
    expect(lanesPathOf("boards/main.tsx")).toBe("boards/main.lanes.json")
    expect(lanesPathOf("examples/E1.circuit.tsx")).toBe("examples/E1.lanes.json")
  })

  test("check: one entry per bus with status, guide and issues, valid against the schema", async () => {
    const file = await checkBoard(board(broken))
    expect(validate(file)).toBe(true)
    expect(Object.keys(file.buses)).toEqual(["H", "V"])
    expect(file.buses.H!.status).toBe("failed")
    expect(file.buses.V!.status).toBe("routed")
    expect(file.buses.H!.issues[0]).toMatchObject({ id: "H-1", severity: "error", code: "BUNDLE_DOES_NOT_FIT" })
    expect(file.buses.H!.guide).toMatchObject({ bus: "H", around: false })
    expect(summary(file)).toContain("H: failed")
    // Every mechanical fix changes the guide (a two-point guide's straight can't move, so no shift fix is offered).
    for (const f of file.buses.H!.issues[0]!.fixes) if (f.kind === "mechanical") expect(f.guide).not.toEqual(file.buses.H!.guide)
  })

  test("fix loop: applying only mechanical fixes gets every bus routed (here in one round)", async () => {
    let file: LanesFile = await checkBoard(board(broken))
    let rounds = 0
    const errors = (f: LanesFile) => Object.values(f.buses).flatMap((e) => e.issues.filter((i) => i.severity === "error"))
    while (errors(file).length && rounds < 3) {
      for (const e of Object.values(file.buses)) {
        const fix = e.issues.flatMap((i) => (i.severity === "error" ? i.fixes : [])).find((f) => f.kind === "mechanical")
        if (fix?.kind === "mechanical") e.guide = fix.guide
      }
      file = await checkBoard(board(guidesOf(file)))
      rounds++
    }
    expect(validate(file)).toBe(true)
    expect(errors(file)).toEqual([])
    expect(Object.values(file.buses).every((e) => e.status === "routed")).toBe(true)
    expect(rounds).toBe(1)
  })
})

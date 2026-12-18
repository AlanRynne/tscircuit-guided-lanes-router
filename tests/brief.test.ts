import { describe, expect, test } from "bun:test"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { ERROR_CODES } from "../src/errors"
import { WARNING_CODES } from "../src/issues"

/**
 * The project brief (brief/) is the source of truth for what the product is and why. These checks fail when it
 * drifts from the code: see brief/README.md, "Keeping it in sync".
 */

const BRIEF = "brief"
const files = readdirSync(BRIEF).filter((f) => f.endsWith(".md"))
const read = (f: string) => readFileSync(join(BRIEF, f), "utf8")
const flow = read("flow.md")
const decisions = read("decisions.md")

describe("project brief stays in sync with the code", () => {
  test("every file path the brief names exists", () => {
    const missing: string[] = []
    for (const f of files)
      for (const m of read(f).matchAll(/\b((?:src|tests|schema|scripts|examples|docs|bench)\/[\w./-]+\.(?:ts|tsx|json|md))\b/g))
        if (!existsSync(m[1]!)) missing.push(`${f}: ${m[1]}`)
    expect(missing).toEqual([])
  })

  test("flow.md describes every field of the lanes file", () => {
    const schema = JSON.parse(readFileSync("schema/lanes-file.schema.json", "utf8"))
    const fields = [...Object.keys(schema.definitions.LanesFile.properties), ...Object.keys(schema.definitions.LanesEntry.properties)]
    expect(fields.filter((k) => !flow.includes(`\`${k}\``))).toEqual([])
  })

  test("flow.md lists every issue code", () => {
    const codes = [...Object.keys(ERROR_CODES), ...Object.keys(WARNING_CODES)]
    expect(codes.filter((c) => !flow.includes(`\`${c}\``))).toEqual([])
  })

  test("decisions have unique ids and dates, and the code they name exists", () => {
    const heads = [...decisions.matchAll(/^### (D-\d{3}) · (\d{4}-\d{2}-\d{2}) · .+ · (in force|agreed|superseded by D-\d{3})$/gm)]
    const all = [...decisions.matchAll(/^### .*$/gm)].map((m) => m[0])
    expect(all.length).toBeGreaterThan(0)
    expect(heads.length, `malformed headings: ${all.filter((h) => !heads.some((m) => m[0] === h)).join(" | ")}`).toBe(all.length)
    const ids = heads.map((m) => m[1])
    expect(new Set(ids).size).toBe(ids.length)
    // Every D-n the brief refers to is a decision.
    for (const f of files) for (const m of read(f).matchAll(/\bD-\d{3}\b/g)) expect(ids, `${f} names ${m[0]}`).toContain(m[0])
  })

  test("retired features stay out of the code", () => {
    const rows = [...decisions.matchAll(/^\| (.+?) \| \d{4}-\d{2}-\d{2} \| .+? \| `absent: (\S+) \/(.+)\/` \|$/gm)]
    expect(rows.length).toBeGreaterThan(0)
    const back = rows.filter((r) => new RegExp(r[3]!).test(readFileSync(r[2]!, "utf8"))).map((r) => `${r[1]} is back in ${r[2]}`)
    expect(back).toEqual([])
  })
})

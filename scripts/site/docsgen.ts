import { readFileSync } from "node:fs"
import { join } from "node:path"
import { ROOT } from "./jobs"
import { ERROR_CODES } from "../../src/errors"

export interface OptionDoc {
  name: string
  type: string
  optional: boolean
  doc: string
}

/** Fields of an exported interface in src/types.ts with their TSDoc comments. */
export function interfaceDocs(name: string): OptionDoc[] {
  const lines = readFileSync(join(ROOT, "src/types.ts"), "utf8").split("\n")
  const start = lines.findIndex((l) => l.startsWith(`export interface ${name} `))
  const out: OptionDoc[] = []
  let doc: string[] = []
  let inDoc = false
  let depth = 0
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i]!
    if (l === "}") break
    const t = l.trim()
    if (inDoc) {
      doc.push(t.replace(/^\*\/?\s?/, "").replace(/\*\/$/, ""))
      if (t.endsWith("*/")) inDoc = false
      continue
    }
    if (t.startsWith("/**")) {
      const body = t.replace(/^\/\*\*\s?/, "")
      if (body.endsWith("*/")) doc = [body.replace(/\s?\*\/$/, "")]
      else {
        doc = [body]
        inDoc = true
      }
      continue
    }
    if (t.startsWith("/*")) {
      doc = []
      continue
    }
    const m = /^(\w+)(\?)?:\s*(.*?);?$/.exec(t)
    if (m && depth === 0) {
      out.push({ name: m[1]!, optional: !!m[2], type: m[3]!, doc: doc.join(" ").replace(/\s+/g, " ").trim() })
      doc = []
    }
    depth += (t.match(/[{[(]/g) ?? []).length - (t.match(/[}\])]/g) ?? []).length
  }
  return out
}

export const errorCodes = Object.entries(ERROR_CODES).map(([code, fix]) => ({ code, fix }))

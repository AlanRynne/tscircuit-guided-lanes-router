import { readFileSync } from "node:fs"
import { join } from "node:path"
import { ROOT } from "./jobs"

const FILES = ["examples/fixtures.tsx", "examples/direct.tsx", "examples/matrix.tsx", "examples/cross.tsx", "examples/layers-anywhere.tsx"]

/** The object literal that defines a fixture (`{ id: "G1", ... }`), by brace matching around its id. Undefined when not found. */
export function fixtureSource(id: string): { file: string; code: string } | undefined {
  for (const file of FILES) {
    const text = readFileSync(join(ROOT, file), "utf8")
    const at = text.indexOf(`id: "${id}"`)
    if (at < 0) continue
    // Walk back to the unmatched "{", then forward to its partner.
    let depth = 0
    let start = -1
    for (let i = at; i >= 0; i--) {
      const c = text[i]
      if (c === "}") depth++
      else if (c === "{") {
        if (depth === 0) {
          start = i
          break
        }
        depth--
      }
    }
    if (start < 0) continue
    depth = 0
    for (let i = start; i < text.length; i++) {
      const c = text[i]
      if (c === "{") depth++
      else if (c === "}" && --depth === 0) return { file, code: dedent(text.slice(start, i + 1)) }
    }
  }
  return undefined
}

const dedent = (code: string) => {
  const lines = code.split("\n")
  const indent = Math.min(...lines.slice(1).filter((l) => l.trim()).map((l) => /^ */.exec(l)![0].length), Infinity)
  return [lines[0], ...lines.slice(1).map((l) => l.slice(Number.isFinite(indent) ? indent - 0 : 0))].join("\n")
}

/** A config object as short TypeScript: points on one line, long arrays elided. */
export function fmtConfig(v: any, depth = 0): string {
  const pad = "  ".repeat(depth + 1)
  const end = "  ".repeat(depth)
  if (v === null || typeof v !== "object") return JSON.stringify(v)
  if (Array.isArray(v)) {
    if (v.every((x) => x && typeof x === "object" && "x" in x && "y" in x && Object.keys(x).length === 2)) {
      const pts = v.map((p: any) => `{ x: ${+p.x.toFixed(2)}, y: ${+p.y.toFixed(2)} }`)
      return pts.length > 6 ? `[${pts.slice(0, 3).join(", ")}, /* …${pts.length - 3} more points */ ]` : `[${pts.join(", ")}]`
    }
    if (v.length === 0) return "[]"
    if (v.length > 6 && depth > 0) return `[${v.slice(0, 2).map((x) => fmtConfig(x, depth + 1)).join(", ")}, /* …${v.length - 2} more */ ]`
    return `[\n${v.map((x) => pad + fmtConfig(x, depth + 1)).join(",\n")},\n${end}]`
  }
  const keys = Object.keys(v).filter((k) => v[k] !== undefined)
  if (!keys.length) return "{}"
  const ident = (k: string) => (/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k))
  const body = keys.map((k) => `${pad}${ident(k)}: ${fmtConfig(v[k], depth + 1)}`)
  const flat = `{ ${keys.map((k) => `${ident(k)}: ${fmtConfig(v[k], depth + 1)}`).join(", ")} }`
  return flat.length < 90 && !flat.includes("\n") ? flat : `{\n${body.join(",\n")},\n${end}}`
}

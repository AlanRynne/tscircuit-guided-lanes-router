const UNIT_TO_MM: Record<string, number> = { mm: 1, cm: 10, um: 0.001, in: 25.4, mil: 0.0254, m: 1000 }

/** Parse a tscircuit-style length ("4mm", "25mil", 0.2) into millimetres. */
export const parseLength = (v: number | string, what = "length"): number => {
  if (typeof v === "number") return v
  const m = /^\s*(-?\d*\.?\d+(?:e-?\d+)?)\s*([a-z]*)\s*$/i.exec(v)
  if (!m) throw new Error(`guided-lanes: can't parse ${what} "${v}"`)
  const unit = (m[2] || "mm").toLowerCase()
  const k = UNIT_TO_MM[unit]
  if (k === undefined) throw new Error(`guided-lanes: unknown unit "${unit}" in ${what} "${v}"`)
  return Number(m[1]) * k
}

/** Parse a spacing that may be a multiple of the trace width ("3w") or a length. */
export const parseSpacing = (v: number | string, width: number, what = "spacing"): number => {
  if (typeof v === "string") {
    const m = /^\s*(\d*\.?\d+)\s*w\s*$/i.exec(v)
    if (m) return Number(m[1]) * width
  }
  return parseLength(v, what)
}

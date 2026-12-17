/**
 * Pictures for the designer benchmark: a bus's area of the board with its guides on top, and side-by-side sheets.
 * Guides as written are green, guides the router actually used are orange (as in the scope reviews).
 */
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { Resvg } from "@resvg/resvg-js"
import { convertCircuitJsonToPcbSvg } from "circuit-to-svg"
import type { BundleInput } from "../../src"
import { overlayGuides } from "../../scripts/guides-snapshot"

export const WRITTEN = "#33dd66"
export const ROUTED = "#ff9900"

export interface Box {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

/** The box round a set of points, grown by `margin` mm. */
export function boxOf(pts: { x: number; y: number }[], margin = 3): Box {
  const xs = pts.map((p) => p.x)
  const ys = pts.map((p) => p.y)
  return { minX: Math.min(...xs) - margin, minY: Math.min(...ys) - margin, maxX: Math.max(...xs) + margin, maxY: Math.max(...ys) + margin }
}

/** Every point of a guide (path, parts, branches). */
export function guidePoints(g: BundleInput): { x: number; y: number }[] {
  return [Array.isArray(g.path) ? g.path : [], ...(g.parts ?? []).map((p) => p.path), ...(g.branches ?? [])].flat().filter((p): p is { x: number; y: number } => !!p && typeof p.x === "number")
}

/** One PNG of the board inside `box`, with guides drawn: `written` in green, `routed` in orange. */
export function pcbPng(circuitJson: any[], opts: { box?: Box; written?: BundleInput[]; routed?: BundleInput[]; width?: number }): Buffer {
  let cj = circuitJson
  if (opts.written?.length) cj = overlayGuides(cj, opts.written, WRITTEN)
  if (opts.routed?.length) cj = overlayGuides(cj, opts.routed, ROUTED)
  const svg = convertCircuitJsonToPcbSvg(cj as any, { ...(opts.box ? { viewport: opts.box } : {}), showPcbNotes: true } as any)
  return Buffer.from(new Resvg(svg, { fitTo: { mode: "width", value: opts.width ?? 900 }, background: "#000" }).render().asPng())
}

/** Panels side by side with a title over each, written as one PNG. */
export function sheet(out: string, panels: { title: string; png: Buffer }[], heading?: string) {
  const w = 900
  const sizes = panels.map((p) => ({ w: p.png.readUInt32BE(16), h: p.png.readUInt32BE(20) }))
  const scale = sizes.map((s) => w / s.w)
  const h = Math.max(...sizes.map((s, i) => s.h * scale[i]!))
  const top = heading ? 64 : 36
  const W = panels.length * (w + 12) + 12
  const H = h + top + 12
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;")
  const body = panels
    .map((p, i) => {
      const x = 12 + i * (w + 12)
      return `<text x="${x}" y="${top - 10}" font-family="sans-serif" font-size="20" fill="#fff">${esc(p.title)}</text><image x="${x}" y="${top}" width="${w}" height="${sizes[i]!.h * scale[i]!}" href="data:image/png;base64,${p.png.toString("base64")}"/>`
    })
    .join("")
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="100%" height="100%" fill="#111"/>${heading ? `<text x="12" y="28" font-family="sans-serif" font-size="22" font-weight="bold" fill="#fff">${esc(heading)}</text>` : ""}${body}</svg>`
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, new Resvg(svg, { fitTo: { mode: "original" } }).render().asPng())
}

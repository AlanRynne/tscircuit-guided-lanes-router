/** Field pictures: φ as colour with iso-lines, obstacles grey, cut locus white, trees and guides on top. */
import { PNG } from "pngjs"
import { writeFileSync } from "node:fs"
import type { Grid, Pt } from "./field"

const turbo = (t: number): [number, number, number] => {
  t = Math.max(0, Math.min(1, t))
  const r = 34.61 + t * (1172.33 - t * (10793.56 - t * (33300.12 - t * (38394.49 - t * 14825.05))))
  const g = 23.31 + t * (557.33 + t * (1225.33 - t * (3574.96 - t * (1073.77 + t * 707.56))))
  const b = 27.2 + t * (3211.1 - t * (15327.97 - t * (27814 - t * (22569.18 - t * 6838.66))))
  return [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v)))) as [number, number, number]
}
export interface Layer { lines?: { pts: Pt[]; color: [number, number, number]; w: number }[]; dots?: { p: Pt; color: [number, number, number]; r: number }[] }
export function drawField(path: string, g: Grid, o: { phi?: ArrayLike<number>; layer?: number; blocked: Uint8Array; cut?: ArrayLike<number>; cutAt?: number; iso?: number; px?: number; crop?: { minX: number; minY: number; maxX: number; maxY: number }; dim?: ArrayLike<number> } & Layer) {
  const px = o.px ?? 3
  const L = (o.layer ?? 0) * g.n
  const cr = o.crop ?? { minX: g.x0, minY: g.y0, maxX: g.x0 + g.nx * g.h, maxY: g.y0 + g.ny * g.h }
  const i0 = Math.max(0, Math.floor((cr.minX - g.x0) / g.h)), i1 = Math.min(g.nx, Math.ceil((cr.maxX - g.x0) / g.h))
  const j0 = Math.max(0, Math.floor((cr.minY - g.y0) / g.h)), j1 = Math.min(g.ny, Math.ceil((cr.maxY - g.y0) / g.h))
  const W = (i1 - i0) * px, H = (j1 - j0) * px
  const png = new PNG({ width: W, height: H })
  let max = 0
  if (o.phi) for (let k = 0; k < g.n; k++) { const v = o.phi[L + k]!; if (Number.isFinite(v) && !o.blocked[L + k]) max = Math.max(max, v) }
  const iso = o.iso ?? 5
  const set = (x: number, y: number, c: [number, number, number], a = 1) => {
    if (x < 0 || y < 0 || x >= W || y >= H) return
    const e = (y * W + x) * 4
    png.data[e] = png.data[e]! * (1 - a) + c[0] * a; png.data[e + 1] = png.data[e + 1]! * (1 - a) + c[1] * a; png.data[e + 2] = png.data[e + 2]! * (1 - a) + c[2] * a; png.data[e + 3] = 255
  }
  for (let j = j0; j < j1; j++) for (let i = i0; i < i1; i++) {
    const k = L + j * g.nx + i
    let col: [number, number, number] = [20, 20, 24]
    if (o.blocked[k]) col = [95, 95, 100]
    else if (o.phi) {
      const v = o.phi[k]!
      if (!Number.isFinite(v)) col = [40, 0, 0]
      else {
        col = turbo(0.08 + 0.84 * (v / (max || 1)))
        col = col.map((c) => c * 0.62) as any
        const right = i + 1 < g.nx ? o.phi[k + 1]! : v, up = j + 1 < g.ny ? o.phi[k + g.nx]! : v
        if (Math.floor(v / iso) !== Math.floor(right / iso) || Math.floor(v / iso) !== Math.floor(up / iso)) col = [210, 210, 210]
      }
    }
    if (o.cut && !o.blocked[k] && o.cut[k]! < (o.cutAt ?? -1.2)) col = [255, 255, 255]
    for (let y = 0; y < px; y++) for (let x = 0; x < px; x++) set((i - i0) * px + x, (j1 - 1 - j) * px + y, col)
  }
  const toPx = (p: Pt) => ({ x: ((p.x - g.x0) / g.h - i0) * px, y: (j1 - (p.y - g.y0) / g.h) * px })
  for (const ln of o.lines ?? []) for (let s = 0; s + 1 < ln.pts.length; s++) {
    const a = toPx(ln.pts[s]!), b = toPx(ln.pts[s + 1]!)
    const n = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y)) + 1
    for (let q = 0; q <= n; q++) {
      const x = a.x + ((b.x - a.x) * q) / n, y = a.y + ((b.y - a.y) * q) / n
      for (let dy = -ln.w; dy <= ln.w; dy++) for (let dx = -ln.w; dx <= ln.w; dx++) if (dx * dx + dy * dy <= ln.w * ln.w) set(Math.round(x + dx), Math.round(y + dy), ln.color)
    }
  }
  for (const d of o.dots ?? []) {
    const c = toPx(d.p)
    for (let dy = -d.r; dy <= d.r; dy++) for (let dx = -d.r; dx <= d.r; dx++) if (dx * dx + dy * dy <= d.r * d.r) set(Math.round(c.x + dx), Math.round(c.y + dy), d.color)
  }
  writeFileSync(path, PNG.sync.write(png))
}

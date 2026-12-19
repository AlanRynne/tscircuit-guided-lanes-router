import { guessP7 } from "./guess-p7"
import { drawField } from "./draw"
const r = await guessP7()
const out = `${import.meta.dir}/out`
const crop = { minX: -76, minY: -54, maxX: 63.5, maxY: 66 }
drawField(`${out}/p7-field.png`, r.g, {
  phi: r.tree.phiRow, blocked: r.blocked, cut: r.tree.div, crop, px: 4,
  lines: [...r.tree.full.map((pts) => ({ pts, color: [255, 140, 0] as [number, number, number], w: 1 })),
    ...[r.tree.path, ...r.tree.branches].map((pts) => ({ pts, color: [255, 238, 0] as [number, number, number], w: 3 }))],
  dots: [...r.bus.a.map((p: any) => ({ p, color: [0, 255, 255] as [number, number, number], r: 2 })), ...r.bus.b.map((p: any) => ({ p, color: [255, 0, 255] as [number, number, number], r: 4 })),
    ...r.tree.overflow.map((o) => ({ p: o.at, color: [255, 0, 0] as [number, number, number], r: 1 }))],
})
console.log("ok", r.tree.stats)

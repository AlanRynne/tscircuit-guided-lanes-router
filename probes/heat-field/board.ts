/** SimpleRouteJson → field shapes, the bus's end pads, rules. */
import type { Shape, Pt } from "./field"
export const LAYERS = (n: number) => (n === 1 ? ["top"] : n === 2 ? ["top", "bottom"] : ["top", ...Array.from({ length: n - 2 }, (_, i) => `inner${i + 1}`), "bottom"])
export function shapesOf(srj: any, layers: string[]): Shape[] {
  return srj.obstacles.map((o: any) => ({
    kind: o.type === "oval" ? "oval" : o.type === "circle" ? "circle" : "rect",
    x: o.center.x, y: o.center.y, w: o.width, h: o.height,
    layers: (o.layers as string[]).map((l) => layers.indexOf(l)).filter((i) => i >= 0),
  }))
}
export interface BusEnds { name: string; lines: string[]; a: Pt[]; b: Pt[]; pitch: number; width: number }
export function busEnds(srj: any, busName?: string): BusEnds[] {
  return (srj.buses ?? []).filter((b: any) => !busName || b.name === busName).map((b: any) => {
    const conns = b.connectionNames.map((n: string) => srj.connections.find((c: any) => c.name === n))
    const a = conns.map((c: any) => c.pointsToConnect[0]), bb = conns.map((c: any) => c.pointsToConnect[c.pointsToConnect.length - 1])
    return { name: b.name, lines: b.connectionNames, a, b: bb, pitch: 0, width: b.traceWidth ?? 0.2 }
  })
}

import { simpleTree } from "./simple-tree"
import { type CtResult, channelTree } from "./channel-tree"
import type { ResolvedBundle } from "./bundle"
import type { TapEnds, TapGuess } from "./tap-guess"
import type { SimpleRouteJsonInput, SrjObstacle } from "./types"

/** The channel tree's input from the board: obstacles on the bus's layer, the bus's own pads apart. */
export function channelInput(srj: SimpleRouteJsonInput, rb: ResolvedBundle, ends: TapEnds, maxUncoupled: number, bendCost?: number, keep: number[] = []) {
  const portOf = (p: { pcb_port_id?: string; pointId?: string }) => p.pcb_port_id ?? p.pointId
  const own = new Set([...ends.row, ...ends.taps].map((p) => portOf(p as never)))
  const sizeOf = new Map<string, { width: number; height: number }>()
  const obstacles = []
  const nets = new Set(rb.connections.map((c) => c.name))
  for (const o of srj.obstacles as (SrjObstacle & { connectedTo?: string[] })[]) {
    if (o.isCopperPour) continue
    if (!o.layers.includes(rb.layer)) continue
    const port = o.circuitJsonMetadata?.pcb_port_id
    if (port && own.has(port)) {
      sizeOf.set(port, { width: o.width, height: o.height })
      continue
    }
    void nets
    obstacles.push({ center: o.center, width: o.width, height: o.height, rotation: o.ccwRotationDegrees ?? 0, circle: o.shape === "circle" })
  }
  return {
    bounds: srj.bounds,
    obstacles,
    row: ends.row.map((p) => ({ x: p.x, y: p.y, ...(sizeOf.get(portOf(p as never)!) ?? {}) })),
    taps: ends.taps.map((p) => ({ x: p.x, y: p.y, ...(sizeOf.get(portOf(p as never)!) ?? {}) })),
    pitch: rb.pitch,
    width: rb.width,
    clearance: rb.clearance,
    edgeClearance: srj.minBoardEdgeClearance ?? 0.3,
    maxUncoupled,
    ...(bendCost !== undefined ? { bendCost } : {}),
    keep,
  }
}

export let lastChannel: { input: ReturnType<typeof channelInput>; result?: CtResult } | undefined

export function channelGuess(srj: SimpleRouteJsonInput, rb: ResolvedBundle, ends: TapEnds, maxUncoupled: number, bendCost?: number, keep: number[] = []): TapGuess | undefined {
  const input = channelInput(srj, rb, ends, maxUncoupled, bendCost, keep)
  const result = channelTree(input)
  lastChannel = { input, result }
  if (process.env.CT_DUMP) require("node:fs").writeFileSync(process.env.CT_DUMP, JSON.stringify({ input, path: result?.path, branches: result?.branches, overflow: result?.overflow, rounds: result?.rounds, ms: result?.ms }))
  if (!result) return undefined
  return { path: result.path, branches: result.branches, groups: [] }
}

/** The simplest tree every pad can tap (src/simple-tree.ts), as a tap guess. */
export function simpleGuess(srj: SimpleRouteJsonInput, rb: ResolvedBundle, ends: TapEnds, maxUncoupled: number, strict: number[] = []): TapGuess | undefined {
  const input = channelInput(srj, rb, ends, maxUncoupled)
  const r = simpleTree({ ...input, strict, scan: +(process.env.ST_SCAN ?? 0.5), ...(process.env.ST_LINES ? { maxLines: +process.env.ST_LINES } : {}) })
  if (process.env.CT_DUMP) require("node:fs").writeFileSync(process.env.CT_DUMP, JSON.stringify({ input, ladder: r.ladder, ms: r.ms }))
  if (!r.best) return undefined
  return { path: r.best.path, branches: r.best.branches, groups: [] }
}

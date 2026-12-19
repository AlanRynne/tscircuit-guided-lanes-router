/**
 * Buses crossing on a layered heat field: each bus prices dip / go around / push the placed bus, and the cheapest wins.
 *
 * Every bus is a centreline with a width (lines × pitch). Its free space on a layer is where the clearance field
 * leaves room for half its width; a via row fits where both layers leave that room plus a via's. The field per bus:
 * one sheet per layer, joined at via cells by a link of length (lines × via cost). Copper of a placed bus is an
 * obstacle on its own layer for every other bus, grown by both half widths and the gap.
 *
 * For a bus arriving where another is placed, three prices (all in mm of the bus's own cost):
 *   dip     its own via rows where it crosses (the search takes the via links)
 *   around  the search with via links off
 *   push    the arriving bus as if alone, plus what the placed bus pays to re-route round it (dip or around),
 *           plus a rip-up price; never for a locked bus
 * The cheapest is taken; the others are kept, so the report can say "V dips under H here, 2 via rows, 32 vias;
 * going round costs 41 mm more; pushing H costs 12 mm more".
 */
import { type Grid, type LPt, type Pt, astar, cellAt, edt, heatDistance, ptOf, toPolyline, DIRS } from "./field"

export interface Bus {
  name: string
  lines: number
  pitch: number
  /** row ends: centre and the direction out of the row toward the other end */
  a: Pt
  b: Pt
  aOut: number
  bIn: number
  /** layer its pads are on (start and end must be there) */
  padLayer: number
  locked?: boolean
}
export interface Placed { bus: Bus; nodes: number[]; dirs: number[]; cost: number; vias: number }
export interface Option { kind: "dip" | "around" | "push"; cost: number; extra: number; vias: number; detail: string; feasible: boolean }
export interface Decision { bus: string; against?: string; options: Option[]; chosen: Option; placed: Placed[] }

export interface World {
  g: Grid
  /** clearance beyond one lane, per layer (nl * n) */
  D: Float64Array
  viaCost: number
  bendCost: number
  gap: number
  /** via pad diameter, mm */
  via: number
  ripUp: number
  /** extra cost per mm off a bus's pad layer */
  offLayer: number
}

const half = (b: Bus) => ((b.lines - 1) * b.pitch) / 2

/** The bus's own free space and via cells, given copper already placed. */
function spaceFor(w: World, bus: Bus, placed: Placed[]) {
  const { g } = w
  const pass = new Uint8Array(g.nl * g.n)
  for (let k = 0; k < pass.length; k++) pass[k] = w.D[k]! >= half(bus) ? 1 : 0
  // other buses' copper, grown by both half widths and the gap
  for (const p of placed) {
    if (p.bus.name === bus.name) continue
    const mask = new Uint8Array(g.nl * g.n)
    for (const nd of p.nodes) mask[nd] = 1
    const dist = edt(g, mask)
    const r = half(p.bus) + half(bus) + w.gap + p.bus.pitch
    for (let k = 0; k < pass.length; k++) if (dist[k]! < r) pass[k] = 0
  }
  const viaOk = new Uint8Array(g.n)
  const need = half(bus) + w.via / 2
  for (let c = 0; c < g.n; c++) {
    let ok = true
    for (let l = 0; l < g.nl; l++) if (w.D[l * g.n + c]! < need || !pass[l * g.n + c]) ok = false
    viaOk[c] = ok ? 1 : 0
  }
  return { pass, viaOk }
}

/** Route one bus on the field: heat distance from its end (layered, via links priced for this bus) guides the search. */
export function routeBus(w: World, bus: Bus, placed: Placed[], allowVias = true): (Placed & { heatMs: number }) | undefined {
  const { g } = w
  const { pass, viaOk } = spaceFor(w, bus, placed)
  const start = bus.padLayer * g.n + cellAt(g, bus.a)
  const goal = bus.padLayer * g.n + cellAt(g, bus.b)
  const viaLen = bus.lines * w.viaCost * 2 // a dip is two rows; the field prices each crossing of a link as one
  // metric: a bus stays on its pads' layer unless the other layer pays (a hair dearer per mm off it)
  const c = new Float32Array(g.nl * g.n).fill(1)
  for (let l = 0; l < g.nl; l++) if (l !== bus.padLayer) c.fill(1 + w.offLayer, l * g.n, (l + 1) * g.n)
  const field = heatDistance({ g, free: pass, c, sources: [goal], via: allowVias ? viaOk : undefined, viaLen: viaLen / 2, m: 2, tol: 1e-3 })
  const res = astar({
    g, pass, c, startStates: [start * 8 + bus.aOut], starts: [],
    goal: (n, d) => n === goal && d === bus.bIn,
    hval: field.phi, bend45: w.bendCost / 2, bend90: w.bendCost,
    via: allowVias ? viaOk : undefined, viaCost: bus.lines * w.viaCost, viaRun: Math.ceil(3 / g.h),
  })
  if (!res) return undefined
  let vias = 0
  for (let k = 1; k < res.nodes.length; k++) if (Math.floor(res.nodes[k]! / g.n) !== Math.floor(res.nodes[k - 1]! / g.n)) vias += bus.lines
  return { bus, nodes: res.nodes, dirs: res.dirs, cost: res.cost, vias, heatMs: field.stats.ms }
}
let onesCache: Float32Array | undefined
const ones = (g: Grid) => (onesCache && onesCache.length === g.nl * g.n ? onesCache : (onesCache = new Float32Array(g.nl * g.n).fill(1)))

const crosses = (g: Grid, a: Placed, b: Placed) => {
  const cells = new Set(a.nodes.map((n) => n % g.n))
  return b.nodes.some((n) => cells.has(n % g.n))
}

/** Place buses one at a time; each one that meets a placed bus prices its three choices. */
export function negotiate(w: World, buses: Bus[]): Decision[] {
  const placed: Placed[] = []
  const out: Decision[] = []
  for (const bus of buses) {
    const alone = routeBus(w, bus, [], false) ?? routeBus(w, bus, [])
    if (!alone) { out.push({ bus: bus.name, options: [], chosen: { kind: "around", cost: Infinity, extra: Infinity, vias: 0, detail: "no way even alone", feasible: false }, placed: [...placed] }); continue }
    const hit = placed.find((p) => crosses(w.g, p, alone))
    if (!hit) {
      placed.push(alone)
      out.push({ bus: bus.name, options: [], chosen: { kind: "around", cost: alone.cost, extra: 0, vias: alone.vias, detail: "meets nothing", feasible: true }, placed: [...placed] })
      continue
    }
    const others = placed
    const dip = routeBus(w, bus, others, true)
    const around = routeBus(w, bus, others, false)
    const options: Option[] = []
    options.push(dip && dip.vias > 0
      ? { kind: "dip", cost: dip.cost, extra: dip.cost - alone.cost, vias: dip.vias, detail: `${bus.name} dips under ${hit.bus.name}: ${dip.vias / bus.lines} via rows, ${dip.vias} vias`, feasible: true }
      : { kind: "dip", cost: Infinity, extra: Infinity, vias: 0, detail: `no room for ${bus.name}'s via rows`, feasible: false })
    options.push(around
      ? { kind: "around", cost: around.cost, extra: around.cost - alone.cost, vias: 0, detail: `${bus.name} goes round ${hit.bus.name}`, feasible: true }
      : { kind: "around", cost: Infinity, extra: Infinity, vias: 0, detail: `no way round ${hit.bus.name} on one layer`, feasible: false })
    let pushed: Placed | undefined
    if (hit.bus.locked) options.push({ kind: "push", cost: Infinity, extra: Infinity, vias: 0, detail: `${hit.bus.name} is locked`, feasible: false })
    else {
      pushed = routeBus(w, hit.bus, [...others.filter((p) => p !== hit), alone], true)
      const ok = !!pushed
      const total = ok ? alone.cost + (pushed!.cost - hit.cost) + w.ripUp * hit.bus.lines : Infinity
      options.push({ kind: "push", cost: total, extra: total - alone.cost, vias: ok ? pushed!.vias : 0, detail: ok ? `${hit.bus.name} moves for ${bus.name}: ${pushed!.vias ? `${pushed!.vias / hit.bus.lines} via rows, ${pushed!.vias} vias` : "goes round"}` : `${hit.bus.name} has no other way`, feasible: ok })
    }
    const chosen = options.filter((o) => o.feasible).sort((x, y) => x.cost - y.cost)[0]
    if (!chosen) { out.push({ bus: bus.name, against: hit.bus.name, options, chosen: options[0]!, placed: [...placed] }); continue }
    if (chosen.kind === "dip") placed.push(dip!)
    else if (chosen.kind === "around") placed.push(around!)
    else { placed.splice(placed.indexOf(hit), 1, pushed!); placed.push(alone) }
    out.push({ bus: bus.name, against: hit.bus.name, options, chosen, placed: [...placed] })
  }
  return out
}

/** A placed bus as a guide: vertices at bends, and a layer change as one vertex in the middle of its via move. */
export function guideOf(g: Grid, p: Placed, layerNames: string[], a: Pt, b: Pt): (Pt & { layer?: string })[] {
  const pts = p.nodes.map((n) => ptOf(g, n))
  const out: (Pt & { layer?: string })[] = [{ x: a.x, y: a.y }]
  for (let k = 1; k < pts.length; k++) {
    const prev = pts[k - 1]!, cur = pts[k]!, next = pts[k + 1]
    if (cur.layer !== prev.layer) {
      out.push({ x: (prev.x + cur.x) / 2, y: (prev.y + cur.y) / 2, layer: layerNames[cur.layer!] })
      continue
    }
    if (!next || next.layer !== cur.layer) continue
    const d1 = Math.atan2(cur.y - prev.y, cur.x - prev.x), d2 = Math.atan2(next.y - cur.y, next.x - cur.x)
    if (Math.abs(d1 - d2) > 1e-6) out.push({ x: cur.x, y: cur.y })
  }
  out.push({ x: b.x, y: b.y })
  return out.map((q) => ({ ...q, x: Math.round(q.x * 1000) / 1000, y: Math.round(q.y * 1000) / 1000 }))
}
export { DIRS, toPolyline }
export type { LPt }

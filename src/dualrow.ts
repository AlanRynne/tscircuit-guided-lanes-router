import { add, dir, dist, dot, mul, perpLeft, polylineLength, rotate, sub, type Pt } from "./geometry"
import { GuidedLanesError, type GuidedLanesErrorCode } from "./errors"
import { bundleLabel, resolveBundle } from "./bundle"
import { offsetPolyline } from "./path"
import { boardRules } from "./rules"
import { parseLength } from "./units"
import { placeViaRow } from "./viarow"
import { planDirectPath } from "./autopath"
import type { BundleConfig, FarRowConfig, GuidedLanesReport, GuidedPt, SimpleRouteJsonInput, SrjBus, SrjObstacle, SrjTrace } from "./types"

/**
 * Two-row pad entry (`farRow` on a bus). The far end is a part with two rows of pads too tight to pass a trace
 * between (a dual-row connector). The bus runs at full width along its guide, both halves on the bundle's layer.
 * Just before the part the far row's half drops to another layer in a via row, slides under the near row's
 * half with one 45° jog, passes under the near row and comes back up through an escape via next to its pad:
 *  - "inside" (default): escape vias between the two rows, as close to the far pad as the via-to-pad gap
 *    allows; when one column doesn't fit the pitch they stagger in columns, nearest the pad first.
 *  - "outside": escape vias behind the far row; the stub enters the pad from its outer end.
 *
 * The router routes this as two internal buses (`<bus>~near`, `<bus>~far`) on paths derived from the guide:
 * `expandFarRows` rewrites the routing data so each far-row lane ends on its escape via, and `finishFarRows`
 * adds each via and stub to its lane's trace and its length to the report.
 */

export interface Escape {
  connection: string
  pad: Pt
  via: Pt
  /** From the via to the pad centre, on the pad's layer. */
  stub: Pt[]
}

interface Expanded {
  label: string
  near: string[]
  far: string[]
  layer: string
  under: string
  width: number
  via: { pad: number; hole: number }
  escapes: Escape[]
  columns: number
}

export interface FarRowExpansion {
  srj: SimpleRouteJsonInput
  bundles: BundleConfig[]
  expanded: Expanded[]
  /** For each bundle in `bundles`, the index of the configured bundle it came from. */
  origin: number[]
  /** The guide planned for a `path: "auto"` farRow bus, by its index in the configured bundles. */
  planned?: Map<number, GuidedPt[]>
}

const fail = (code: GuidedLanesErrorCode, label: string, detail: string, at?: string): never => {
  throw new GuidedLanesError(code, label, detail, at)
}
const mmStr = (v: number) => `${+v.toFixed(3)} mm`

/** How far a pad reaches along `u` from its centre. */
const halfAlong = (o: SrjObstacle, u: Pt) => {
  if (o.shape === "circle") return Math.min(o.width, o.height) / 2
  const l = rotate(u, -(o.ccwRotationDegrees ?? 0))
  return (Math.abs(l.x) * o.width) / 2 + (Math.abs(l.y) * o.height) / 2
}

const otherOuter = (layer: string) => (layer === "bottom" ? "top" : "bottom")

/** Expand every `farRow` bundle into its near and far buses. Bundles without one pass through unchanged. */
export function expandFarRows(srj: SimpleRouteJsonInput, bundles: BundleConfig[]): FarRowExpansion {
  if (!bundles.some((b) => b.farRow)) return { srj, bundles, expanded: [], origin: bundles.map((_, i) => i) }
  let cur: SimpleRouteJsonInput = srj
  const out: BundleConfig[] = []
  const expanded: Expanded[] = []
  const origin: number[] = []
  const planned = new Map<number, GuidedPt[]>()
  bundles.forEach((cfg, index) => {
    if (!cfg.farRow) return void (out.push(cfg), origin.push(index))
    const r: ReturnType<typeof expandOne> & { planned?: GuidedPt[] } = cfg.autoPath ? expandPlanned(cur, cfg, index) : expandOne(cur, cfg, index)
    if (r.planned) planned.set(index, r.planned)
    cur = r.srj
    out.push(...r.bundles)
    origin.push(...r.bundles.map(() => index))
    expanded.push(r.expanded)
  })
  return { srj: cur, bundles: out, expanded, origin, planned }
}

/**
 * `farRow` with `path: "auto"`: the planner plans the guide (on the bus's own layer: the far row's dip is the only
 * layer change), and the bus is expanded on it as on a drawn path. The two-row part is the end the guide arrives at,
 * so the planned guide is reversed when the planner started there.
 */
function expandPlanned(srj: SimpleRouteJsonInput, cfg: BundleConfig, index: number): ReturnType<typeof expandOne> & { planned: GuidedPt[] } {
  const label = bundleLabel(cfg, index)
  const rb = resolveBundle(srj, { ...cfg, farRow: undefined, autoPath: false }, index)
  const plan = planDirectPath(srj, rb, { vias: false })
  for (const path of [plan.path, [...plan.path].reverse()]) {
    try {
      const plain = path.map(({ x, y }) => ({ x, y }))
      return { ...expandOne(srj, { ...cfg, autoPath: false, path: plain }, index), planned: plain }
    } catch (e) {
      // The two-row part is at the other end: the one row the far end found is the other part's.
      if (!(e instanceof GuidedLanesError) || e.code !== "MULTI_DROP_NET" || /two rows/.test(e.message) === false) throw e
    }
  }
  return fail("MULTI_DROP_NET", label, 'neither end of the planned guide is a part with two rows of pads; farRow is for a two-row part (drop farRow)', "ends of the path")
}

function expandOne(srj: SimpleRouteJsonInput, cfg: BundleConfig, index: number) {
  const label = bundleLabel(cfg, index)
  const opts: FarRowConfig = cfg.farRow === true ? {} : (cfg.farRow ?? {})
  const conflict = (what: string): never => fail("CONFIG_CONFLICT", label, `farRow doesn't combine with ${what} yet`)
  if (cfg.pair !== undefined || cfg.trace !== undefined) conflict("a pair or a single trace (buses only)")
  if (cfg.layers) conflict("layers (a split bus)")
  if (cfg.tree || cfg.branches?.length || (cfg.entry && cfg.entry !== "direct")) conflict(`entry: "${cfg.entry ?? "taps"}" or a tree`)
  if (cfg.guardLanes) conflict("guardLanes")
  if (Array.isArray(cfg.order)) conflict("an explicit order")
  if (opts.escape !== undefined && opts.escape !== "inside" && opts.escape !== "outside")
    fail("CONFIG_INVALID", label, `farRow.escape must be "inside" or "outside", got ${JSON.stringify(opts.escape)}`)
  if (!cfg.path || cfg.path.length < 2) fail("CONFIG_INVALID", label, "farRow needs the bundle's path: the far row's dip goes on its last straight")
  const path = cfg.path!
  if (path.some((q) => q.layer !== undefined)) conflict("layer changes on the path")

  // The bus as tscircuit sends it, and its rules (pitch, width, vias) as the router resolves them.
  const rb = resolveBundle(srj, { ...cfg, farRow: undefined }, index)
  const bus = (srj.buses ?? []).find((b) => b.connectionNames.includes(rb.connections[0]!.name))
  if (!bus) return fail("UNKNOWN_BUNDLE", label, "farRow needs a <bus>")
  const rules = boardRules(srj)
  if (rules.layerCount < 2) fail("UNKNOWN_LAYER", label, "farRow needs a second copper layer for the far row to dip to")
  const layer = rb.layer
  const under = opts.layer ?? otherOuter(layer)
  if (under === layer) fail("CONFIG_CONFLICT", label, `farRow.layer is the bundle's own layer (${layer})`)
  const len = (v: unknown, what: string) => (v === undefined ? undefined : parseLength(v as number | string, what))
  const via = { pad: len(opts.viaDiameter, "farRow.viaDiameter") ?? rb.viaDiameter, hole: len(opts.viaHoleDiameter, "farRow.viaHoleDiameter") ?? rb.viaHoleDiameter }
  if (via.pad < rules.viaPadDiameter - 1e-9) fail("CONFIG_CONFLICT", label, `farRow.viaDiameter ${mmStr(via.pad)} is under the board's minViaPadDiameter of ${mmStr(rules.viaPadDiameter)}`)
  if (via.hole < rules.viaHoleDiameter - 1e-9) fail("CONFIG_CONFLICT", label, `farRow.viaHoleDiameter ${mmStr(via.hole)} is under the board's minViaHoleDiameter of ${mmStr(rules.viaHoleDiameter)}`)
  if (via.hole >= via.pad) fail("CONFIG_CONFLICT", label, `the escape via's hole (${mmStr(via.hole)}) must be smaller than its pad (${mmStr(via.pad)})`)
  const viaToPad = len(opts.viaToPad, "farRow.viaToPad") ?? rules.viaToPad
  if (viaToPad < rules.viaToPad - 1e-9) fail("CONFIG_CONFLICT", label, `farRow.viaToPad ${mmStr(viaToPad)} is under the board's via-to-pad clearance of ${mmStr(rules.viaToPad)}`)
  const w = rb.width
  const p = rb.pitch
  const Pn = { x: path[path.length - 1]!.x, y: path[path.length - 1]!.y }
  const A = path[path.length - 2]!
  const u = dir(A, Pn)
  const n = perpLeft(u)

  // Each lane's far pad (the end nearest the path's end) and the rows they form along the approach.
  const ends = rb.connections.map((conn) => {
    const pts = conn.pointsToConnect
    const pt = pts.reduce((m, q) => (dist(q, Pn) < dist(m, Pn) ? q : m))
    const start = pts.reduce((m, q) => (dist(q, Pn) > dist(m, Pn) ? q : m))
    const ob = srj.obstacles.find((o) => o.connectedTo.includes(conn.name) && Math.abs(o.center.x - pt.x) < 1e-6 && Math.abs(o.center.y - pt.y) < 1e-6 && o.layers.includes(layer))
    if (!ob) return fail("LAYER_MISMATCH", label, `connection ${conn.name} doesn't end on a ${layer} pad at the path's end`, conn.name)
    return { name: conn.name, pt: { x: pt.x, y: pt.y }, start: { x: start.x, y: start.y }, s: dot(pt, u), t: dot(pt, n), hl: halfAlong(ob, u) }
  })
  const sorted = [...ends].sort((a, b) => a.s - b.s)
  const minHl = Math.min(...ends.map((e) => e.hl))
  const cuts = sorted.slice(1).flatMap((e, i) => (e.s - sorted[i]!.s > minHl ? [i + 1] : []))
  if (cuts.length !== 1)
    fail("MULTI_DROP_NET", label, cuts.length ? `the lanes end on ${cuts.length + 1} rows of pads; farRow handles two` : "the lanes end on one row of pads; farRow is for a part with two rows (drop farRow)", "end of the path")
  const nearRow = sorted.slice(0, cuts[0]!)
  const farRow = sorted.slice(cuts[0]!)
  const sNearFar = Math.max(...nearRow.map((e) => e.s + e.hl))
  const sFarNear = Math.min(...farRow.map((e) => e.s - e.hl))
  const sFarFar = Math.max(...farRow.map((e) => e.s + e.hl))
  const byT = [...farRow].sort((a, b) => a.t - b.t)
  const rowPitch = Math.min(...byT.slice(1).map((e, i) => e.t - byT[i]!.t), Infinity)

  // Escape vias. A lane passes its neighbours' vias one row pitch away.
  const pass = rowPitch - via.pad / 2 - w / 2
  if (byT.length > 1 && pass < rules.viaToTrace - 1e-9)
    fail(
      "PITCH_TOO_SMALL",
      label,
      `the far row's pads are ${mmStr(rowPitch)} apart: a ${mmStr(via.pad)} escape via beside the next lane leaves ${mmStr(pass)}, under the ${mmStr(rules.viaToTrace)} via clearance. Use smaller vias (farRow.viaDiameter, down to the board's ${mmStr(rules.viaPadDiameter)}) or narrower traces`,
      "far row",
    )
  const needVV = Math.max(via.pad + rules.viaToVia, via.hole + rules.viaHoleToViaHole)
  const columns = byT.length > 1 ? Math.max(1, Math.ceil(needVV / rowPitch - 1e-9)) : 1
  const du = columns > 1 ? Math.sqrt(Math.max(0, needVV ** 2 - rowPitch ** 2)) + 1e-3 : 0
  const escape = opts.escape ?? "inside"
  const first = escape === "inside" ? sFarNear - viaToPad - via.pad / 2 : sFarFar + viaToPad + via.pad / 2
  const step = escape === "inside" ? -du : du
  if (escape === "inside") {
    const lastCol = first + step * (columns - 1)
    if (lastCol - via.pad / 2 - (sNearFar + rules.viaToPad) < -1e-9)
      fail(
        "ROWS_TOO_CLOSE",
        label,
        `${columns} column(s) of ${mmStr(via.pad)} escape vias need ${mmStr(first - lastCol + via.pad + viaToPad + rules.viaToPad)} between the rows; the rows' pads are ${mmStr(sFarNear - sNearFar)} apart`,
        "between the rows",
      )
  }
  const escapes: Escape[] = byT.map((e, i) => {
    const v = add(mul(u, first + step * (i % columns)), mul(n, e.t))
    return { connection: e.name, pad: e.pt, via: v, stub: [v, e.pt] }
  })

  // Lane sets: each row's lines must sit side by side across the bus at its start (swaps reorder within a row).
  const near = nearRow.map((e) => e.name)
  const far = farRow.map((e) => e.name)
  const n0 = perpLeft(dir(path[0]!, path[1]!))
  const startOrder = [...ends].sort((a, b) => dot(a.start, n0) - dot(b.start, n0))
  const changes = startOrder.slice(1).filter((e, i) => near.includes(e.name) !== near.includes(startOrder[i]!.name)).length
  if (changes > 1)
    fail(
      "LANE_ORDER_MISMATCH",
      label,
      `the near row's lines and the far row's lines are interleaved at the start (${startOrder.map((e) => e.name).join(", ")}); farRow needs each row's lines side by side there`,
      "start of the path",
    )
  const nearLeft = near.includes(startOrder[startOrder.length - 1]!.name)
  const a = near.length
  const b = far.length
  const oNear = ((nearLeft ? 1 : -1) * b * p) / 2
  const oFar = ((nearLeft ? -1 : 1) * a * p) / 2

  // The far half's via row: its length sets how far back from the jog it sits.
  const row = placeViaRow({
    at: Pn,
    dir: u,
    lanes: Array.from({ length: b }, (_, k) => ({ name: far[k]!, offset: (k - (b - 1) / 2) * p })),
    pitch: p,
    via: { pad: rb.viaDiameter, hole: rb.viaHoleDiameter },
    clearance: { viaToVia: rules.viaToVia, holeToHole: rules.viaHoleToViaHole, viaToTrace: rules.viaToTrace },
    from: layer,
    to: under,
    width: w,
  })
  const lmin = Math.max(1.5 * w, 0.2)
  // A lane's 45° jog starts up to tan(22.5°)·half-width before the centreline's; the row keeps clear of that, and of its own ends.
  const clearRow = row.length / 2 + 2 * lmin + Math.tan(Math.PI / 8) * ((b - 1) * p) / 2
  const L = dist(A, Pn)
  const need = Math.max(Math.abs(oNear), Math.abs(oFar) + clearRow + row.length / 2) + 2 * lmin + Math.tan(Math.PI / 8) * Math.max(a, b) * p
  if (need > L + 1e-9)
    fail(
      "SEGMENT_TOO_SHORT",
      label,
      `the far row's dip (a via row, then a 45° jog of ${mmStr(Math.abs(oFar))} under the near row) needs ${mmStr(need)} of straight before the path's end; the last straight is ${mmStr(L)}`,
      "last straight of the path",
    )
  // Near half: its offset line, then a 45° jog onto the guide's end.
  const Jn = sub(Pn, mul(u, Math.abs(oNear)))
  const nearPath: GuidedPt[] = [...offsetPolyline([...path.slice(0, -1), Jn], oNear), Pn]
  // Far half: its offset line, down at V, the jog, then on under the near row to just before its escape vias.
  const Jf = sub(Pn, mul(u, Math.abs(oFar)))
  const V = sub(Jf, mul(u, clearRow))
  const off = offsetPolyline([...path.slice(0, -1), V, Jf], oFar)
  const sVia = Math.min(...escapes.map((e) => dot(e.via, u)))
  const farEnd = add(Pn, mul(u, Math.max(0, sVia - via.pad / 2 - rules.viaToTrace - 4 * lmin - dot(Pn, u))))
  const farPath: GuidedPt[] = [...off.slice(0, -2), { ...off[off.length - 2]!, layer: under }, off[off.length - 1]!, Pn, ...(dist(farEnd, Pn) > 1e-6 ? [farEnd] : [])]

  // Routing data: two buses, and the far lanes end on their escape vias, on `under`.
  const part = (suffix: string, names: string[]): SrjBus => ({ ...bus, busId: `${bus.busId}~${suffix}`, name: `${bus.name ?? bus.busId}~${suffix}`, connectionNames: names })
  const out: SimpleRouteJsonInput = {
    ...srj,
    buses: [...(srj.buses ?? []), part("near", near), part("far", far)],
    connections: srj.connections.map((c) => {
      const esc = escapes.find((x) => x.connection === c.name)
      if (!esc) return c
      return {
        ...c,
        pointsToConnect: c.pointsToConnect.map((q) =>
          dist(q, esc.pad) < 1e-6 ? { x: esc.via.x, y: esc.via.y, layer: under, pointId: `${c.name}_escape_via`, exitDirection: mul(u, -1) } : q,
        ),
      }
    }),
  }
  const base: BundleConfig = { ...cfg, farRow: undefined, layer }
  return {
    srj: out,
    bundles: [
      { ...base, bus: `${bus.busId}~near`, path: nearPath },
      { ...base, bus: `${bus.busId}~far`, path: farPath },
    ] as BundleConfig[],
    expanded: { label, near, far, layer, under, width: w, via, escapes, columns },
  }
}

/** Add each escape's via and stub to its lane's trace (the one that ends on the via), and to the report. */
export function finishFarRows(traces: SrjTrace[], exp: FarRowExpansion, report?: GuidedLanesReport): SrjTrace[] {
  if (!exp.expanded.length) return traces
  const byConn = new Map(exp.expanded.flatMap((x) => x.escapes.map((e) => [e.connection, { e, x }] as const)))
  const joined = traces.map((t) => {
    const hit = t.connection_name ? byConn.get(t.connection_name) : undefined
    if (!hit) return t
    const { e, x } = hit
    const r = t.route as unknown as Pt[]
    const atEnd = dist(r[r.length - 1]!, e.via) < 1e-6
    const atStart = dist(r[0]!, e.via) < 1e-6
    if (!atStart && !atEnd) return t
    const v = (from: string, to: string) => ({ route_type: "via", x: e.via.x, y: e.via.y, from_layer: from, to_layer: to, via_diameter: x.via.pad, via_hole_diameter: x.via.hole })
    const wire = (q: Pt) => ({ route_type: "wire" as const, x: q.x, y: q.y, width: x.width, layer: x.layer })
    if (atEnd) return { ...t, route: [...t.route, v(x.under, x.layer), ...e.stub.map(wire)] }
    return { ...t, route: [...[...e.stub].reverse().map(wire), v(x.layer, x.under), ...t.route] }
  })
  if (report)
    for (const x of exp.expanded)
      for (const b of report.bundles) {
        if (!b.lanes.some((l) => x.far.includes(l.connection))) continue
        for (const l of b.lanes) {
          const e = x.escapes.find((q) => q.connection === l.connection)
          if (!e) continue
          const s = polylineLength(e.stub)
          l.length += s
          l.uncoupledEnd += s
          ;(l.vias ??= []).push({ at: e.via, from: x.under, to: x.layer })
        }
        const lens = b.lanes.map((l) => l.length)
        b.skew = Math.max(...lens) - Math.min(...lens)
      }
  return joined
}

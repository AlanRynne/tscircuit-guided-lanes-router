/**
 * Threaded leads: a direct end whose pads sit behind another row of pads (the far row of a two-row pin header).
 * Each such pad's straight exit runs into a pad of the near row, so it can't leave straight like the others. A
 * person threads it between the near row's pads on the same layer: a 45° jog out of the pad into the gap beside
 * the pad in its way, then straight through the gap. On a 2.54 mm header with 1.5 mm pads the gap is about 1 mm,
 * room for two or three lanes at the usual widths.
 *
 * Each threaded pad gets a lead (pad centre → jog → through the gap), and its stub is built from the lead's end as
 * at a corner end (src/corner.ts): the lead's end is its virtual pad, facing along the path, and lanes are ordered
 * by virtual pads. Which gap a lane takes:
 *  - when the pad in the way carries another lane of the bus, the side that keeps the two lanes in the order the
 *    far end wants, so no lane swap is needed between them;
 *  - otherwise the side towards the path, else towards the other pads of the end;
 *  - the other side when the first gap is full.
 *
 * Nothing here checks the pads of other parts further out: stage 1's clearance check does, as for any stub.
 */
import { add, dot, mul, perpLeft, segShapeDist, type Pt, type RectShape } from "./geometry"
import type { CornerLead } from "./corner"

export interface ThreadPad<K> {
  key: K
  pos: Pt
  /** Exit direction (unit); only pads that leave along the path are threaded. */
  e: Pt
  /** How far the pad's copper reaches along e from its centre. */
  half: number
}

export interface ThreadObstacle {
  shape: RectShape
  /** Clearance a trace keeps from it. */
  gap: number
  /** True for this pad's own net (never in its way). */
  own: (key: unknown) => boolean
  /** The bus pad it is, when it is one (the lane's key), so a gap beside it can keep lane order. */
  lane?: unknown
}

export interface ThreadOptions<K> {
  /** Unit direction into the bundle. */
  u: Pt
  width: number
  pitch: number
  /** Trace-to-trace clearance between lanes in one gap (pitch less width by default). */
  laneGap?: number
  /** A point the lanes head for (the path's end point), for the side a lane takes past a pad of another net. */
  towards: Pt
  /**
   * -1 when lane `a` should run on the -m side of lane `b` (m = perpLeft(u)) to keep the far end's order, +1 for the
   * +m side, 0 when either does.
   */
  order: (a: K, b: unknown) => -1 | 0 | 1
}

export interface ThreadResult<K> {
  leads: Map<K, CornerLead>
  /** One line per threaded pad, for the report: which pad it passes, on which side. */
  notes: string[]
}

/** How far a shape reaches from its centre along unit d. */
const reachAlong = (s: RectShape, d: Pt) => {
  if (s.circle) return Math.min(s.width, s.height) / 2
  const r = ((s.rotation ?? 0) * Math.PI) / 180
  const lx = d.x * Math.cos(r) + d.y * Math.sin(r)
  const ly = -d.x * Math.sin(r) + d.y * Math.cos(r)
  return (Math.abs(lx) * s.width) / 2 + (Math.abs(ly) * s.height) / 2
}

/** Ahead of the pad's edge, how far a pad in the way may sit and still count as the near row of its part. */
const REACH = 1.5

/**
 * Leads for the pads at one end whose straight exit runs into another pad. Undefined when no pad's exit is blocked,
 * or when one is and no gap beside it takes the lane (the usual stubs then apply, and stage 1 says what is in the way).
 */
export function threadLeads<K>(pads: ThreadPad<K>[], obstacles: ThreadObstacle[], o: ThreadOptions<K>): ThreadResult<K> | undefined {
  const { u, width: w, pitch: p } = o
  const laneGap = o.laneGap ?? p - w
  if (pads.some((q) => dot(q.e, u) < 0.99)) return undefined
  const m = perpLeft(u)
  const lat = (q: Pt) => dot(q, m)
  const lon = (q: Pt) => dot(q, u)

  interface Need {
    pad: ThreadPad<K>
    blocker: ThreadObstacle
    row: ThreadObstacle[]
    /** Lateral interval for lane centres on each side of the blocker (side -1, +1), and the row's far edge along u. */
    gaps: Record<-1 | 1, [number, number]>
    near: number
    far: number
  }
  const needs: Need[] = []
  for (const pad of pads) {
    const from = add(pad.pos, mul(u, pad.half))
    const to = add(pad.pos, mul(u, pad.half + REACH))
    const hit = obstacles
      .filter((ob) => !ob.own(pad.key) && segShapeDist(from, to, ob.shape) - w / 2 < ob.gap - 1e-6)
      .sort((a, b) => lon(a.shape.center) - lon(b.shape.center))[0]
    if (!hit) continue
    // The blocker's row: pads abreast of it across the path, of its kind (pads, not big outlines).
    const big = (s: RectShape) => Math.max(s.width, s.height) > 6
    if (big(hit.shape)) return undefined
    const row = obstacles
      .filter((ob) => !big(ob.shape) && Math.abs(lon(ob.shape.center) - lon(hit.shape.center)) < 0.3)
      .sort((a, b) => lat(a.shape.center) - lat(b.shape.center))
    const bi = row.indexOf(hit)
    const tb = lat(hit.shape.center)
    const hb = reachAlong(hit.shape, m)
    const gapSide = (s: -1 | 1): [number, number] => {
      const nb = row[bi + s]
      const lo0 = tb + s * hb
      const edge = nb ? lat(nb.shape.center) - s * reachAlong(nb.shape, m) : s * Infinity
      const a = Math.min(lo0, edge)
      const b = Math.max(lo0, edge)
      const clrA = s > 0 ? hit.gap : (nb?.gap ?? 0)
      const clrB = s > 0 ? (nb?.gap ?? 0) : hit.gap
      return [a + clrA + w / 2, b - clrB - w / 2]
    }
    const near = Math.min(...row.map((ob) => lon(ob.shape.center) - reachAlong(ob.shape, u)))
    const far = Math.max(...row.map((ob) => lon(ob.shape.center) + reachAlong(ob.shape, u)))
    needs.push({ pad, blocker: hit, row, gaps: { [-1]: gapSide(-1), [1]: gapSide(1) } as Need["gaps"], near, far })
  }
  if (!needs.length) return undefined

  // Which side each threaded pad passes its blocker on, gap by gap (a gap is named by its two pads).
  const gapId = (n: Need, s: -1 | 1) => {
    const bi = n.row.indexOf(n.blocker)
    const a = s > 0 ? n.blocker : n.row[bi - 1]
    const b = s > 0 ? n.row[bi + 1] : n.blocker
    const id = (x?: ThreadObstacle) => (x ? `${x.shape.center.x.toFixed(3)},${x.shape.center.y.toFixed(3)}` : "open")
    return `${id(a)}|${id(b)}`
  }
  const capacity = (iv: [number, number]) => (iv[1] < iv[0] - 1e-9 ? 0 : !Number.isFinite(iv[1] - iv[0]) ? Infinity : Math.floor((iv[1] - iv[0]) / (w + laneGap) + 1e-9) + 1)
  const used = new Map<string, Need[]>()
  const sideOf = new Map<Need, -1 | 1>()
  const groupMid = lat(pads.reduce((s, q) => add(s, q.pos), { x: 0, y: 0 })) / pads.length
  for (const n of needs) {
    const want = n.blocker.lane !== undefined ? o.order(n.pad.key, n.blocker.lane) : 0
    const tLat = lat(o.towards) - lat(n.blocker.shape.center)
    const gLat = groupMid - lat(n.blocker.shape.center)
    const first: -1 | 1 = want !== 0 ? want : Math.abs(tLat) > 1e-3 ? (tLat > 0 ? 1 : -1) : gLat >= 0 ? 1 : -1
    let placed = false
    for (const s of [first, -first as -1 | 1]) {
      const id = gapId(n, s)
      const k = (used.get(id)?.length ?? 0) + 1
      if (k > capacity(n.gaps[s])) continue
      used.set(id, [...(used.get(id) ?? []), n])
      sideOf.set(n, s)
      placed = true
      break
    }
    if (!placed) return undefined
  }

  // Place the lanes in each gap side by side, in the order of their pads across the path, centred in the gap.
  const leads = new Map<K, CornerLead>()
  const notes: string[] = []
  for (const group of used.values()) {
    group.sort((a, b) => lat(a.pad.pos) - lat(b.pad.pos))
    const iv = group[0]!.gaps[sideOf.get(group[0]!)!]
    const span = (group.length - 1) * (w + laneGap)
    // An open side (past the end of the row) keeps the lanes as close to the row as the clearance allows.
    const lo = Number.isFinite(iv[0]) ? iv[0] : iv[1] - span
    const hi = Number.isFinite(iv[1]) ? iv[1] : iv[0] + span
    const start = (lo + hi) / 2 - span / 2
    group.forEach((n, i) => {
      const t = start + i * (w + laneGap)
      const q = n.pad.pos
      const dLat = t - lat(q)
      // The jog ends before the row's near edge with room for the trace's clearance, and starts no earlier than
      // the pad's centre; through the gap, the lead runs on to past the row's far edge.
      const clr = n.blocker.gap + w / 2
      const endLon = n.near - clr
      const a1 = Math.max(0, endLon - lon(q) - Math.abs(dLat))
      const A = add(q, mul(u, a1))
      const B = add(A, add(mul(u, Math.abs(dLat)), mul(m, dLat)))
      const V = add(q, add(mul(u, n.far + clr - lon(q)), mul(m, dLat)))
      const pts = a1 > 1e-6 ? [q, A, B, V] : [q, B, V]
      leads.set(n.pad.key, { pts })
      notes.push(`${String((n.pad as { label?: string }).label ?? "")}`.trim())
    })
  }
  // Leads must keep clear of every obstacle but their own pad, and of each other.
  const all = [...leads.entries()]
  for (const [key, l] of all) {
    for (let k = 1; k < l.pts.length; k++) {
      const a = l.pts[k - 1]!
      const b = l.pts[k]!
      for (const ob of obstacles) {
        if (ob.own(key)) continue
        if (segShapeDist(a, b, ob.shape) - w / 2 < ob.gap - 1e-6) return undefined
      }
    }
  }
  return { leads, notes }
}

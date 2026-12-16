// Prototype geometry for tapered taps and a T end, dropped into a routed board's circuit JSON in place of the
// router's traces, then DRC-checked with tscircuit's routing checks and rendered.
import { runAllRoutingChecks } from "@tscircuit/checks"
import { readFileSync, writeFileSync } from "node:fs"
import { writePcbSnapshot } from "../../tests/fixtures/snapshot"
type P = { x: number; y: number }
const O = import.meta.dir + "/out"
const W = 0.2, PITCH = 0.6, PAD_X = -30, X0 = -28.5 // innermost lane, as the router places it
const PIN_PITCH = 2.54, N = 16
const pinY = (k: number) => (k - 8.5) * PIN_PITCH // k = 1..16, pin1 at the bottom
const A = 0.3 // stub-to-lane chamfer leg
const G = 0.45 // a block's jog ends this far before the new stub

/**
 * One arm of a tapered tap column. `lanes` in join order (first joined runs outermost). Travel along y by `dir`.
 * Each lane: stub east to X0, then along the column; before each later stub, every lane present jogs east one
 * pitch (rank = lanes joined after it and still present); at `turn` it turns east (chamfer `c`).
 */
function arm(lanes: { k: number; turn: number; c: number; straight?: boolean }[], dir: 1 | -1, group = 1, g = G): Map<number, P[]> {
  const out = new Map<number, P[]>()
  const live = lanes.filter((l) => !l.straight)
  const groupOf = (i: number) => Math.floor(i / group)
  for (const L of lanes) if (L.straight) out.set(L.k, [{ x: PAD_X, y: pinY(L.k) }])
  for (let i = 0; i < live.length; i++) {
    const L = live[i], y0 = pinY(L.k), gi = groupOf(i)
    const gEnd = Math.min(live.length, (gi + 1) * group)
    // the group's later members pass west of it: its stub runs to its slot in the group
    let x = X0 + (gEnd - 1 - i) * PITCH
    const pts: P[] = [{ x: PAD_X, y: y0 }, { x: x - A, y: y0 }, { x, y: y0 + dir * A }]
    for (let j = gEnd; j < live.length; j += group) {
      const yj = pinY(live[j].k)
      if ((yj - L.turn) * dir >= 0) break
      const m = Math.min(group, live.length - j) // the block moves out by the next group's width
      pts.push({ x, y: yj - dir * (g + m * PITCH) }, { x: x + m * PITCH, y: yj - dir * g })
      x += m * PITCH
    }
    pts.push({ x, y: L.turn - dir * L.c }, { x: x + L.c, y: L.turn })
    out.set(L.k, pts)
  }
  return out
}

function trace(k: number, pts: P[], endPort: string) {
  return {
    type: "pcb_trace", pcb_trace_id: `proto_${k}`, connection_name: `source_trace_${k - 1}`, source_trace_id: `source_trace_${k - 1}`,
    route: pts.map((p, i) => ({ route_type: "wire", x: +p.x.toFixed(4), y: +p.y.toFixed(4), width: W, layer: "top",
      ...(i === 0 ? { start_pcb_port_id: `pcb_port_${k - 1}` } : {}), ...(i === pts.length - 1 ? { end_pcb_port_id: endPort } : {}) })),
  }
}

/** J2's pad for line k (identity map), from the base board. */
function j2(cj: any[], k: number): P & { port: string } {
  const pads = cj.filter((e) => e.type === "pcb_smtpad").slice(N) // J2's pads follow J1's
  const p = pads[k - 1]
  return { x: p.x, y: p.y, port: p.pcb_port_id }
}

/** Funnel: each lane leaves `from` y at x = xs and reaches its pad y at 45°, then runs to the pad. */
function finish(pts: P[], end: P, xs: number) {
  const last = pts[pts.length - 1]
  const dy = end.y - last.y
  if (Math.abs(dy) < 1e-6) return [...pts, { x: end.x, y: end.y }]
  return [...pts, { x: xs, y: last.y }, { x: xs + Math.abs(dy), y: end.y }, { x: end.x, y: end.y }]
}

async function emit(base: string, id: string, paths: Map<number, P[]>, xs: number) {
  const cj = JSON.parse(readFileSync(`${O}/${base}.json`, "utf8")).filter((e: any) => e.type !== "pcb_trace" && e.type !== "pcb_via" && !String(e.type).endsWith("_error"))
  for (const [k, pts] of paths) {
    const e = j2(cj, k)
    cj.push(trace(k, finish(pts, e, xs), e.port))
  }
  const drc = (await runAllRoutingChecks(cj as any)).filter((e: any) => !/not connected/.test(e.message))
  console.log(id, "drc", drc.length, drc.slice(0, 4).map((d: any) => d.message))
  writeFileSync(`${O}/${id}.json`, JSON.stringify(cj))
  writePcbSnapshot(cj, `${O}/${id}.svg`, { path: `${O}/${id}.png`, width: 1000 })
}

// SIDE, tapered: join order 1..16 going up; every lane turns east at the top, nested. Rank r = N - k (pin16 west,
// the outside of the turn). Chamfer legs: the inside lane gets cMin; each rank outward adds (2 - √2)·pitch.
{
  const top = 28, cMin = 0.6
  const lanes = Array.from({ length: N }, (_, i) => {
    const k = i + 1, r = N - k
    return { k, turn: top + (k - 8.5) * PITCH, c: cMin + (N - 1 - r) * (2 - Math.SQRT2) * PITCH }
  })
  await emit("SIDE-GUIDE-6", "SIDE-TAPER", arm(lanes, 1), 0)
  await emit("SIDE-GUIDE-6", "SIDE-STEP3", arm(lanes, 1, 3, 0.3), 0)
}

// MID, T end: pins 9 and 8 run straight in as the trunk's middle lanes; the arms above and below taper toward the
// junction and their lanes turn in beside them, nested. Turn levels go up from the middle at one pitch, skipping
// the bands where a block jogs for a later stub. Then the trunk closes to J2's pitch with one 45° funnel.
function midT(group: number, g: number, cT: number) {
  const levels = (ks: number[], sign: 1 | -1) => {
    // ks: upper arm 10..16 (sign +1) or lower arm 7..1 (sign -1), nearest the middle first
    const Y = new Map<number, number>()
    let y = Math.abs(pinY(9)) // the straight middle lane
    const bands: [number, number][] = []
    for (let i = 0; i < ks.length; i += group) {
      const yj = Math.abs(pinY(ks[i])) // jog before the group whose nearest-the-middle... (in travel order: last joined first here)
    }
    for (const k of ks) {
      y += PITCH
      // the lane must turn before its own stub and outside every jog band of pins nearer the middle
      for (;;) {
        const hit = ks.filter((j) => Math.abs(pinY(j)) < Math.abs(pinY(k))).some((j) => {
          const yj = Math.abs(pinY(j))
          return y + cT > yj + g - 0.15 && y < yj + g + group * PITCH + 0.15
        })
        if (!hit) break
        y += 0.1
      }
      Y.set(k, sign * y)
    }
    return Y
  }
  const up = [10, 11, 12, 13, 14, 15, 16], dn = [7, 6, 5, 4, 3, 2, 1]
  const YU = levels(up, 1), YD = levels(dn, -1)
  const upper = arm([...up].reverse().map((k) => ({ k, turn: YU.get(k)!, c: cT })).concat([{ k: 9, turn: 0, c: 0, straight: true }]), -1, group, g)
  const lower = arm([...dn].reverse().map((k) => ({ k, turn: YD.get(k)!, c: cT })).concat([{ k: 8, turn: 0, c: 0, straight: true }]), 1, group, g)
  console.log("upper turns", [...YU].map(([k, y]) => `${k}:${y.toFixed(2)}`).join(" "))
  return new Map([...upper, ...lower])
}
await emit("MID-AUTO45", "MID-T-TAPER", midT(1, 0.35, 0.3), X0 + 8)
await emit("MID-AUTO45", "MID-T-STEP3", midT(3, 0.3, 0.3), X0 + 8)

// MID, V fan (the shape in Alan's screenshot): every pin runs straight out, then the bus closes at 45°.
{
  const m = new Map<number, P[]>()
  for (let k = 1; k <= N; k++) m.set(k, [{ x: PAD_X, y: pinY(k) }])
  await emit("MID-AUTO45", "MID-V-FAN", m, X0)
}

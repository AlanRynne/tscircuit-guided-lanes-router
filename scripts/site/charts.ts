import { esc } from "./markdown"
import type { Site } from "./html"

interface Row {
  label: string
  a: number
  b: number
}

const W = 900
const LEFT = 190
const RIGHT = 120

/** Horizontal paired bars: guided-lanes (a) over default (b). Log scale when asked. */
function paired(id: string, title: string, rows: Row[], o: { log?: boolean; unit?: string; digits?: number }) {
  const rowH = 24
  const H = rows.length * rowH + 40
  const max = Math.max(...rows.flatMap((r) => [r.a, r.b]), 1)
  const min = 10
  const plot = W - LEFT - RIGHT
  const x = (v: number) => (o.log ? (Math.log10(Math.max(v, min)) - Math.log10(min)) / (Math.log10(max) - Math.log10(min) || 1) : v / max) * plot
  const ticks = o.log ? [10, 100, 1000, 10000, 100000].filter((t) => t <= max * 1.01) : niceTicks(max)
  const fmtV = (v: number) => (o.digits ? v.toFixed(o.digits) : String(Math.round(v)))
  const grid = ticks.map((t) => `<line class="grid" x1="${LEFT + x(t)}" x2="${LEFT + x(t)}" y1="22" y2="${H - 6}"/><text class="muted" x="${LEFT + x(t)}" y="14" text-anchor="middle">${t >= 1000 && o.log ? `${t / 1000} s` : t}${o.unit && !(t >= 1000 && o.log) ? ` ${o.unit}` : ""}</text>`).join("")
  const bars = rows
    .map((r, i) => {
      const y = 28 + i * rowH
      const wa = Math.max(x(r.a), 1.5)
      const wb = Math.max(x(r.b), 1.5)
      return `<text x="${LEFT - 8}" y="${y + 12}" text-anchor="end">${esc(r.label)}</text>
<rect class="ours" x="${LEFT}" y="${y}" width="${wa}" height="8"><title>${esc(r.label)}: guided-lanes ${fmtV(r.a)}${o.unit ? ` ${o.unit}` : ""}</title></rect><text class="muted" x="${LEFT + wa + 4}" y="${y + 8}">${fmtV(r.a)}</text>
<rect class="theirs" x="${LEFT}" y="${y + 9}" width="${wb}" height="8"><title>${esc(r.label)}: default ${fmtV(r.b)}${o.unit ? ` ${o.unit}` : ""}</title></rect><text class="muted" x="${LEFT + wb + 4}" y="${y + 17}">${fmtV(r.b)}</text>`
    })
    .join("\n")
  return `<div class="chart"><h3 id="${id}">${esc(title)}</h3><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)}: bars for guided-lanes and the default router per board; the table below has the numbers">${grid}${bars}</svg></div>`
}

function niceTicks(max: number) {
  const step = 10 ** Math.floor(Math.log10(max / 4 || 1))
  const m = [1, 2, 5, 10].find((k) => max / (step * k) <= 5) ?? 10
  const out: number[] = []
  for (let v = 0; v <= max; v += step * m) out.push(v)
  return out
}

/** Length of guided-lanes as a multiple of the default router's, one bar per board, 1.0 marked. */
function ratioChart(rows: { label: string; r: number }[]) {
  const rowH = 17
  const H = rows.length * rowH + 40
  const cap = 2
  const plot = W - LEFT - RIGHT
  const x = (v: number) => (Math.min(v, cap) / cap) * plot
  const ticks = [0, 0.5, 1, 1.5, 2]
  const grid = ticks.map((t) => `<line class="grid" x1="${LEFT + x(t)}" x2="${LEFT + x(t)}" y1="22" y2="${H - 6}"${t === 1 ? ' style="stroke-width:2"' : ""}/><text class="muted" x="${LEFT + x(t)}" y="14" text-anchor="middle">${t === 1 ? "1.0 = same" : t === 2 ? "2.0+" : t}</text>`).join("")
  const bars = rows
    .map((q, i) => {
      const y = 28 + i * rowH
      return `<text x="${LEFT - 8}" y="${y + 9}" text-anchor="end">${esc(q.label)}</text><rect class="${q.r <= 1.005 ? "ours" : "theirs"}" x="${LEFT}" y="${y}" width="${Math.max(x(q.r), 1.5)}" height="11"><title>${esc(q.label)}: ${q.r.toFixed(2)}× the default router's length</title></rect><text class="muted" x="${LEFT + x(q.r) + 4}" y="${y + 9}">${q.r.toFixed(2)}×${q.r > cap ? " (off scale)" : ""}</text>`
    })
    .join("\n")
  return `<div class="chart"><h3 id="chart-length">Total length: guided-lanes ÷ default</h3>
<p class="legend"><span><span class="swatch" style="background:var(--ours)"></span>guided-lanes is shorter or equal</span><span><span class="swatch" style="background:var(--theirs)"></span>guided-lanes is longer</span></p>
<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Total length of guided-lanes as a multiple of the default router's, per board; the table below has the numbers">${grid}${bars}</svg></div>`
}

export function charts(site: Site) {
  const ok = (run: any) => run?.data?.routed !== undefined && run.data.routed === run.data.total && run.data.errors === 0
  const rs = site.results.filter((r) => !r.error && !r.entry.expect && ok(r.guided) && ok(r.default))
  const label = (r: (typeof rs)[number]) => r.entry.key
  if (!rs.length) return "<p>No board was routed completely by both routers.</p>"
  const g = (r: (typeof rs)[number]) => r.guided!.data
  const d = (r: (typeof rs)[number]) => r.default!.data
  return [
    ratioChart(rs.map((r) => ({ label: label(r), r: g(r).length / d(r).length }))),
    paired("chart-bends", "Bends", rs.map((r) => ({ label: label(r), a: g(r).bends, b: d(r).bends })), {}),
    paired("chart-drc", "DRC errors", rs.map((r) => ({ label: label(r), a: g(r).drc, b: d(r).drc })), {}),
    paired("chart-time", "Time (log scale)", rs.map((r) => ({ label: label(r), a: g(r).ms, b: d(r).ms })), { log: true, unit: "ms" }),
  ].join("\n")
}

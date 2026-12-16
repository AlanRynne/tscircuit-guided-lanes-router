// node probes/bugfix-1216/render.cjs before.json after.json outDir   — side-by-side PNGs (needs playwright).
const fs = require("fs")
const { chromium } = require("playwright")
const [before, after, outDir] = process.argv.slice(2)
const B = JSON.parse(fs.readFileSync(before, "utf8"))
const A = JSON.parse(fs.readFileSync(after, "utf8"))
const views = { "trace-via-row": { x0: -31, x1: -17, y0: -2.4, y1: 2.4 }, "swap-025": { x0: -31, x1: -18, y0: -2.6, y1: 2.6 } }
const colors = { top: "#d23434", bottom: "#3a6fd8" }
const panel = (r, v, title, W, H) => {
  const s = Math.min(W / (v.x1 - v.x0), (H - 40) / (v.y1 - v.y0))
  const X = (x) => (x - v.x0) * s
  const Y = (y) => 40 + (v.y1 - y) * s
  let g = `<rect width="${W}" height="${H}" fill="#111"/><text x="12" y="26" fill="#eee" font-family="sans-serif" font-size="18">${title}</text>`
  for (const o of r.srj.obstacles) g += `<rect x="${X(o.center.x - o.width / 2)}" y="${Y(o.center.y + o.height / 2)}" width="${o.width * s}" height="${o.height * s}" fill="${o.connectedTo.length ? "#b08a2e" : "#555"}" opacity="0.85"/>`
  for (const t of r.traces ?? []) {
    const rt = t.route
    for (let i = 1; i < rt.length; i++) {
      const a = rt[i - 1], b = rt[i]
      if (a.route_type !== "wire" || b.route_type !== "wire") continue
      g += `<line x1="${X(a.x)}" y1="${Y(a.y)}" x2="${X(b.x)}" y2="${Y(b.y)}" stroke="${colors[b.layer] ?? "#3c3"}" stroke-width="${(b.width ?? 0.15) * s}" stroke-linecap="round" opacity="0.9"/>`
    }
    for (const p of rt) if (p.route_type === "via") g += `<circle cx="${X(p.x)}" cy="${Y(p.y)}" r="${0.15 * s}" fill="#ddd"/><circle cx="${X(p.x)}" cy="${Y(p.y)}" r="${0.1 * s}" fill="#111"/>`
  }
  if (r.error) {
    const words = r.error.split(" "); const lines = [""]
    for (const w of words) { if ((lines[lines.length - 1] + " " + w).length > 70) lines.push(""); lines[lines.length - 1] += (lines[lines.length - 1] ? " " : "") + w }
    g += lines.map((l, i) => `<text x="12" y="${H - 20 - (lines.length - 1 - i) * 22}" fill="#ff8080" font-family="monospace" font-size="15">${l.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</text>`).join("")
  }
  return g
}
;(async () => {
  const br = await chromium.launch()
  const pg = await br.newPage({ deviceScaleFactor: 2, viewport: { width: 1300, height: 520 } })
  for (const id of Object.keys(views)) {
    const W = 640, H = 500
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${2 * W + 10}" height="${H}"><rect width="100%" height="100%" fill="#222"/><g>${panel(B[id], views[id], `Before (dev): ${id}`, W, H)}</g><g transform="translate(${W + 10},0)">${panel(A[id], views[id], `After: ${id}`, W, H)}</g></svg>`
    await pg.setContent(`<body style="margin:0;background:#222">${svg}</body>`)
    await pg.screenshot({ path: `${outDir}/${id}.png`, clip: { x: 0, y: 0, width: 2 * W + 10, height: H } })
  }
  await br.close()
})()

const { chromium } = require('playwright'); const fs = require('fs')
const [id, title, out] = process.argv.slice(2)
const r = JSON.parse(fs.readFileSync('/tmp/hand/last.json','utf8'))
;(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1400, height: 720 }, deviceScaleFactor: 2 })
  const img = (f) => 'data:image/svg+xml;base64,' + fs.readFileSync(f).toString('base64')
  const col = (t, f) => `<div style="flex:1;text-align:center"><div style="font:600 16px sans-serif;margin:6px">${t}</div><img src="${img(f)}" style="width:100%;height:600px;object-fit:contain;border:1px solid #ccc"></div>`
  await p.setContent(`<div style="padding:10px;background:#fff"><div style="font:700 20px sans-serif;margin:4px 6px">${title}</div><div style="display:flex;gap:12px">${col(`Pipeline 9: pass, DRC ${r.def.drc}, ${r.def.vias} vias, ${r.def.len} mm, ${(r.def.ms/1000).toFixed(1)} s`, `/tmp/hand/${id}.def.svg`)}${col(r.ours.ok ? `Guided lanes: pass, DRC 0, ${r.ours.vias} vias, ${r.ours.len} mm, ${(r.ours.ms/1000).toFixed(2)} s` : 'Guided lanes: fail', `/tmp/hand/${id}.ours.svg`)}</div><div style="font:14px sans-serif;color:#555;margin:6px">Green dashed: the hand-drawn guide. Red traces: top layer, blue: bottom.</div></div>`)
  await p.screenshot({ path: out, fullPage: true }); await b.close()
})()

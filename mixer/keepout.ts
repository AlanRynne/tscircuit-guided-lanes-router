import { pointSegDist } from "../src/geometry"
for (const f of process.argv.slice(2)) {
  const cj = JSON.parse(await Bun.file(f).text()) as any[]
  const kos = cj.filter((e) => e.type === "pcb_keepout")
  let hits = 0
  for (const t of cj.filter((e) => e.type === "pcb_trace")) {
    const r = t.route
    for (let i = 0; i < r.length - 1; i++) {
      const a = r[i], b = r[i + 1]
      if (a.route_type !== "wire" || b.route_type !== "wire" || a.layer !== "top" || b.layer !== "top") continue
      for (const k of kos) {
        const n = 20
        for (let s = 0; s <= n; s++) {
          const x = a.x + ((b.x - a.x) * s) / n, y = a.y + ((b.y - a.y) * s) / n
          if (Math.abs(x - k.center.x) < k.width / 2 && Math.abs(y - k.center.y) < k.height / 2) { hits++; break }
        }
      }
    }
  }
  console.log(f, "top segments entering a keepout:", hits)
}

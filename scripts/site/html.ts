import { copyFileSync, mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { esc } from "./markdown"
import type { Result } from "./collect"
import type { RunResult } from "./jobs"
import { fmtConfig, fixtureSource } from "./source"

export const REPO = "https://github.com/AlanRynne/tscircuit-guided-lanes-router"
export const SITE_URL = "https://alanrynne.github.io/tscircuit-guided-lanes-router/"
export const blob = (path: string) => `${REPO}/blob/main/${path}`

export const NAV: [string, string][] = [
  ["index.html", "Home"],
  ["features.html", "Features"],
  ["docs.html", "Docs"],
  ["examples.html", "Examples"],
  ["mixer.html", "Mixer boards"],
  ["compare.html", "Comparison"],
  ["benchmark.html", "Benchmark"],
]

export class Site {
  pages = new Map<string, string>()
  constructor(public out: string, public results: Result[]) {}
  get(key: string) {
    return this.results.find((r) => r.entry.key === key)!
  }
  /** Copy a rendered SVG into img/ and return its relative URL. */
  asset(r: Result, variant: "ref" | "guided" | "default"): string | undefined {
    const run: RunResult | undefined = variant === "ref" ? r.unrouted : r[variant]
    if (!run?.svg) return undefined
    const rel = `img/${r.entry.key}-${variant}.svg`
    mkdirSync(join(this.out, "img"), { recursive: true })
    copyFileSync(run.svg, join(this.out, rel))
    return rel
  }
  write(file: string, html: string) {
    const p = join(this.out, file)
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, html)
    this.pages.set(file, html)
  }
}

export function layout(o: { file: string; title: string; body: string; narrow?: boolean; description?: string }) {
  const nav = NAV.map(([href, label]) => `<a href="${href}"${href === o.file ? ' aria-current="page"' : ""}>${label}</a>`).join("")
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(o.title)}${o.file === "index.html" ? "" : " · guided-lanes"}</title>
<meta name="description" content="${esc(o.description ?? "guided-lanes: exact-pitch bus and differential-pair routing for tscircuit, along a path you draw.")}">
<link rel="stylesheet" href="style.css">
<script>try{var t=localStorage.getItem("theme");if(t)document.documentElement.setAttribute("data-theme",t)}catch(e){}</script>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="site"><div class="bar">
<a class="brand" href="index.html">guided-lanes</a>
<nav aria-label="Main">${nav}<a href="${REPO}">GitHub</a></nav>
<button class="toggle" id="theme-toggle" type="button">Dark theme</button>
</div></header>
<main id="main"${o.narrow ? ' class="narrow"' : ""}>
${o.body}
</main>
<footer class="site">guided-lanes · <a href="${REPO}">source on GitHub</a> · images are rendered at build time from the repository's own boards</footer>
<dialog class="zoom" id="zoom" aria-label="Enlarged board image">
<div class="zoom-bar">
<button type="button" data-act="close">Close (Esc)</button>
<button type="button" data-act="in" aria-label="Zoom in">+</button>
<button type="button" data-act="out" aria-label="Zoom out">−</button>
<button type="button" data-act="fit">Fit (0)</button>
<span class="tabs" role="group" aria-label="Switch image (keys 1-3, arrows)"></span>
<span class="cap" aria-live="polite"></span>
</div>
<div class="zoom-stage"><img alt=""></div>
</dialog>
<script src="site.js"></script>
</body>
</html>
`
}

export const code = (src: string, lang = "tsx") => `<pre><code class="language-${lang}">${esc(src)}</code></pre>`

/* ---------- Result helpers ---------- */

export const fmt = (n: number | undefined, d = 1) => (n === undefined || !Number.isFinite(n) ? "–" : n.toFixed(d))
export const pct = (n: number | undefined) => (n === undefined ? "–" : `${Math.round(n * 100)}%`)

export interface Outcome {
  label: string
  cls: "ok" | "bad" | "warn"
  detail?: string
}
/** One sentence on how a router did on this board. */
export function outcome(run: RunResult | undefined): Outcome {
  if (!run) return { label: "not run", cls: "bad" }
  const d = run.data
  if (run.status === "timeout") return { label: "timed out", cls: "bad", detail: d?.fatal }
  if (run.status === "crash") return { label: "crashed", cls: "bad", detail: d?.fatal }
  if (run.status === "failed") return { label: `failed, 0/${d.total} routed`, cls: "bad", detail: errorLine(d) }
  if (run.status === "partial" || d.errors > 0) return { label: `${d.routed}/${d.total} routed, ${d.errors} error(s)`, cls: "warn", detail: errorLine(d) }
  if (d.drc > 0) return { label: `${d.routed}/${d.total} routed, ${d.drc} DRC`, cls: "warn", detail: d.drcSample?.[0] }
  return { label: `${d.routed}/${d.total} routed, clean`, cls: "ok" }
}

/** The router's own error message (a "CODE in bundle ..." line when there is one). */
export function errorLine(d: any): string | undefined {
  const msgs: string[] = d?.errorMessages ?? []
  return msgs.find((m) => /^[A-Z_]+ in bundle/.test(m)) ?? msgs[0]
}

export function guideNote(r: Result): { text: string; role: "followed" | "hint" | "none" } {
  const bundles: any[] = r.unrouted?.data?.bundles ?? []
  const guides: any[] = r.unrouted?.data?.guides ?? []
  if (!guides.length) return { text: "No guide drawn: the router uses the straight line between the pad groups.", role: "none" }
  const nb = guides.reduce((a, g) => a + g.branches.length, 0)
  const shape = `${guides.length > 1 ? `${guides.length} bundles, ` : ""}path${nb ? ` + ${nb} branch${nb > 1 ? "es" : ""}` : ""}`
  const hint = bundles.some((b) => b.tree && (b.tree === "auto" || b.tree.planner !== "guides"))
  if (hint) return { text: `Drawn ${shape}. Only a hint here: the search planner (tree: "auto") picks its own tree.`, role: "hint" }
  if (bundles.some((b) => b.tree?.planner === "guides")) return { text: `Drawn ${shape}. This is the tree the lanes follow (planner: "guides").`, role: "followed" }
  return { text: `Drawn ${shape}. The lanes follow it exactly as drawn.`, role: "followed" }
}

interface FigureOpts {
  group: string
  big?: boolean
}
/** One image with its caption: a button that opens the viewer. */
function figure(site: Site, r: Result, variant: "ref" | "guided" | "default", o: FigureOpts) {
  const names = { ref: "Reference tree", guided: "guided-lanes", default: "tscircuit default autorouter" }
  const swatch = { ref: "var(--guide)", guided: "var(--ours)", default: "var(--theirs)" }[variant]
  const url = site.asset(r, variant)
  const label = { ref: "Reference", guided: "guided-lanes", default: "default" }[variant]
  let sub = ""
  let extra = ""
  if (variant === "ref") sub = esc(guideNote(r).text)
  else {
    const out = outcome(r[variant])
    sub = `<span class="badge ${out.cls}">${esc(out.label)}</span>`
    if (out.detail && out.cls !== "ok") extra = `<div class="errmsg">${esc(out.detail.slice(0, 420))}</div>`
  }
  const cap = `${r.entry.key} – ${names[variant]}`
  const shot = url
    ? `<button class="shot" type="button" data-group="${esc(o.group)}" data-full="${url}" data-label="${label}" data-caption="${esc(cap)}" aria-label="Enlarge: ${esc(cap)}"><img src="${url}" alt="${esc(cap)}" loading="lazy"></button>`
    : `<div class="shot empty" role="img" aria-label="${esc(cap)}: no image">${esc(outcome(r[variant as "guided" | "default"]).label)}<br>no board image</div>`
  return `<figure>${shot}<figcaption><strong><span class="swatch" style="background:${swatch}"></span>${names[variant]}</strong><span class="sub">${sub}</span>${extra}</figcaption></figure>`
}

export const threeUp = (site: Site, r: Result, group = r.entry.key) =>
  `<div class="three">${(["ref", "guided", "default"] as const).map((v) => figure(site, r, v, { group })).join("")}</div>`

export const figures = (site: Site, r: Result, variants: ("ref" | "guided" | "default")[], group: string) =>
  `<div class="${variants.length === 1 ? "one" : variants.length === 2 ? "two" : "three"}">${variants.map((v) => figure(site, r, v, { group })).join("")}</div>`

/** Metrics table: ours against the default router, the better value in bold where they differ. */
export function metricsTable(r: Result) {
  const g = r.guided?.data
  const d = r.default?.data
  const gOk = r.guided?.status !== "crash" && r.guided?.status !== "timeout" && g?.routed !== undefined
  const dOk = r.default?.status !== "crash" && r.default?.status !== "timeout" && d?.routed !== undefined
  const row = (name: string, a: any, b: any, f: (v: any) => string, lowerIsBetter = true, both = true) => {
    let ca = ""
    let cb = ""
    if (both && typeof a === "number" && typeof b === "number" && Math.abs(a - b) > 1e-9) {
      const aBetter = lowerIsBetter ? a < b : a > b
      ca = aBetter ? "win" : "lose"
      cb = aBetter ? "lose" : "win"
    }
    return `<tr><th scope="row">${name}</th><td class="num ${ca}">${a === undefined ? "–" : f(a)}</td><td class="num ${cb}">${b === undefined ? "–" : f(b)}</td></tr>`
  }
  const none = (v: any) => String(v)
  const routedCell = (x: any) => `${x.routed}/${x.total}`
  const rows = [
    `<tr><th scope="row">Routed</th><td class="num">${gOk ? routedCell(g) : outcome(r.guided).label}</td><td class="num">${dOk ? routedCell(d) : `<span class="fail">${outcome(r.default).label}</span>`}</td></tr>`,
    row("Total length (mm)", gOk ? g.length : undefined, dOk ? d.length : undefined, (v) => fmt(v, 1)),
    row("Bends", gOk ? g.bends : undefined, dOk ? d.bends : undefined, none),
    row("Vias", gOk ? g.vias : undefined, dOk ? d.vias : undefined, none),
    row("DRC errors", gOk ? g.drc : undefined, dOk ? d.drc : undefined, none),
    row("Grouped, within 1 mm", gOk ? g.grouped : undefined, dOk ? d.grouped : undefined, pct, false),
    row("Time (ms)", gOk ? g.ms : undefined, dOk ? d.ms : undefined, none),
    g?.report
      ? `<tr><th scope="row">Detour, max / mean</th><td class="num">${fmt(g.report.detourMax, 2)} / ${fmt(g.report.detourMean, 2)}</td><td class="num">not measured</td></tr>`
      : "",
    // Match groups (Phase 4 N): pass or fail per group, as tscircuit's DRC measures length.
    ...((g?.report?.matchGroups ?? []) as any[]).map(
      (m) =>
        `<tr><th scope="row">Match group ${esc(m.bundle)}</th><td class="num ${m.pass ? "win" : "lose"}">${m.pass ? "pass" : "fail"}: spread ${fmt(m.spread, 3)}${m.tolerance !== undefined ? ` / ${fmt(m.tolerance, 3)}` : ""} mm${m.target ? `, lengths ${m.target.min !== undefined ? fmt(m.target.min, 2) : "–"} to ${m.target.max !== undefined ? fmt(m.target.max, 2) : "–"} mm` : ""} (${m.members} lines${m.unmeasured ? `, ${m.unmeasured} not routed yet` : ""})</td><td class="num">not measured</td></tr>`,
    ),
    ...((g?.report?.zones ?? []) as any[]).map(
      (z) => `<tr><th scope="row">Tuning zone ${esc(z.bundle)}</th><td class="num">${fmt(z.length, 1)} mm long, ${fmt(z.width, 1)} mm wide, ${z.lanes} lines tuned</td><td class="num">–</td></tr>`,
    ),
  ]
  let verdict = ""
  if (gOk && dOk && g.routed > 0 && d.routed > 0 && g.routed === d.routed) {
    const dl = (g.length / d.length - 1) * 100
    if (Math.abs(dl) >= 1) verdict = `<p class="note">On length, guided-lanes is <strong>${Math.abs(dl).toFixed(0)}% ${dl > 0 ? "longer" : "shorter"}</strong> than the default router${dl > 0 ? ": the price of an exact pitch and a grouped bundle" : ""}.</p>`
    else verdict = `<p class="note">Both routers use about the same total length.</p>`
  }
  return `<div class="table-wrap"><table class="metrics"><thead><tr><th>Metric</th><th><span class="swatch" style="background:var(--ours)"></span>guided-lanes</th><th><span class="swatch" style="background:var(--theirs)"></span>tscircuit default</th></tr></thead><tbody>${rows.join("")}</tbody></table></div>${verdict}`
}

/** A complete example: heading, 3-up, metrics, and a collapsible with config and source. */
export function exampleBlock(site: Site, r: Result, o: { headingLevel?: 2 | 3; extra?: string } = {}) {
  const e = r.entry
  const h = o.headingLevel ?? 3
  const badges: string[] = []
  const gOut = outcome(r.guided)
  const dOut = outcome(r.default)
  if (e.expect) badges.push(`<span class="badge">expects ${e.expect}</span>`)
  badges.push(`<span class="badge ${gOut.cls}">ours: ${esc(gOut.label)}</span>`)
  badges.push(`<span class="badge ${dOut.cls}">default: ${esc(dOut.label)}</span>`)
  if (r.error) {
    return `<section class="example" id="${e.key}"><header><h${h}><span class="id">${esc(e.key)}</span>${esc(e.title)}</h${h}></header><p class="fail">Could not be rendered: ${esc(r.error)}</p></section>`
  }
  const bundles = r.unrouted?.data?.bundles ?? []
  // Fixtures defined outside examples/fixtures.tsx, by the example file they mirror.
  const own: Record<string, string> = { MINIMAL: "examples/minimal.tsx", KEYPAD: "examples/keypad.tsx", "KEYPAD-PLAIN": "examples/keypad.tsx", HANDOFF: "examples/handoff.tsx" }
  const src = e.kind === "fixture" && !own[e.id] ? fixtureSource(e.id) : undefined
  const files = e.kind === "mixer" ? ["mixer/problems.tsx", `mixer/${e.id}.tsx`] : own[e.id] ? ["scripts/site/extra.tsx", own[e.id]!] : [src?.file ?? "examples/fixtures.tsx", `examples/${e.id}.circuit.tsx`]
  const links = files.map((f) => `<a href="${blob(f)}">${f}</a>`).join(", ")
  const envLine = Object.keys(e.env).length
    ? `<p class="note">Settings: ${Object.entries(e.env).map(([k, v]) => `<code>${k}=${esc(v)}</code>`).join(" ")}</p>`
    : ""
  const orderLine = r.order
    ? `<details><summary>Breakout order wired (planned with free pins), pin 1 first</summary><p><code>${esc(r.order.join(", "))}</code></p></details>`
    : ""
  return `<section class="example" id="${e.key}">
<header><h${h}><span class="id">${esc(e.key)}</span>${esc(e.title)}</h${h}><div class="badges">${badges.join("")}</div></header>
${e.note ? `<p class="note">${esc(e.note)}</p>` : ""}${envLine}
${threeUp(site, r)}
${metricsTable(r)}
${o.extra ?? ""}
<details><summary>Config and code</summary>
<p>Bundle config as given to <code>guidedLanes({ bundles })</code> (points rounded to 0.01 mm):</p>
${code(`bundles: ${fmtConfig(bundles)}`, "ts")}
${src ? `<p>Fixture definition (<a href="${blob(src.file)}">${src.file}</a>):</p>${code(src.code)}` : ""}
<p>Source: ${links}</p>
${orderLine}
</details>
</section>`
}

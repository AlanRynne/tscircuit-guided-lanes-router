import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { ROOT } from "./jobs"
import { esc, markdown } from "./markdown"
import { REPO, SITE_URL, Site, blob, code, exampleBlock, figures, fmt, layout, outcome, pct, threeUp } from "./html"
import { errorCodes, interfaceDocs } from "./docsgen"
import { MIXER_SHOWN, catalogGroups, fixtureGroups, mixerEntries, type Entry } from "./entries"
import type { Result } from "./collect"
import { charts } from "./charts"
import { featuresPage } from "./features"
import { BENCH_BOARDS, TARGETS, benchmark, type Bench, type BenchRow } from "./bench"

const read = (p: string) => readFileSync(join(ROOT, p), "utf8")

export function buildPages(site: Site) {
  home(site)
  featuresPage(site)
  docs(site)
  gallery(site)
  mixer(site)
  compare(site)
  bench(site)
}

/* ---------------- Home ---------------- */

function home(site: Site) {
  const minimal = read("examples/minimal.tsx")
  const body = `
<section class="hero">
<h1>Exact-pitch bus and differential-pair routing for tscircuit</h1>
<p class="lede">guided-lanes is a routing phase that routes an N-trace bus, or a differential pair, along a path you draw. Lanes stay at an exact centre-to-centre pitch and stay together from end to end. It plugs into <code>&lt;autoroutingphase algorithmFn&gt;</code>, so tscircuit's own routing is untouched.</p>
<p><a class="btn" href="features.html">See the features</a><a class="btn secondary" href="examples.html">Browse the examples</a><a class="btn secondary" href="compare.html">Compare with the default router</a></p>
</section>

<h2 id="why">Why</h2>
<div class="cards">
<div class="card"><h3>Exact-pitch lanes</h3><p>Lane <em>i</em> of <em>N</em> sits at (i − (N−1)/2)·p from the path, so the pitch is exact, not "about". Corners are cut to 45° and sized by the lanes they carry.</p></div>
<div class="card"><h3>Taps</h3><p>Start pads need not sit together. Each one joins the bundle beside where it is, with one 45° jog, so a key matrix or a row of strips collects along the way.</p></div>
<div class="card"><h3>Trees</h3><p>Draw a trunk and branches, or let the planner find them. Branches merge as one block, so grouped lines stay grouped and arrive in a known order.</p></div>
<div class="card"><h3>Honest errors</h3><p>The router never returns a partial route. Each failure names the bundle, the place and a fix. See <a href="features.html#errors">the real messages</a>.</p></div>
</div>

<h2 id="see">Reference tree, ours, theirs</h2>
<p>Every example on this site is rendered three ways: the <strong>reference tree</strong> (the path and branches the designer drew, in yellow, over the unrouted board), the <strong>guided-lanes</strong> result, and the result of <strong>tscircuit's default autorouter</strong> on the same lines. The tables list routed count, length, bends, vias, DRC errors and time, and say so when a router fails or is far longer.</p>
${threeUp(site, site.get("MINIMAL"), "home-minimal")}
<p class="note">The minimal example below. <a href="examples.html#MINIMAL">Metrics and config</a>.</p>

<h2 id="minimal">The smallest example</h2>
<p>This is <a href="${blob("examples/minimal.tsx")}"><code>examples/minimal.tsx</code></a>: a phase, four traces tagged with it, and the bus that groups them.</p>
${code(minimal)}

<h2 id="install">Install and use</h2>
<p>The package is not on npm yet. Add it from the repository, with tscircuit's core and props as peers:</p>
${code(`bun add github:AlanRynne/tscircuit-guided-lanes-router @tscircuit/core @tscircuit/props`, "bash")}
<ol>
<li>Create a phase: <code>&lt;autoroutingphase name="lanes" phaseIndex={1} algorithmFn={guidedLanes({ bundles })} /&gt;</code>.</li>
<li>Tag the traces that belong to it with <code>routingPhaseIndex={1}</code>, and group them with a <code>&lt;bus&gt;</code> or a <code>&lt;differentialpair&gt;</code>. A pair's traces must carry the index too.</li>
<li>Give each bundle a <code>path</code> in absolute board millimetres, at multiples of 45°. Add <code>onReport</code> to read lengths, skew, detour and the tree it used.</li>
</ol>
<p>From a clone of the repository:</p>
${code(`bun install
bun run test             # the quick suite: fixtures rendered in tscircuit with DRC
bun run test:all         # everything, with fuzz and the mixer boards
bun run site             # rebuild this site into site/dist/
bun run pin-order DIRECT-AUTO`, "bash")}
<p>Next: <a href="features.html">Features</a> · <a href="docs.html">Docs</a> · <a href="examples.html">Examples</a> · <a href="mixer.html">Mixer boards</a> · <a href="compare.html">Comparison</a></p>
`
  site.write("index.html", layout({ file: "index.html", title: "guided-lanes: exact-pitch lane routing for tscircuit", body }))
}

/* ---------------- Docs ---------------- */

/** Error code → a fixture that raises it and the router's real message, from this build's renders. */
function errorExamples(site: Site): Map<string, { id: string; msg: string }> {
  const msgFor = new Map<string, { id: string; msg: string }>()
  // Boards the gallery shows first, so the link lands on a rendered board where there is one.
  const shown = new Set(fixtureGroups.flatMap((g) => g.entries.map((e) => e.key)))
  const rs = [...site.results].sort((a, b) => +shown.has(b.entry.key) - +shown.has(a.entry.key))
  for (const r of rs) {
    const x = r.entry.expect
    if (!x || msgFor.has(x)) continue
    const m = (r.guided?.data?.errorMessages ?? []).find((s: string) => s.startsWith(x))
    if (m) msgFor.set(x, { id: r.entry.key, msg: m })
  }
  return msgFor
}

const mdLink = (href: string) => (/^(https?:|#|mailto:)/.test(href) ? href : blob(href))

function docs(site: Site) {
  const readme = markdown(read("README.md"), { link: mdLink })
  const fieldRows = (rows: ReturnType<typeof interfaceDocs>) =>
    `<div class="table-wrap"><table><thead><tr><th>Field</th><th>Type</th><th>Meaning</th></tr></thead><tbody>${rows
      .map((o) => `<tr><td><code>${esc(o.name)}${o.optional ? "?" : ""}</code></td><td><code>${esc(o.type)}</code></td><td>${esc(o.doc)}</td></tr>`)
      .join("")}</tbody></table></div>`
  const msgFor = errorExamples(site)
  const errTable = `<div class="table-wrap"><table><thead><tr><th>Code</th><th>Fix</th><th>Example</th></tr></thead><tbody>${errorCodes
    .map((e) => {
      const m = msgFor.get(e.code)
      return `<tr><td><code>${e.code}</code></td><td>${esc(e.fix)}</td><td>${m ? `<a href="examples.html#${m.id}">${m.id}</a>` : "–"}</td></tr>`
    })
    .join("")}</tbody></table></div>`
  const generated = `
<h2 id="reference">Reference generated from the source</h2>
<p>These tables are built from <a href="${blob("src/types.ts")}"><code>src/types.ts</code></a> and <a href="${blob("src/errors.ts")}"><code>src/errors.ts</code></a> every time the site is built, so they follow the code.</p>
<h3 id="ref-bundle">BundleConfig</h3>${fieldRows(interfaceDocs("BundleConfig"))}
<h3 id="ref-tree">TreeOptions</h3>${fieldRows(interfaceDocs("TreeOptions"))}
<h3 id="ref-lane-report">LaneReport</h3>${fieldRows(interfaceDocs("LaneReport"))}
<h3 id="ref-bundle-report">BundleReport</h3>${fieldRows(interfaceDocs("BundleReport"))}
<h3 id="ref-errors">Error codes</h3>
<p>Each error is a <code>GuidedLanesError</code> with a <code>code</code>, the <code>bundle</code>, where it failed (<code>at</code>) and a <code>fix</code>. The last column links to a fixture that raises it, with the real message.</p>
${errTable}
`
  const toc = [...readme.headings.filter((h) => h.level <= 3 && h.level > 1), { level: 2, text: "Reference from the source", id: "reference" }, { level: 3, text: "BundleConfig", id: "ref-bundle" }, { level: 3, text: "TreeOptions", id: "ref-tree" }, { level: 3, text: "Reports", id: "ref-lane-report" }, { level: 3, text: "Error codes", id: "ref-errors" }]
  const body = `
<div class="docs-layout">
<nav class="toc" aria-label="On this page"><ul>${toc.map((h) => `<li class="l${h.level}"><a href="#${h.id}">${esc(h.text)}</a></li>`).join("")}</ul>
<p><a href="docs-plan.html">Plan: tree planner v2</a></p></nav>
<article class="docs">
<p class="note">This page is the repository's <a href="${blob("README.md")}">README.md</a>, rendered, followed by reference tables generated from the source.</p>
${readme.html}
${generated}
</article>
</div>`
  site.write("docs.html", layout({ file: "docs.html", title: "Docs", body }))
  const plan = markdown(read("docs/PLAN-tree-v2.md"), { link: mdLink })
  site.write(
    "docs-plan.html",
    layout({
      file: "docs.html",
      title: "Plan: tree planner v2",
      narrow: true,
      body: `<p><a href="docs.html">← Docs</a></p><article class="docs"><p class="note">Rendered from <a href="${blob("docs/PLAN-tree-v2.md")}">docs/PLAN-tree-v2.md</a>.</p>${plan.html}</article>`,
    }),
  )
}

/* ---------------- Examples gallery ---------------- */

const gid = (name: string) => `g-${name.replace(/\W+/g, "-")}`
const shownInGallery = () => new Set(fixtureGroups.flatMap((g) => g.entries.map((e) => e.key)))

/** Source files of a board: the fixture's own module and its .circuit.tsx, or the mixer problem. */
function sourceLinks(e: Entry): string {
  const own: Record<string, string> = { MINIMAL: "examples/minimal.tsx", KEYPAD: "examples/keypad.tsx", "KEYPAD-PLAIN": "examples/keypad.tsx", HANDOFF: "examples/handoff.tsx" }
  const f = e.kind === "mixer" ? `mixer/${e.id}.tsx` : own[e.id] ?? `examples/${e.id}.circuit.tsx`
  return `<a href="${blob(f)}">source</a>`
}

/**
 * A board as one table row: id (the anchor other pages link to), title, how guided-lanes did, and its pictures.
 * Boards the gallery shows in full link up to their section instead of carrying the anchor twice.
 */
function boardRow(site: Site, e: Entry, shown: Set<string>): string {
  const r = site.results.find((x) => x.entry.key === e.key)
  const id = shown.has(e.key) ? "" : ` id="${e.key}"`
  const head = shown.has(e.key) ? `<a href="#${e.key}">${esc(e.key)}</a>` : esc(e.key)
  if (!r) return `<tr${id}><th scope="row">${head}</th><td>${esc(e.title)}</td><td>–</td><td>${sourceLinks(e)}</td></tr>`
  const g = outcome(r.guided)
  const raised = e.expect && (r.guided?.data?.errorMessages ?? []).some((m: string) => m.startsWith(e.expect!))
  const result = r.error
    ? `<span class="badge bad">${esc(r.error)}</span>`
    : e.expect
      ? `<span class="badge ${raised ? "ok" : "bad"}">${raised ? "raises" : "expected"} ${esc(e.expect)}</span>`
      : `<span class="badge ${g.cls}">${esc(g.label)}</span>`
  const pics = (["guided", "ref", "default"] as const)
    .map((v) => {
      const url = (v === "default" && !r.default) ? undefined : site.asset(r, v)
      return url ? `<a href="${url}">${{ guided: "ours", ref: "reference", default: "default router" }[v]}</a>` : ""
    })
    .filter(Boolean)
  return `<tr${id}><th scope="row">${head}</th><td>${esc(e.title)}</td><td>${result}</td><td>${[...pics, sourceLinks(e)].join(" · ")}</td></tr>`
}

const boardTable = (rows: string) =>
  `<div class="table-wrap"><table><thead><tr><th>Board</th><th>What it shows</th><th>guided-lanes</th><th>Pictures</th></tr></thead><tbody>${rows}</tbody></table></div>`

/** Every error code: the router's real message from a fixture that raises it, the fix, and that fixture. */
function errorTable(site: Site): string {
  const msgFor = errorExamples(site)
  const rows = errorCodes
    .map((e) => {
      const m = msgFor.get(e.code)
      return `<tr><td><code>${e.code}</code></td><td class="errmsg">${m ? esc(m.msg.slice(0, 420)) : "–"}</td><td>${esc(e.fix)}</td><td>${m ? `<a href="#${m.id}">${m.id}</a>` : "unit tests"}</td></tr>`
    })
    .join("")
  return `<h3 id="error-codes">Every error code</h3>
<p>Messages are the router's own, from this build. Codes with no board are raised by the unit tests in <a href="${blob("tests/")}"><code>tests/</code></a>.</p>
<div class="table-wrap"><table><thead><tr><th>Code</th><th>Message</th><th>Fix</th><th>Board</th></tr></thead><tbody>${rows}</tbody></table></div>`
}

function gallery(site: Site) {
  const shown = shownInGallery()
  const jump = [...fixtureGroups.map((g) => `<a href="#${gid(g.name)}">${esc(g.name)}</a>`), `<a href="#all-fixtures">All test fixtures</a>`].join(" · ")
  const sections = fixtureGroups
    .map((g) => {
      const ids = g.entries.map((e) => `<a href="#${e.key}">${e.key}</a>`).join(" ")
      const blocks = g.entries.map((e) => exampleBlock(site, site.get(e.key))).join("\n")
      return `<h2 id="${gid(g.name)}">${esc(g.name)}</h2><p>${esc(g.blurb)}</p><p class="jump">${ids}</p>${blocks}${g.name === "Errors" ? errorTable(site) : ""}`
    })
    .join("\n")
  const nCatalog = catalogGroups.reduce((n, g) => n + g.entries.length, 0)
  const catalog = catalogGroups
    .map((g) => `<h3 id="${gid(`all ${g.name}`)}">${esc(g.name)}</h3><p>${esc(g.blurb)}</p>${boardTable(g.entries.map((e) => boardRow(site, e, shown)).join(""))}`)
    .join("\n")
  const body = `
<h1>Examples</h1>
<p class="lede">Realistic boards first, then one or two boards per feature. Left to right: the reference tree, guided-lanes, tscircuit's default autorouter. Click an image to enlarge it; in the viewer, scroll to zoom, drag to pan, and press 1–3 or the arrow keys to flip between the three at the same zoom.</p>
<p>Metrics are measured on the lines of the lane phase only, in the same way for both routers. "DRC errors" counts tscircuit's routing checks except "not connected". Times include board generation and run with several boards in parallel, so compare within a row, not across rows. For error boards the "ours" column is expected to fail: the message under the image is the router's own.</p>
<p class="jump">${jump} · <a href="mixer.html">Mixer boards</a> · <a href="compare.html">Summary table and charts</a></p>
${sections}
<h2 id="all-fixtures">All test fixtures</h2>
<p>All ${nCatalog} fixtures in <a href="${blob("examples/fixtures.tsx")}"><code>examples/fixtures.tsx</code></a> and the example files, by family. Every one is routed by guided-lanes in each site build and in the test suite (<a href="${blob("tests/fixtures.test.tsx")}"><code>tests/fixtures.test.tsx</code></a>), which checks its geometry and DRC or the error it is built to raise. The boards above link to their section; the rest link to their pictures.</p>
${catalog}`
  site.write("examples.html", layout({ file: "examples.html", title: "Examples gallery", body }))
}

/* ---------------- Mixer ---------------- */

function mixer(site: Site) {
  const body = `
<h1>Mixer boards</h1>
<p class="lede">Real-sized boards from a mixer design: channel strips (fader, encoder, buttons) with up to 32 lines going to one breakout row. They are the worked examples for the guides planner (<code>tree: { planner: "guides" }</code>); the files are in <a href="${blob("mixer/")}"><code>mixer/</code></a>, the settings in <a href="${blob("mixer/problems.tsx")}"><code>mixer/problems.tsx</code></a>.</p>
<h2 id="how">How the boards are run</h2>
<ol>
<li>The tree is drawn by hand: a trunk up to the breakout row, a run each way over the encoders, and a branch up each gap between strips (the key column too, on p7).</li>
<li>The breakout row's pins are free, so the guides planner is asked for the order its tree would deliver (<code>pins: "free"</code>) and the row is wired in that order. The order is listed under each board.</li>
<li>The board is routed with guided-lanes, and separately with tscircuit's default autorouter on the same board, same pin order.</li>
</ol>
<p><strong>The reference tree and the planner.</strong> On these boards <code>planner: "guides"</code> is on, so the reference tree <em>is</em> the tree the lanes follow: nothing is searched. Where a board uses the search planner (<code>tree: "auto"</code>, see <a href="examples.html#DIRECT-AUTO">DIRECT-AUTO</a>), the drawn guides are only a hint.</p>
<p>The default router's time limit here is ${Math.round(mixerEntries[0]!.defaultTimeoutMs / 1000)} s. A "timed out" result means it did not finish in that time on the build machine, not that it never would.</p>
<p class="jump">${MIXER_SHOWN.map((k) => `<a href="#${k}">${k}</a>`).join(" ")} · <a href="#more">More layouts</a></p>
${MIXER_SHOWN.map((k) => exampleBlock(site, site.get(k), { headingLevel: 2 })).join("\n")}
<h2 id="more">More layouts</h2>
<p>Smaller strips and a second guide layout for p7. They are benchmark boards, so both routers run on them in every build; the benchmark page has their numbers.</p>
${boardTable(mixerEntries.filter((e) => !MIXER_SHOWN.includes(e.key)).map((e) => boardRow(site, e, new Set(MIXER_SHOWN))).join(""))}`
  site.write("mixer.html", layout({ file: "mixer.html", title: "Mixer boards", body }))
}

/* ---------------- Comparison summary ---------------- */

/** Boards rendered with both routers (unlisted boards nobody compares skip the default router). */
const compared = (site: Site) => site.results.filter((r) => !r.error && r.default)

function compare(site: Site) {
  const rows = compared(site)
  const cell = (run: any, f: (d: any) => string) => (run?.data && run.data.routed !== undefined ? f(run.data) : `<span class="fail">${esc(outcome(run).label)}</span>`)
  const table = rows
    .map((r) => {
      const g = r.guided?.data
      const d = r.default?.data
      const both = g?.routed && d?.routed && g.routed === d.routed && g.total === d.total
      const ratio = both ? g.length / d.length : undefined
      return `<tr><th scope="row"><a href="${r.entry.kind === "mixer" ? "mixer" : "examples"}.html#${r.entry.key}">${esc(r.entry.key)}</a></th>
<td class="num">${cell(r.guided, (x) => `${x.routed}/${x.total}`)}</td><td class="num">${cell(r.default, (x) => `${x.routed}/${x.total}`)}</td>
<td class="num">${cell(r.guided, (x) => fmt(x.length, 0))}</td><td class="num">${cell(r.default, (x) => fmt(x.length, 0))}</td><td class="num">${ratio ? `${ratio.toFixed(2)}×` : "–"}</td>
<td class="num">${cell(r.guided, (x) => String(x.bends))}</td><td class="num">${cell(r.default, (x) => String(x.bends))}</td>
<td class="num">${cell(r.guided, (x) => String(x.vias))}</td><td class="num">${cell(r.default, (x) => String(x.vias))}</td>
<td class="num">${cell(r.guided, (x) => String(x.drc))}</td><td class="num">${cell(r.default, (x) => String(x.drc))}</td>
<td class="num">${cell(r.guided, (x) => String(x.ms))}</td><td class="num">${cell(r.default, (x) => String(x.ms))}</td>
<td class="num">${cell(r.guided, (x) => (x.report ? `${fmt(x.report.detourMax, 2)} / ${pct(x.report.groupedMean)}` : "–"))}</td></tr>`
    })
    .join("")
  const stats = summaryStats(site)
  const body = `
<h1>Comparison</h1>
<p class="lede">guided-lanes against tscircuit's default autorouter on every board the gallery, the features page or the benchmark shows: ${stats.total} boards, ${stats.both} routed completely by both.</p>
${stats.html}
<h2 id="charts">Charts</h2>
<p>Only boards that both routers routed completely are charted; the table below has the rest. The default router's result is drawn in orange, guided-lanes in blue.</p>
${charts(site)}
<h2 id="table">Table</h2>
<p>Lines of the lane phase only. Ratio is guided-lanes length divided by default length (below 1 means ours is shorter). "Detour / grouped" is ours from the router's report: max detour over any line, and mean share of length run within 1.5 pitch of another line. Timings were taken with several boards running in parallel.</p>
<div class="table-wrap"><table>
<thead><tr><th rowspan="2">Board</th><th colspan="2">Routed</th><th colspan="3">Length (mm)</th><th colspan="2">Bends</th><th colspan="2">Vias</th><th colspan="2">DRC</th><th colspan="2">Time (ms)</th><th rowspan="2">Detour / grouped</th></tr>
<tr><th>ours</th><th>default</th><th>ours</th><th>default</th><th>ratio</th><th>ours</th><th>default</th><th>ours</th><th>default</th><th>ours</th><th>default</th><th>ours</th><th>default</th></tr></thead>
<tbody>${table}</tbody></table></div>`
  site.write("compare.html", layout({ file: "compare.html", title: "Comparison with the default autorouter", body }))
}

function summaryStats(site: Site) {
  const rs = compared(site)
  const ok = (run: any) => run?.data?.routed !== undefined && run.data.routed === run.data.total && run.data.errors === 0
  const both = rs.filter((r) => ok(r.guided) && ok(r.default) && !r.entry.expect)
  const shorter = both.filter((r) => r.guided!.data.length < r.default!.data.length * 0.99).length
  const longer = both.filter((r) => r.guided!.data.length > r.default!.data.length * 1.01).length
  const fewerBends = both.filter((r) => r.guided!.data.bends < r.default!.data.bends).length
  const defFail = rs.filter((r) => !r.entry.expect && !ok(r.default))
  const oursFail = rs.filter((r) => !r.entry.expect && !ok(r.guided))
  const expectedFail = rs.filter((r) => r.entry.expect)
  const expectedOk = expectedFail.filter((r) => (r.guided?.data?.errorMessages ?? []).some((m: string) => m.startsWith(r.entry.expect!)))
  const list = (rs: typeof defFail) => (rs.length ? rs.map((r) => `<a href="${r.entry.kind === "mixer" ? "mixer" : "examples"}.html#${r.entry.key}">${esc(r.entry.key)}</a> (${esc(outcome(r.default === undefined ? undefined : r.default).label)})`).join(", ") : "none")
  const oursList = oursFail.length ? oursFail.map((r) => `<a href="${r.entry.kind === "mixer" ? "mixer" : "examples"}.html#${r.entry.key}">${esc(r.entry.key)}</a> (${esc(outcome(r.guided).label)})`).join(", ") : "none"
  return {
    total: rs.length,
    both: both.length,
    html: `<ul>
<li>Of the ${both.length} non-error boards routed completely by both, guided-lanes is shorter on <strong>${shorter}</strong>, longer on <strong>${longer}</strong>, within 1% on ${both.length - shorter - longer}; it has fewer bends on <strong>${fewerBends}</strong>.</li>
<li>Default router did not route completely, or reported errors, on: ${list(defFail)}.</li>
<li>guided-lanes did not route completely on (not counting the error fixtures): ${oursList}.</li>
<li>Error fixtures that raise the expected code: <strong>${expectedOk.length} of ${expectedFail.length}</strong>.</li>
</ul>`,
  }
}

/* ---------------- Benchmark ---------------- */

/**
 * Phase 4's measures per board: each match group's spread against its tolerance, and each impedance-controlled
 * lane's copper per layer against the stackup's solve. Only boards whose report carries them.
 */
function siTables(boards: BenchRow[]): string {
  const ok = (v: boolean) => (v ? `<span class="badge ok">pass</span>` : `<span class="badge warn">fail</span>`)
  const groups = boards.flatMap((r) =>
    (r.matchGroups ?? []).map(
      (m) => `<tr><th scope="row">${esc(r.board)}</th><td>${esc(m.name ?? m.members.slice(0, 3).join(", "))}</td><td class="num">${m.members.length}</td><td class="num">${m.target === undefined ? "–" : fmt(m.target, 2)}</td><td class="num">${fmt(m.spread, 3)}</td><td class="num">${fmt(m.tolerance, 3)}</td><td>${ok(m.pass)}</td></tr>`,
    ),
  )
  const lanes = boards.flatMap((r) =>
    (r.impedance ?? []).flatMap((l) =>
      l.layers.map((at) => {
        const s = at.solved
        const z = l.kind === "differential" ? s?.zdiff : s?.z0
        return `<tr><th scope="row">${esc(r.board)}</th><td>${esc(l.bundle)} ${esc(l.name)}</td><td>${esc(at.layer)}</td><td>${esc(String(l.target))}</td><td class="num">${fmt(at.width, 3)}${at.gap === undefined ? "" : ` / ${fmt(at.gap, 3)}`}</td><td class="num">${s && !s.error ? `${fmt(s.width, 3)}${s.gap === undefined ? "" : ` / ${fmt(s.gap, 3)}`}` : "–"}</td><td class="num">${z === undefined ? "–" : `${fmt(z, 1)} Ω`}</td><td>${esc(s?.model ?? (s?.error ? "solve failed" : "not solved yet"))}</td></tr>`
      }),
    ),
  )
  if (!groups.length && !lanes.length) return ""
  return `<h2 id="signal-integrity">Match groups and impedance</h2>
<p>Phase 4's measures. A match group passes when its lines' spread (longest minus shortest, planar, as tscircuit's DRC measures it) is within its tolerance. An impedance-controlled lane passes when its copper on each layer has the width (and, for a pair, the gap) the board's stackup gives for its target.</p>
${groups.length ? `<div class="table-wrap"><table><thead><tr><th>Board</th><th>Group</th><th>Lines</th><th>Target (mm)</th><th>Spread (mm)</th><th>Tolerance (mm)</th><th></th></tr></thead><tbody>${groups.join("")}</tbody></table></div>` : ""}
${lanes.length ? `<div class="table-wrap"><table><thead><tr><th>Board</th><th>Lane</th><th>Layer</th><th>Target</th><th>Width / gap (mm)</th><th>Stackup gives (mm)</th><th>Impedance</th><th>Model</th></tr></thead><tbody>${lanes.join("")}</tbody></table></div>` : ""}`
}

function bench(site: Site) {
  const b = benchmark(site.results)
  const basePath = join(ROOT, "bench/baseline.json")
  const base: Bench | undefined = existsSync(basePath) ? JSON.parse(readFileSync(basePath, "utf8")) : undefined
  const baseRow = new Map((base?.boards ?? []).map((r) => [r.board, r]))
  const mark = (v: boolean | undefined) => (v === undefined ? "–" : v ? `<span class="badge ok">met</span>` : `<span class="badge warn">not yet</span>`)
  const was = (now: number | undefined, then: number | undefined, d = 2) => (then === undefined || now === undefined || Math.abs(now - then) < 10 ** -d ? "" : ` <span class="muted">(was ${then.toFixed(d)})</span>`)
  const rows = b.boards
    .map((r) => {
      const o = baseRow.get(r.board)
      const page = mixerEntries.some((e) => e.key === r.board) ? "mixer" : "examples"
      return `<tr><th scope="row"><a href="${page}.html#${r.board}">${esc(r.board)}</a></th>
<td class="num">${r.routed}/${r.lines}</td><td class="num">${r.drc}</td>
<td class="num">${fmt(r.length, 0)}</td><td class="num">${r.default.finished ? fmt(r.default.length, 0) : `<span class="fail">${esc(r.default.outcome ?? "–")}</span>`}</td>
<td class="num">${r.lengthRatio === undefined ? "–" : `${r.lengthRatio.toFixed(2)}×`}${was(r.lengthRatio, o?.lengthRatio)} ${mark(r.checks.lengthRatio)}</td>
<td class="num">${fmt(r.detourMax, 2)}${was(r.detourMax, o?.detourMax)} ${mark(r.checks.detour)}</td>
<td class="num">${r.bends} / ${r.default.bends ?? "–"}${r.checks.bends === undefined ? "" : ` ${mark(r.checks.bends)}`}</td>
<td class="num">${r.vias} / ${r.default.vias ?? "–"}</td>
<td class="num">${r.layerChanges || r.viaRows ? `${r.viaRows} / ${r.layerChanges}` : "–"}</td>
<td class="num">${r.ms}${r.routerMs === undefined ? "" : ` (routing ${r.routerMs})`} ${mark(r.checks.runtime)}</td></tr>`
    })
    .join("")
  const gates = b.gates
    .map((g) => `<li><strong>Phase ${g.phase} gate</strong> (${esc(g.name)}): ${g.pass ? `<span class="badge ok">pass</span>` : `<span class="badge warn">not yet</span> ${g.failures.length} item(s) short`}</li>`)
    .join("")
  const body = `
<h1>Benchmark</h1>
<p class="lede">The plan's benchmark: ${BENCH_BOARDS.length} boards (the mixer boards, the keyboards, the fanout boards, the hand-off board, the crossing-buses board, the memory-bus board and the USB/Ethernet board), measured against tscircuit's default router on the same lines. Each phase of the plan starts when the gate before it passes.</p>
<ul>${gates}</ul>
<p>Targets: every line routed (or a named error), DRC 0, total length within ${Math.round((TARGETS.lengthRatio - 1) * 100)}% of the default router where it routes every line, detour at most ${TARGETS.detour} on the worst line, no more bends than the default router, and 32 lines in under 10 s (90 lines under 60 s). Phase 1's gate is completion and DRC on every board on this site; Phase 2's is the length and detour targets; Phase 3's is completion and DRC 0 on every benchmark board, the crossing-buses board (CROSS-2L) included, with no more than one via row per layer change on a bundle's guide. Phase 4's is the memory-bus board (MEM32) and the USB/Ethernet board (USB-ETH-4L) complete with DRC 0, every match group on them within its tolerance, and every impedance-controlled lane at the width and gap the stackup gives for its target. The gate's impedance check solves each target on the stackup under the board's own minimum trace width, as the router does: a 100 Ω pair whose width at gap = width would be under the minimum takes the minimum width and the gap that gives 100 Ω with it.</p>
<p>Measured at ${esc(b.commit)} with ${Object.entries(b.versions).map(([k, v]) => `<code>${esc(k)}</code> ${esc(v)}`).join(", ")}. The default router's numbers move when tscircuit's router changes, so the versions are stored with every result. ${base ? `The committed baseline (<a href="${blob("bench/baseline.json")}"><code>bench/baseline.json</code></a>) is from ${esc(base.commit)}; where a number moved since, the baseline is shown in brackets.` : ""} Rerun with <code>bun run bench</code>.</p>
<div class="table-wrap"><table>
<thead><tr><th>Board</th><th>Routed</th><th>DRC</th><th>Length (mm)</th><th>Default (mm)</th><th>Ratio ≤ ${TARGETS.lengthRatio}</th><th>Detour ≤ ${TARGETS.detour}</th><th>Bends / default</th><th>Vias / default</th><th>Via rows / layer changes</th><th>Time (ms)</th></tr></thead>
<tbody>${rows}</tbody></table></div>
${siTables(b.boards)}
${b.gates.filter((g) => !g.pass).map((g) => `<h2 id="gate-${g.phase}">What the phase ${g.phase} gate still needs</h2><ul>${g.failures.map((f) => `<li>${esc(f)}</li>`).join("")}</ul>`).join("\n")}`
  site.write("benchmark.html", layout({ file: "benchmark.html", title: "Benchmark", body }))
}

export { SITE_URL, REPO, figures }

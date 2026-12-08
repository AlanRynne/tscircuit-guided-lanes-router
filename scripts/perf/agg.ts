/**
 * Sums a CPU profile (.cpuprofile, from `bun --cpu-prof`) by router stage: each sample goes to the innermost
 * stage function on its stack (the planner's search, relax, tune…), else to tscircuit (schematic, checks,
 * autorouter, the rest of core), else to the runtime. Then the functions with the most self time.
 *
 *   bun scripts/perf/agg.ts <file.cpuprofile> [top]
 */
import { readFileSync } from "node:fs"

interface Profile {
  nodes: { id: number; callFrame: { functionName: string; url: string; lineNumber: number }; children?: number[] }[]
  samples: number[]
  timeDeltas: number[]
}

const isSrc = (u: string) => /\/src\/[\w-]+\.ts$/.test(u) && !/node_modules/.test(u)
const inSrc = (file: string) => (f: string, u: string) => isSrc(u) && u.endsWith(`/src/${file}.ts`) && f !== ""
/** Stage rules, checked from the innermost frame out. */
const RULES: [string, (f: string, u: string) => boolean][] = [
  ["plan: search planner", (f, u) => inSrc("tree")(f, u) && /^(planTree|planTreeTimed|planTreeOnce|planTreeWith|buildGrid|gridFor)$/.test(f)],
  ["plan: guides planner", (f, u) => isSrc(u) && f === "guidesPlan"],
  ["fit check", (f, u) => inSrc("fit")(f, u) && /^(checkFit|checkZoneFit|checkSplit)$/.test(f)],
  ["relax", (f, u) => inSrc("relax")(f, u) && f === "relaxTree"],
  ["recheck", (f, u) => inSrc("pipeline")(f, u) && f === "recheck"],
  ["clearance checks", (f, u) => isSrc(u) && /^(clearanceViolations|checkClearance)$/.test(f)],
  ["swaps", (f, u) => isSrc(u) && /\/src\/swap\.ts$/.test(u)],
  ["tune", (f, u) => isSrc(u) && /\/src\/(tune|meander)\.ts$/.test(u)],
  ["guard / plane checks", (f, u) => isSrc(u) && /\/src\/guard\.ts$/.test(u)],
  ["stage 1", (f, u) => isSrc(u) && /^(routeBundle|routePlan)$/.test(f)],
  ["negotiation", (f, u) => isSrc(u) && /\/src\/(solver|negotiate)\.ts$/.test(u)],
]

export function summarise(p: Profile, top = 25): string {
  const nodes = new Map(p.nodes.map((n) => [n.id, n]))
  const parent = new Map<number, number>()
  for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id)
  const stack = (leaf: number) => {
    const out: Profile["nodes"][number]["callFrame"][] = []
    for (let id: number | undefined = leaf; id !== undefined; id = parent.get(id)) out.push(nodes.get(id)!.callFrame)
    return out
  }
  const bucket = (leaf: number) => {
    const s = stack(leaf)
    for (const cf of s) for (const [name, test] of RULES) if (test(cf.functionName, cf.url)) return name
    if (s.some((cf) => isSrc(cf.url))) return "router: other"
    if (s.some((cf) => /schematic/i.test(cf.functionName) || /schematic/i.test(cf.url))) return "tscircuit: schematic"
    if (s.some((cf) => /@tscircuit\/checks/.test(cf.url))) return "tscircuit: checks"
    if (s.some((cf) => /autorouter/i.test(cf.url))) return "tscircuit: autorouter"
    if (s.some((cf) => /@tscircuit\/core/.test(cf.url))) return "tscircuit: core"
    if (/garbage|\(GC\)/i.test(s[0]?.functionName ?? "")) return "GC"
    return "runtime / module load"
  }
  const byStage = new Map<string, number>()
  const self = new Map<string, number>()
  let total = 0
  for (let i = 0; i < p.samples.length; i++) {
    const ms = (p.timeDeltas[i + 1] ?? 0) / 1000
    total += ms
    const b = bucket(p.samples[i]!)
    byStage.set(b, (byStage.get(b) ?? 0) + ms)
    const cf = nodes.get(p.samples[i]!)!.callFrame
    const k = `${cf.functionName || "(anonymous)"} ${cf.url.replace(/^.*\/(src|node_modules)\//, "$1/")}:${cf.lineNumber + 1}`
    self.set(k, (self.get(k) ?? 0) + ms)
  }
  const line = (v: number, label: string) => `${v.toFixed(0).padStart(8)} ms ${((100 * v) / total).toFixed(1).padStart(5)}%  ${label}`
  return [
    `Profile: ${total.toFixed(0)} ms sampled`,
    "By stage:",
    ...[...byStage].sort((a, b) => b[1] - a[1]).map(([k, v]) => line(v, k)),
    `Top ${top} functions by self time:`,
    ...[...self].sort((a, b) => b[1] - a[1]).slice(0, top).map(([k, v]) => line(v, k)),
  ].join("\n")
}

if (import.meta.main) {
  const [file, top] = process.argv.slice(2)
  console.log(summarise(JSON.parse(readFileSync(file!, "utf8")), Number(top) || 25))
}

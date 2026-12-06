import { expect } from "bun:test"
import { slowTest } from "./helpers/slow"

/**
 * The mixer board (4 channel strips + the key column, 32 lines to one breakout row) through the whole
 * pipeline, as it's run by hand: plan with free pins, wire the row in the planned order, route, DRC.
 */
const run = (script: string, args: string[], env: Record<string, string>) => {
  const r = Bun.spawnSync(["bun", `mixer/${script}`, ...args], { cwd: `${import.meta.dir}/..`, env: { ...process.env, ...env } })
  return r.stdout.toString() + r.stderr.toString()
}
const routeP7 = (env: Record<string, string>) => {
  const t0 = performance.now()
  const order = /^ORDER (.+)$/m.exec(run("plan.tsx", ["p7", "0", "free"], env))?.[1]
  expect(order).toBeDefined()
  const planMs = performance.now() - t0
  const row = run("compare.tsx", ["p7", "guided"], { ...env, BO_ORDER: order! }).split("\n").find((l) => l.includes("guided-lanes"))!
  // │ # │ router │ routed │ length │ on top │ grouped │ vias │ bends │ errors │ drc │ ms │
  const [, , , routed, , , , , , errors, drc] = row.split("│").map((c) => c.trim())
  return { order: order!.split(","), routed, errors, drc, planMs }
}

slowTest("p7, guides up both sides and the centre: 32/32, no errors, no DRC, planned in seconds", () => {
  const r = routeP7({})
  expect(r).toMatchObject({ routed: "32/32", errors: "0", drc: "0" })
  expect(new Set(r.order).size).toBe(32)
  // Board render included; the old search planner took minutes here.
  expect(r.planMs).toBeLessThan(30_000)
}, 120_000)

slowTest("p7, strips feeding only the two pair gaps: 32/32, no errors, no DRC", () => {
  expect(routeP7({ TWOGAPS: "1", MAXU: "20mm", RUNY: "32", BOY: "37" })).toMatchObject({ routed: "32/32", errors: "0", drc: "0" })
}, 120_000)

slowTest("p7 with GND as a lane (37 pads, one lane, 36 joins): 33/33, no errors, no DRC", () => {
  const r = routeP7({ GNDTRACE: "1" })
  expect(r).toMatchObject({ routed: "33/33", errors: "0", drc: "0" })
  expect(r.order).toContain("GND_LANE")
}, 180_000)

slowTest("p7 with GND and 3V3 as lanes (the faders' bottom pads reached by a longer trunk): 34/34, no errors, no DRC", () => {
  const r = routeP7({ GNDTRACE: "1", V3TRACE: "1" })
  expect(r).toMatchObject({ routed: "34/34", errors: "0", drc: "0" })
  expect(r.order).toContain("V3V3_LANE")
}, 180_000)

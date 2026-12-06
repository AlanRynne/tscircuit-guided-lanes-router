import { expect, test } from "bun:test"
import { existsSync } from "node:fs"

/**
 * The mixer board (4 channel strips + the key column, 32 lines to one breakout row) through the whole
 * pipeline, as it's run by hand: plan with free pins, wire the row in the planned order, route, DRC.
 * The mixer design lives outside the repository (mixer/ is not committed): skipped where it's absent.
 */
const board = test.skipIf(!existsSync(`${import.meta.dir}/../mixer/problems.tsx`))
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

board("p7, guides up both sides and the centre: 32/32, no errors, no DRC, planned in seconds", () => {
  const r = routeP7({})
  expect(r).toMatchObject({ routed: "32/32", errors: "0", drc: "0" })
  expect(new Set(r.order).size).toBe(32)
  // Board render included; the old search planner took minutes here.
  expect(r.planMs).toBeLessThan(30_000)
}, 120_000)

board("p7, strips feeding only the two pair gaps: 32/32, no errors, no DRC", () => {
  expect(routeP7({ TWOGAPS: "1", MAXU: "20mm", RUNY: "32", BOY: "37" })).toMatchObject({ routed: "32/32", errors: "0", drc: "0" })
}, 120_000)

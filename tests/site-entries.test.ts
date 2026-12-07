import { expect, test } from "bun:test"
import { allFixtures } from "../examples/fixtures"
import { extraFixtures } from "../scripts/site/extra"
import { allEntries, catalogGroups, fixtureGroups, mixerEntries } from "../scripts/site/entries"
import { features } from "../scripts/site/features"
import { BENCH_BOARDS } from "../scripts/site/bench"

const byKey = new Map(allEntries.map((e) => [e.key, e]))

test("site: every fixture is in the catalog, so the gallery's All test fixtures table lists it", () => {
  const catalog = new Set(catalogGroups.flatMap((g) => g.entries.map((e) => e.key)))
  const missing = [...allFixtures, ...extraFixtures].map((f) => f.id).filter((id) => !catalog.has(id))
  expect(missing).toEqual([])
})

test("site: gallery boards are unique and all render with the default router", () => {
  const keys = fixtureGroups.flatMap((g) => g.entries.map((e) => e.key))
  expect(new Set(keys).size).toBe(keys.length)
  expect(keys.filter((k) => byKey.get(k)?.withDefault === false)).toEqual([])
})

test("site: boards the features page or the benchmark compare render with the default router", () => {
  const need = new Set<string>(BENCH_BOARDS)
  for (const f of features) for (const [k, vs] of f.shots) if (vs.includes("default")) need.add(k)
  const missing = [...need].filter((k) => !byKey.has(k) || byKey.get(k)!.withDefault === false)
  expect(missing).toEqual([])
  for (const f of features) for (const [k] of f.shots) expect(byKey.has(k)).toBe(true)
})

test("site: unlisted boards skip the default router", () => {
  const skipped = allEntries.filter((e) => e.withDefault === false).map((e) => e.key)
  expect(skipped.length).toBeGreaterThan(30)
  expect(mixerEntries.every((e) => e.withDefault)).toBe(true)
})

import type { ReactElement } from "react"
import { guidedLanes, suggestPinOrder as suggest, type BundleConfig } from "../src"

export interface PinSuggestion {
  /** The trace's name (or its display name when it has none). */
  trace: string
  /** The end pin to wire it to, e.g. "U1.pin5". */
  pin: string
}

/**
 * The package's `suggestPinOrder` for a fixture board (a function of its routing phase): gives the
 * board a guidedLanes phase holding `bundle`, and returns the wiring pin by pin.
 */
export async function suggestPinOrder(
  board: (phase: ReactElement) => ReactElement,
  bundle: BundleConfig,
  phaseIndex = 1,
): Promise<PinSuggestion[]> {
  const phase = <autoroutingphase name="pin-order" phaseIndex={phaseIndex} algorithmFn={guidedLanes({ bundles: [bundle] })} />
  const { wiring } = await suggest(board(phase), bundle)
  return wiring.map((w) => ({ trace: w.connection, pin: w.pin }))
}

if (import.meta.main) {
  const { allFixtures } = await import("../examples/fixtures")
  const id = process.argv[2]
  const f = allFixtures.find((x) => x.id === id)
  const bundle = f?.bundles.find((b) => b.tree)
  if (!f || !bundle) {
    console.error(`usage: bun run pin-order <fixture id>; fixtures with tree: "auto": ${allFixtures.filter((x) => x.bundles.some((b) => b.tree)).map((x) => x.id).join(", ")}`)
    process.exit(1)
  }
  for (const s of await suggestPinOrder(f.board, bundle)) console.log(`${s.pin.padEnd(10)} ${s.trace}`)
}

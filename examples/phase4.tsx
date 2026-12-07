import { mem32Fixture } from "./mem32"
import { usbEthFixture } from "./usb-eth"
import type { Fixture } from "./lib"

/**
 * The Phase 4 gate boards (examples/mem32.tsx, examples/usb-eth.tsx). Kept out of `allFixtures`, BENCH_BOARDS
 * and the site until Phase 4 N and O merge (Phase 4 U adds them); the site's worker and `bun run bench`
 * can still render them by id, and gate 4 names them.
 */
export const phase4Fixtures: Fixture[] = [mem32Fixture, usbEthFixture]

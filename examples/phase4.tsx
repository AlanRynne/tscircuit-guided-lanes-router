import { mem32Fixture } from "./mem32"
import { usbEthFixture } from "./usb-eth"
import type { Fixture } from "./lib"

/**
 * The Phase 4 gate boards (examples/mem32.tsx, examples/usb-eth.tsx): in `allFixtures`, BENCH_BOARDS and the
 * site's "Phase 4 gate boards" group since Phase 4 U; gate 4 names them.
 */
export const phase4Fixtures: Fixture[] = [mem32Fixture, usbEthFixture]

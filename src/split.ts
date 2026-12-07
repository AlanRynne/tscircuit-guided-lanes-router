import { placeViaRow, type ViaRow, type ViaRowInput } from "./viarow"

/**
 * Split bundles (`layers` on a bundle): a wide bus runs on two layers along one guide (Phase 3 brief I).
 * Where a lane has to change layer near its pads, its half of the bundle drops through a via row placed by
 * `placeViaRow` (src/viarow.ts, the shared contract), injectable as the relaxer is (src/pipeline.ts).
 */
export type ViaRowFn = (input: ViaRowInput) => ViaRow
export const defaultViaRow: ViaRowFn = placeViaRow

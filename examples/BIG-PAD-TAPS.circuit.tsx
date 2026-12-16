import { allFixtures } from "./fixtures"
import { circuitOf } from "./lib"

// BIG-PAD-TAPS: see examples/big-pad-taps.tsx
export default circuitOf(allFixtures.find((f) => f.id === "BIG-PAD-TAPS")!)

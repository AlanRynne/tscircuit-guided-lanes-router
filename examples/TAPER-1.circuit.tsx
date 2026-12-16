import { allFixtures } from "./fixtures"
import { circuitOf } from "./lib"

// TAPER-1: see examples/taper.tsx
export default circuitOf(allFixtures.find((f) => f.id === "TAPER-1")!)

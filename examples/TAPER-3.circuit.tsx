import { allFixtures } from "./fixtures"
import { circuitOf } from "./lib"

// TAPER-3: see examples/taper.tsx
export default circuitOf(allFixtures.find((f) => f.id === "TAPER-3")!)

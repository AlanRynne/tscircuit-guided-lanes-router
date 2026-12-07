import { allFixtures } from "./fixtures"
import { circuitOf } from "./lib"

// RELAX-ON: see examples/relax.tsx
export default circuitOf(allFixtures.find((f) => f.id === "RELAX-ON")!)

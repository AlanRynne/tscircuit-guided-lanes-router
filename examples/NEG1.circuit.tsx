import { allFixtures } from "./fixtures"
import { circuitOf } from "./lib"

// NEG1: see examples/negotiate.tsx
export default circuitOf(allFixtures.find((f) => f.id === "NEG1")!)

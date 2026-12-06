import { allFixtures } from "./fixtures"
import { circuitOf } from "./lib"

// FIT1: see examples/fixtures.tsx
export default circuitOf(allFixtures.find((f) => f.id === "FIT1")!)

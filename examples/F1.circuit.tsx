import { allFixtures } from "./fixtures"
import { circuitOf } from "./lib"

// F1: see examples/fixtures.tsx
export default circuitOf(allFixtures.find((f) => f.id === "F1")!)

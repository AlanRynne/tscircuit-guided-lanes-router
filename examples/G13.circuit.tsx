import { allFixtures } from "./fixtures"
import { circuitOf } from "./lib"

// G13: see examples/fixtures.tsx
export default circuitOf(allFixtures.find((f) => f.id === "G13")!)

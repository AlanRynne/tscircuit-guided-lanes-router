import { allFixtures } from "./fixtures"
import { circuitOf } from "./lib"

// G2-8: see examples/fixtures.tsx
export default circuitOf(allFixtures.find((f) => f.id === "G2-8")!)

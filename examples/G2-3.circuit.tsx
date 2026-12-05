import { allFixtures } from "./fixtures"
import { circuitOf } from "./lib"

// G2-3: see examples/fixtures.tsx
export default circuitOf(allFixtures.find((f) => f.id === "G2-3")!)

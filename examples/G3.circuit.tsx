import { allFixtures } from "./fixtures"
import { circuitOf } from "./lib"

// G3: see examples/fixtures.tsx
export default circuitOf(allFixtures.find((f) => f.id === "G3")!)

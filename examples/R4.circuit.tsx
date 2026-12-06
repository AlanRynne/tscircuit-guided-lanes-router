import { allFixtures } from "./fixtures"
import { circuitOf } from "./lib"

// R4: see examples/fixtures.tsx
export default circuitOf(allFixtures.find((f) => f.id === "R4")!)

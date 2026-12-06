import { allFixtures } from "./fixtures"
import { circuitOf } from "./lib"

// G12: see examples/fixtures.tsx
export default circuitOf(allFixtures.find((f) => f.id === "G12")!)

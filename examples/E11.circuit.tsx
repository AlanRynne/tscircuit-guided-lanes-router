import { allFixtures } from "./fixtures"
import { circuitOf } from "./lib"

// E11: see examples/fixtures.tsx
export default circuitOf(allFixtures.find((f) => f.id === "E11")!)

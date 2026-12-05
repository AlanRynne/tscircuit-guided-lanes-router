import { allFixtures } from "./fixtures"
import { circuitOf } from "./lib"

// D5: see examples/fixtures.tsx
export default circuitOf(allFixtures.find((f) => f.id === "D5")!)

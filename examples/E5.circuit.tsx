import { allFixtures } from "./fixtures"
import { circuitOf } from "./lib"

// E5: see examples/fixtures.tsx
export default circuitOf(allFixtures.find((f) => f.id === "E5")!)

import { allFixtures } from "./fixtures"
import { circuitOf } from "./lib"

// D7: see examples/fixtures.tsx
export default circuitOf(allFixtures.find((f) => f.id === "D7")!)

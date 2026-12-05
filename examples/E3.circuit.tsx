import { allFixtures } from "./fixtures"
import { circuitOf } from "./lib"

// E3: see examples/fixtures.tsx
export default circuitOf(allFixtures.find((f) => f.id === "E3")!)

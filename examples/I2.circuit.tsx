import { allFixtures } from "./fixtures"
import { circuitOf } from "./lib"

// I2: see examples/fixtures.tsx
export default circuitOf(allFixtures.find((f) => f.id === "I2")!)

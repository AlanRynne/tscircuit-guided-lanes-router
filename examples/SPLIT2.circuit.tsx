import { allFixtures } from "./fixtures"
import { circuitOf } from "./lib"

// SPLIT2: see examples/split.tsx
export default circuitOf(allFixtures.find((f) => f.id === "SPLIT2")!)

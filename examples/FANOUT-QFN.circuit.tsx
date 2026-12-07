import { allFixtures } from "./fixtures"
import { circuitOf } from "./lib"

// FANOUT-QFN: see examples/fanout.tsx
export default circuitOf(allFixtures.find((f) => f.id === "FANOUT-QFN")!)

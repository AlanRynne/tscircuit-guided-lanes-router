import { allFixtures } from "./fixtures"
import { circuitOf } from "./lib"

// F3: see examples/fanout.tsx
export default circuitOf(allFixtures.find((f) => f.id === "F3")!)

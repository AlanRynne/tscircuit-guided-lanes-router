import { allFixtures } from "./fixtures"
import { circuitOf } from "./lib"

// GUARD2: see examples/guard.tsx
export default circuitOf(allFixtures.find((f) => f.id === "GUARD2")!)

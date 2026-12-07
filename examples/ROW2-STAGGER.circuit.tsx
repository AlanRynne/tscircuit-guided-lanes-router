import { allFixtures } from "./fixtures"
import { circuitOf } from "./lib"

// ROW2-STAGGER: see examples/dualrow.tsx
export default circuitOf(allFixtures.find((f) => f.id === "ROW2-STAGGER")!)

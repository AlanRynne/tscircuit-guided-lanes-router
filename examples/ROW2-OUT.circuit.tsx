import { allFixtures } from "./fixtures"
import { circuitOf } from "./lib"

// ROW2-OUT: see examples/dualrow.tsx
export default circuitOf(allFixtures.find((f) => f.id === "ROW2-OUT")!)

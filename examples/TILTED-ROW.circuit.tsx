import { allFixtures } from "./fixtures"
import { circuitOf } from "./lib"

// TILTED-ROW: see examples/tilted-row.tsx
export default circuitOf(allFixtures.find((f) => f.id === "TILTED-ROW")!)

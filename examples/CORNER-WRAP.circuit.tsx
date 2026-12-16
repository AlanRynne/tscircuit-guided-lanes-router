import { allFixtures } from "./fixtures"
import { circuitOf } from "./lib"

// CORNER-WRAP: see examples/corner.tsx
export default circuitOf(allFixtures.find((f) => f.id === "CORNER-WRAP")!)

import { allFixtures } from "./fixtures"
import { circuitOf } from "./lib"

// CORNER: see examples/corner.tsx
export default circuitOf(allFixtures.find((f) => f.id === "CORNER")!)

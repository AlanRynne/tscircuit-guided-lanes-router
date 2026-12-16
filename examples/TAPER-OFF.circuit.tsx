import { allFixtures } from "./fixtures"
import { circuitOf } from "./lib"

// TAPER-OFF: see examples/taper.tsx
export default circuitOf(allFixtures.find((f) => f.id === "TAPER-OFF")!)

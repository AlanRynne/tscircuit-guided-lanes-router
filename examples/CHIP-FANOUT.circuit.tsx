import { allFixtures } from "./fixtures"
import { circuitOf } from "./lib"

// CHIP-FANOUT: see examples/chip-fanout.tsx
export default circuitOf(allFixtures.find((f) => f.id === "CHIP-FANOUT")!)

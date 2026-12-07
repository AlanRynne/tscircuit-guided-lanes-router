import { allFixtures } from "./fixtures"
import { circuitOf } from "./lib"

// RELAX-OFF: see examples/relax.tsx
export default circuitOf(allFixtures.find((f) => f.id === "RELAX-OFF")!)

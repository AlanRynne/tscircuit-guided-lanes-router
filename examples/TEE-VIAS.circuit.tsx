import { allFixtures } from "./fixtures"
import { circuitOf } from "./lib"

// TEE-VIAS: see examples/tee.tsx
export default circuitOf(allFixtures.find((f) => f.id === "TEE-VIAS")!)

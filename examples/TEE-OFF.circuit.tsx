import { allFixtures } from "./fixtures"
import { circuitOf } from "./lib"

// TEE-OFF: see examples/tee.tsx
export default circuitOf(allFixtures.find((f) => f.id === "TEE-OFF")!)

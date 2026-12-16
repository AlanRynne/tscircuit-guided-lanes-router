import { allFixtures } from "./fixtures"
import { circuitOf } from "./lib"

// FAR-VIAS-OFF: see examples/far-vias.tsx
export default circuitOf(allFixtures.find((f) => f.id === "FAR-VIAS-OFF")!)

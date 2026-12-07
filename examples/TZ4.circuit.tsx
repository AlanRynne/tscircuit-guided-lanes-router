import { allFixtures } from "./fixtures"
import { circuitOf } from "./lib"

// TZ4: see examples/tuning.tsx
export default circuitOf(allFixtures.find((f) => f.id === "TZ4")!)

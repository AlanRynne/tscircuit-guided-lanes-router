import { allFixtures } from "./fixtures"
import { circuitOf } from "./lib"

// AUTO-PATH: see examples/auto-path.tsx
export default circuitOf(allFixtures.find((f) => f.id === "AUTO-PATH")!)

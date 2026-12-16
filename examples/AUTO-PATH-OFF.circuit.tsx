import { allFixtures } from "./fixtures"
import { circuitOf } from "./lib"

// AUTO-PATH-OFF: see examples/auto-path.tsx
export default circuitOf(allFixtures.find((f) => f.id === "AUTO-PATH-OFF")!)

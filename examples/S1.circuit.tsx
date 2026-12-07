import { singleFixtures } from "./single"
import { circuitOf } from "./lib"

// S1: see examples/single.tsx
export default circuitOf(singleFixtures.find((f) => f.id === "S1")!)

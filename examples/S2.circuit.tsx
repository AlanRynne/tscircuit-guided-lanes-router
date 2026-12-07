import { singleFixtures } from "./single"
import { circuitOf } from "./lib"

// S2: see examples/single.tsx
export default circuitOf(singleFixtures.find((f) => f.id === "S2")!)

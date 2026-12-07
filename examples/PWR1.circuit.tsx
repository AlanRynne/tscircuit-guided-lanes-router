import { singleFixtures } from "./single"
import { circuitOf } from "./lib"

// PWR1: see examples/single.tsx
export default circuitOf(singleFixtures.find((f) => f.id === "PWR1")!)

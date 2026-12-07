import { delayFixtures } from "./delay"
import { circuitOf } from "./lib"

// DL1: see examples/delay.tsx
export default circuitOf(delayFixtures.find((f) => f.id === "DL1")!)

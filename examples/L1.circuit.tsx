import { layerFixtures } from "./layers"
import { circuitOf } from "./lib"

// L1: see examples/layers.tsx
export default circuitOf(layerFixtures.find((f) => f.id === "L1")!)

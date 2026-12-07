import { layerTreeFixtures } from "./layers-anywhere"
import { circuitOf } from "./lib"

// LA3: see examples/layers-anywhere.tsx
export default circuitOf(layerTreeFixtures.find((f) => f.id === "LA3")!)

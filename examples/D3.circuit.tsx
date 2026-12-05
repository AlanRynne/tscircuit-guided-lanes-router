import { allFixtures } from "./fixtures"
import { circuitOf } from "./lib"

// D3: see examples/fixtures.tsx
export default circuitOf(allFixtures.find((f) => f.id === "D3")!)

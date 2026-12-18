import { allFixtures } from "./fixtures"
import { circuitOf } from "./lib"

// ROW2-TH-TIGHT: see examples/header-rows.tsx
export default circuitOf(allFixtures.find((f) => f.id === "ROW2-TH-TIGHT")!)

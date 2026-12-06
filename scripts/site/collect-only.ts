import { collect } from "./collect"
const t0 = performance.now()
await collect()
console.log(`collected in ${Math.round((performance.now() - t0) / 1000)} s`)
process.exit(0)

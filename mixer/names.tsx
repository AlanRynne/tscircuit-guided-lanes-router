import { RootCircuit } from "@tscircuit/core"
import { p4Board } from "/home/user/guided-lanes/mixer/p4"
const c = new RootCircuit(); c.add(p4Board(null, true)); await c.renderUntilSettled()
for (const e of c.getCircuitJson() as any[]) if (e.type === "source_trace" && e.name) console.log(e.source_trace_id, e.name)

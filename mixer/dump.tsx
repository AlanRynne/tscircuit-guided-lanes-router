import { RootCircuit } from "@tscircuit/core"
const file = process.argv[2]
const mod = await import(file)
const c = new RootCircuit()
c.add(<mod.default />)
await c.renderUntilSettled().catch((e) => console.log("ERR", e?.message))
const cj = c.getCircuitJson() as any[]
const comps = new Map(cj.filter((e) => e.type === "source_component").map((e) => [e.source_component_id, e.name]))
const pcbc = new Map(cj.filter((e) => e.type === "pcb_component").map((e) => [e.pcb_component_id, comps.get(e.source_component_id)]))
const ports = new Map(cj.filter((e) => e.type === "source_port").map((e) => [e.source_port_id, e.name]))
const pp = new Map(cj.filter((e) => e.type === "pcb_port").map((e) => [e.pcb_port_id, e]))
for (const e of cj) if (e.type === "pcb_port") console.log(pcbc.get(e.pcb_component_id), ports.get(e.source_port_id), e.x.toFixed(2), e.y.toFixed(2), e.layers?.join(","))
await Bun.write("out/" + file.replace(/\W/g, "") + ".json", JSON.stringify(cj)); console.log(cj.filter(e=>e.type==="pcb_keepout").map(k=>JSON.stringify([k.center,k.width,k.height,k.layers])).join("\n"))
console.log("traces", cj.filter(e=>e.type==="pcb_trace").length, "errors", cj.filter(e=>String(e.type).endsWith("error")).map(e=>e.message).slice(0,5))

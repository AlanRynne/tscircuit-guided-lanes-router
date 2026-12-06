import React from "react"
import { RootCircuit } from "@tscircuit/core"
import { noRouting } from "../examples/lib"
import { problems } from "./problems"
const [id, ph, x, y, r] = process.argv.slice(2)
let srj: any
const P = problems[id]
const c = new RootCircuit(); c.add(P.board(P.phases((i) => <autoroutingphase key={i} name={`l${i}`} phaseIndex={i} algorithmFn={async (s: any) => { if (i === +ph) srj ??= s; return noRouting(s) }} />))); await c.renderUntilSettled()
for (const o of srj.obstacles) if (Math.abs(o.center.x - +x) < +r + o.width / 2 && Math.abs(o.center.y - +y) < +r + o.height / 2) console.log(JSON.stringify({ c: o.center, w: o.width, h: o.height, l: o.layers, t: o.connectedTo?.slice(0, 2), pour: o.isCopperPour }))
console.log("bounds", srj.bounds)

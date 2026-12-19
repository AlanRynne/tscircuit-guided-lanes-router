// Mixer p7 with no drawn guides: the STRIPS bus starts with the planner (path "auto"), as a designer starting fresh
// would. BUNDLES (JSON) replaces the bundle list, for each round of the check loop.
import React from "react"
import { guidedLanes } from "../src"
import { p7Board } from "./p7"

export const bundles: any[] = process.env.BUNDLES ? JSON.parse(process.env.BUNDLES) : [{ bus: "STRIPS", path: "auto" }]
export default () => p7Board(<autoroutingphase name="lanes" phaseIndex={0} algorithmFn={guidedLanes({ bundles })} />)

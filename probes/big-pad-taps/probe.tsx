// bun probes/big-pad-taps/probe.tsx [standoff...]: route BIG-PAD-TAPS at each stand-off and print the outcome.
import { bigPadBoard, bigPadBundles } from "../../examples/big-pad-taps"
import { renderWithLanes } from "../../tests/fixtures/harness"
const offs = process.argv.slice(2).map(Number)
for (const s of offs.length ? offs : [2.27]) {
  const r = await renderWithLanes(bigPadBoard, bigPadBundles({}, s))
  console.log(s, r.errors.map((e: any) => e.message.slice(0, 160)), "drc", r.drc.length, r.drc.slice(0, 2).map((d: any) => d.message), "traces", r.traces.length)
}

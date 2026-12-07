import { unusedPhase, type Fixture } from "../../examples/lib"
import { GuidedBus } from "../../src"
import { KEYPAD_SUGGESTED, PLAIN_ORDER, keypadBoard, keypadBundle } from "../../examples/keypad"

/** examples/minimal.tsx as a fixture, so the site can render and compare it like the others. */
const Header = ({ name, x, y }: { name: string; x: number; y: number }) => (
  <chip
    name={name}
    pcbX={x}
    pcbY={y}
    footprint={
      <footprint>
        {[0, 1, 2, 3].map((k) => (
          <smtpad key={k} shape="rect" width="1.5mm" height="0.6mm" pcbX={0} pcbY={(k - 1.5) * 1.27} portHints={[`pin${k + 1}`]} />
        ))}
      </footprint>
    }
  />
)

export const minimalFixture: Fixture = {
  id: "MINIMAL",
  title: "Minimal: a 4-line bus between two headers (examples/minimal.tsx)",
  bundles: [{ bus: "DATA", path: [{ x: -16, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 5 }, { x: 16, y: 5 }] }],
  board: (phase, lanes = unusedPhase()) => (
    <board width="60mm" height="30mm">
      <Header name="J1" x={-22} y={0} />
      <Header name="J2" x={22} y={5} />
      {phase}
      {[1, 2, 3, 4].map((k) => (
        <trace key={k} name={`D${k}`} from={`.J1 > .pin${k}`} to={`.J2 > .pin${k}`} routingPhaseIndex={1} />
      ))}
      <GuidedBus phase={lanes} name="DATA" routingPhaseIndex={1} pcbTraceWidth="0.2mm" pcbTraceSpacing="0.4mm" connections={["D1", "D2", "D3", "D4"]} />
    </board>
  ),
}

/** examples/keypad.tsx: the same keypad wired in plain order (lanes swap on the bottom layer) and as suggestPinOrder says (no vias). */
export const keypadPlainFixture: Fixture = {
  id: "KEYPAD-PLAIN",
  title: "Keypad, header wired SW1…SW8 in plain order: the lines would cross, so lanes swap on the bottom layer",
  bundles: [keypadBundle],
  board: (phase) => keypadBoard(PLAIN_ORDER, phase),
}
export const keypadFixture: Fixture = {
  id: "KEYPAD",
  title: "Keypad, header wired as suggestPinOrder says (examples/keypad.tsx)",
  bundles: [keypadBundle],
  board: (phase) => keypadBoard(KEYPAD_SUGGESTED, phase),
}

/** examples/handoff.tsx as a fixture: a bus plus two nets in no bundle, handed on with unguided: "pass". */
const TestPoint = ({ name, x, y }: { name: string; x: number; y: number }) => (
  <chip name={name} pcbX={x} pcbY={y} footprint={<footprint><smtpad shape="rect" width="1mm" height="1mm" portHints={["pin1"]} /></footprint>} />
)
export const handoffFixture: Fixture = {
  id: "HANDOFF",
  title: "Hand-off: a 3-line bus, and EN and PWR in no bundle handed to the default router (examples/handoff.tsx)",
  bundles: [{ bus: "DATA", path: [{ x: -16, y: -1 }, { x: 0, y: -1 }, { x: 0, y: 4 }, { x: 16, y: 4 }] }],
  options: { unguided: "pass" },
  board: (phase, lanes = unusedPhase()) => (
    <board width="60mm" height="30mm">
      <Header name="J1" x={-22} y={0} />
      <Header name="J2" x={22} y={5} />
      <TestPoint name="TP1" x={-4} y={10} />
      <TestPoint name="TP2" x={4} y={-10} />
      {phase}
      {[1, 2, 3].map((k) => (
        <trace key={k} name={`D${k}`} from={`.J1 > .pin${k}`} to={`.J2 > .pin${k}`} routingPhaseIndex={1} />
      ))}
      <GuidedBus phase={lanes} name="DATA" routingPhaseIndex={1} pcbTraceWidth="0.2mm" pcbTraceSpacing="0.4mm" connections={["D1", "D2", "D3"]} />
      <trace name="EN" from=".J1 > .pin4" to=".J2 > .pin4" routingPhaseIndex={1} />
      <trace name="PWR" from=".TP1 > .pin1" to=".TP2 > .pin1" routingPhaseIndex={1} />
    </board>
  ),
}

export const extraFixtures: Fixture[] = [minimalFixture, keypadPlainFixture, keypadFixture, handoffFixture]

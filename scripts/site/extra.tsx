import type { Fixture } from "../../examples/lib"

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
  bundles: [{ bus: "DATA", path: [{ x: -16, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 5 }, { x: 16, y: 5 }], pcbTraceSpacing: "0.4mm" }],
  board: (phase) => (
    <board width="60mm" height="30mm">
      <Header name="J1" x={-22} y={0} />
      <Header name="J2" x={22} y={5} />
      {phase}
      {[1, 2, 3, 4].map((k) => (
        <trace key={k} name={`D${k}`} from={`.J1 > .pin${k}`} to={`.J2 > .pin${k}`} routingPhaseIndex={1} />
      ))}
      <bus name="DATA" routingPhaseIndex={1} pcbTraceWidth="0.2mm" connections={["D1", "D2", "D3", "D4"]} />
    </board>
  ),
}

export const extraFixtures: Fixture[] = [minimalFixture]

// 3D model: TE Connectivity's own STEP for 2-1825910-7 (rev C), supplied by the user. The EasyEDA model
// that came with the import was a generic 5 mm switch. In the TE file z = 0 is the plunger tip and the
// body sits on the board at z = -13.0 (13.0 mm overall); the plunger tapers from 3.51 to 2.89 mm.
const stepPath = ""
import type { ChipProps } from "@tscircuit/props"

const pinLabels = {
  pin1: ["pin1"],
  pin2: ["pin2"],
  pin3: ["pin3"],
  pin4: ["pin4"]
} as const

export const A_2_1825910_7 = (props: ChipProps<typeof pinLabels>) => {
  return (
    <chip
      pinLabels={pinLabels}
      symbol={
        <symbol>
          <schematicpath points={[{"x":0.2,"y":0.2},{"x":-0.2,"y":0.2}]} strokeColor="#880000" />
          <schematicpath points={[{"x":0.2,"y":-0.2},{"x":-0.2,"y":-0.2}]} strokeColor="#880000" />
          <schematicpath points={[{"x":0,"y":0.2},{"x":0,"y":0.12}]} strokeColor="#880000" />
          <schematicpath points={[{"x":0,"y":-0.2},{"x":0,"y":-0.06}]} strokeColor="#880000" />
          <schematicpath points={[{"x":0,"y":0.12},{"x":0,"y":0.06}]} strokeColor="#880000" />
          <schematicpath points={[{"x":0,"y":0.06},{"x":0.1,"y":-0.04}]} strokeColor="#880000" />
          <port name="pin1" pinNumber={1} aliases={["1"]} direction="right" schX={0.6} schY={0.2} schStemLength={0.4} />
          <port name="pin2" pinNumber={2} aliases={["2"]} direction="left" schX={-0.6} schY={0.2} schStemLength={0.4} />
          <port name="pin3" pinNumber={3} aliases={["3"]} direction="right" schX={0.6} schY={-0.2} schStemLength={0.4} />
          <port name="pin4" pinNumber={4} aliases={["4"]} direction="left" schX={-0.6} schY={-0.2} schStemLength={0.4} />
          <schematiccircle center={{ x: 0, y: -0.06 }} radius={0.02} strokeWidth={0.02} color="#880000" />
          <schematiccircle center={{ x: 0, y: 0.06 }} radius={0.02} strokeWidth={0.02} color="#880000" />
          <schematictext schX={0} schY={0.612} text="{NAME}" fontSize={0.2} anchor="bottom_center" />
        </symbol>
      }
      supplierPartNumbers={{
  "jlcpcb": [
    "C513492"
  ]
}}
      manufacturerPartNumber="2-1825910-7"
      footprint={<footprint>
        <platedhole  portHints={["pin1"]} pcbX="-3.24993mm" pcbY="2.249932mm" outerDiameter="1.7999964mm" holeDiameter="1.1999976mm" shape="circle" />
<platedhole  portHints={["pin2"]} pcbX="3.24993mm" pcbY="2.249932mm" outerDiameter="1.7999964mm" holeDiameter="1.1999976mm" shape="circle" />
<platedhole  portHints={["pin3"]} pcbX="-3.24993mm" pcbY="-2.249932mm" outerDiameter="1.7999964mm" holeDiameter="1.1999976mm" shape="circle" />
<platedhole  portHints={["pin4"]} pcbX="3.24993mm" pcbY="-2.249932mm" outerDiameter="1.7999964mm" holeDiameter="1.1999976mm" shape="circle" />
<silkscreenpath route={[{"x":-2.4041100000001734,"y":2.999994000000015},{"x":2.4041100000000597,"y":2.999994000000015}]} />
<silkscreenpath route={[{"x":-2.999994000000129,"y":-1.1468099999999595},{"x":-2.999994000000129,"y":1.1468099999999595}]} />
<silkscreenpath route={[{"x":2.4041100000000597,"y":-2.999994000000015},{"x":-2.4041100000001734,"y":-2.999994000000015}]} />
<silkscreenpath route={[{"x":2.999994000000015,"y":1.1468099999999595},{"x":2.999994000000015,"y":-1.1468099999999595}]} />
<silkscreencircle pcbX="0mm" pcbY="0mm" radius="1.5999968mm" />
<silkscreencircle pcbX="1.6999966mm" pcbY="1.6999966mm" radius="0.2999994mm" />
<silkscreencircle pcbX="-1.6999966mm" pcbY="1.6999966mm" radius="0.2999994mm" />
<silkscreencircle pcbX="-1.6999966mm" pcbY="-1.6999966mm" radius="0.2999994mm" />
<silkscreencircle pcbX="1.6999966mm" pcbY="-1.6999966mm" radius="0.2999994mm" />
<silkscreentext text="{NAME}" pcbX="0.0127mm" pcbY="4.2004mm" anchorAlignment="center" fontSize="1mm" />
<courtyardoutline outline={[{"x":-4.399928199999977,"y":3.3999302000000853},{"x":4.399928199999863,"y":3.3999302000000853},{"x":4.399928199999863,"y":-3.3999302000000853},{"x":-4.399928199999977,"y":-3.3999302000000853},{"x":-4.399928199999977,"y":3.3999302000000853}]} />
      </footprint>}
      cadModel={{
        stepUrl: stepPath,
        rotationOffset: { x: 0, y: 0, z: 90 },
        modelOriginPosition: { x: 0, y: 0, z: -13 },
      }}
      {...props}
    />
  )
}
// Bourns PTA6043-2015DPB103 — 60 mm slide pot, 10 kΩ LINEAR (B taper), through-hole
// Imported with `tsci import --jlcpcb C17555413 --download` (LCSC/EasyEDA footprint).
// Checked against Bourns' datasheet (bourns_pta_datasheet.pdf, page 2 "PTAxx43" PCB layout, PTA6043 row):
//   pin 1 to pin 3 (E)        73.5 mm   import: 73.50  ✓
//   pin 1 to pin 2            3.5 mm    import: 3.50   ✓
//   upper tab pair (C)        62.8 mm   import: 62.80  ✓
//   lower tab pair (D)        65.2 mm   import: 65.20  ✓
//   upper to lower tab rows   8.5 mm    import: 8.50   ✓
// Pins: 1 / 3 = track ends, 2 = wiper, 4–7 = mounting tabs.
// 3D model: PTA6043-2015CPB103.step, Bourns' SolidWorks export (supplied by hand from bourns.com).
//   It is the CP-lever sibling: same body, pins and tabs; only the lever tip shape differs from DP.
//   Model axes: y is up (board normal), x along the travel; see modelRotationFor below.
//   Checked against this footprint: pins at x ±36.75, tab pairs 62.8 / 65.2 mm on the matching sides,
//   body underside at y = 0. The model's pin 1–2 spacing is 3.7 mm vs 3.5 mm in the datasheet
//   (0.1 mm per pin, inside the plated holes); the footprint follows the datasheet.
const stepPath = ""
import type { ChipProps } from "@tscircuit/props"

const pinLabels = {
  pin1: ["END_1"],
  pin2: ["WIPER"],
  pin3: ["END_3"],
  pin4: ["TAB1"],
  pin5: ["TAB2"],
  pin6: ["TAB3"],
  pin7: ["TAB4"]
} as const

// The STEP is y-up. tscircuit applies rotationOffset after the part's pcbRotation, so the
// tilt that stands the model up depends on that rotation (verified by render at 0° and 270°).
const modelRotationFor = (pcbRotation: unknown) => {
  const r = ((Number(pcbRotation ?? 0) % 360) + 360) % 360
  if (r === 90) return { x: 0, y: 90, z: 0 }
  if (r === 180) return { x: -90, y: 0, z: 0 }
  if (r === 270) return { x: 0, y: -90, z: 0 }
  return { x: 90, y: 0, z: 0 } // 0° (other angles not supported)
}

export const PTA6043_2015DPB103 = (props: ChipProps<typeof pinLabels>) => {
  return (
    <chip
      pinLabels={pinLabels}
      symbol={
        <symbol>
          <port name="pin2" pinNumber={2} aliases={["2"]} direction="up" schX={0} schY={0.4} schStemLength={0.2} />
          <schematiccircle center={{ x: 0.22, y: 0.06 }} radius={0.02} strokeWidth={0.02} color="#A00000" />
          <schematicpath points={[{"x":-0.04,"y":0.2},{"x":0,"y":0.12},{"x":0.04,"y":0.2},{"x":-0.04,"y":0.2}]} strokeColor="#880000" isFilled fillColor="#880000" />
          <port name="pin1" pinNumber={1} aliases={["1"]} direction="right" schX={0.4} schY={0} schStemLength={0.2} />
          <port name="pin3" pinNumber={3} aliases={["3"]} direction="left" schX={-0.4} schY={0} schStemLength={0.2} />
          <schematicpath points={[{"x":0,"y":0.2},{"x":0,"y":0.12}]} strokeColor="#880000" />
          <schematicpath points={[{"x":0.18,"y":-0.08},{"x":0.2,"y":0}]} strokeColor="#8D2323" />
          <schematicpath points={[{"x":0.12,"y":0.08},{"x":0.18,"y":-0.08}]} strokeColor="#8D2323" />
          <schematicpath points={[{"x":0.08,"y":-0.08},{"x":0.12,"y":0.08}]} strokeColor="#8D2323" />
          <schematicpath points={[{"x":0.02,"y":0.08},{"x":0.08,"y":-0.08}]} strokeColor="#8D2323" />
          <schematicpath points={[{"x":-0.02,"y":-0.08},{"x":0.02,"y":0.08}]} strokeColor="#8D2323" />
          <schematicpath points={[{"x":-0.06,"y":0.08},{"x":-0.02,"y":-0.08}]} strokeColor="#8D2323" />
          <schematicpath points={[{"x":-0.12,"y":-0.08},{"x":-0.06,"y":0.08}]} strokeColor="#8D2323" />
          <schematicpath points={[{"x":-0.16,"y":0.08},{"x":-0.12,"y":-0.08}]} strokeColor="#8D2323" />
          <schematicpath points={[{"x":-0.2,"y":0},{"x":-0.16,"y":0.08}]} strokeColor="#8D2323" />
          <schematicrect schX={0} schY={0} width={0.6} height={0.6} strokeWidth={0.02} color="#880000" />
          <port name="pin4" pinNumber={4} aliases={["4"]} direction="down" schX={-0.2} schY={-0.5} schStemLength={0.2} />
          <port name="pin5" pinNumber={5} aliases={["5"]} direction="down" schX={-0.1} schY={-0.5} schStemLength={0.2} />
          <port name="pin6" pinNumber={6} aliases={["6"]} direction="down" schX={0.1} schY={-0.5} schStemLength={0.2} />
          <port name="pin7" pinNumber={7} aliases={["7"]} direction="down" schX={0.2} schY={-0.5} schStemLength={0.2} />
          <schematictext schX={0} schY={0.62} text="{NAME}" fontSize={0.2} anchor="bottom_center" />
        </symbol>
      }
      supplierPartNumbers={{
  "jlcpcb": [
    "C17555413"
  ]
}}
      manufacturerPartNumber="PTA6043-2015DPB103"
      footprint={<footprint>
        <platedhole  portHints={["pin1"]} pcbX="-36.7499265mm" pcbY="1.7497425mm" outerDiameter="1.8999962mm" holeDiameter="1.1999976mm" shape="circle" />
<platedhole  portHints={["pin2"]} pcbX="-36.7499265mm" pcbY="-1.7507331mm" outerDiameter="1.8999962mm" holeDiameter="1.1999976mm" shape="circle" />
<platedhole  portHints={["pin3"]} pcbX="36.7499265mm" pcbY="1.7492599mm" outerDiameter="1.8999962mm" holeDiameter="1.1999976mm" shape="circle" />
<platedhole  portHints={["pin4"]} pcbX="-31.3999499mm" pcbY="4.2497375mm" outerDiameter="2.2999954mm" holeDiameter="1.700022mm" shape="circle" />
<platedhole  portHints={["pin5"]} pcbX="31.3999245mm" pcbY="4.2502455mm" outerDiameter="2.2999954mm" holeDiameter="1.700022mm" shape="circle" />
<platedhole  portHints={["pin6"]} pcbX="-32.5999475mm" pcbY="-4.2502455mm" outerDiameter="2.2999954mm" holeDiameter="1.700022mm" shape="circle" />
<platedhole  portHints={["pin7"]} pcbX="32.5999221mm" pcbY="-4.2502455mm" outerDiameter="2.2999954mm" holeDiameter="1.700022mm" shape="circle" />
<silkscreenpath route={[{"x":-33.65613029999997,"y":-4.699749300000008},{"x":-37.46501269999999,"y":-4.699749300000008},{"x":-37.46501269999999,"y":-2.6902028999999175}]} />
<silkscreenpath route={[{"x":31.448489300000006,"y":-4.699749300000008},{"x":-31.543764699999997,"y":-4.699749300000008}]} />
<silkscreenpath route={[{"x":32.70624650000002,"y":4.698250700000017},{"x":37.46498729999996,"y":4.698250700000017}]} />
<silkscreenpath route={[{"x":37.46498729999996,"y":2.6887043000000403},{"x":37.46498729999996,"y":4.698250700000017}]} />
<silkscreenpath route={[{"x":37.46498729999996,"y":0.672655500000019},{"x":37.46498729999996,"y":0.8098155000000133}]} />
<silkscreenpath route={[{"x":-30.09380569999996,"y":4.698250700000017},{"x":30.093602499999974,"y":4.698250700000017}]} />
<silkscreenpath route={[{"x":-37.46501269999999,"y":4.698250700000017},{"x":-32.70609409999997,"y":4.698250700000017}]} />
<silkscreenpath route={[{"x":-37.46501269999999,"y":2.6887043000000403},{"x":-37.46501269999999,"y":4.698250700000017}]} />
<silkscreenpath route={[{"x":-37.46501269999999,"y":-0.8113141000000041},{"x":-37.46501269999999,"y":0.8098155000000133}]} />
<silkscreenpath route={[{"x":37.46498729999996,"y":0.8098155000000133},{"x":37.46498729999996,"y":-4.699749300000008},{"x":33.75135489999991,"y":-4.699749300000008}]} />
<silkscreenrect pcbX="0.0000381mm" pcbY="-0.6992493mm" width="53.467mm" height="2.413mm" strokeWidth="0.254mm" />
<silkscreenrect pcbX="-21.2089873mm" pcbY="-0.6992493mm" width="5.334mm" height="1.016mm" strokeWidth="0.254mm" />
<silkscreentext text="{NAME}" pcbX="0.0126873mm" pcbY="6.4480587mm" anchorAlignment="center" fontSize="1mm" />
<fabricationnotepath route={[{"x":-23.875987299999906,"y":-0.1912492999999813},{"x":-18.541987299999846,"y":-0.1912492999999813},{"x":-18.541987299999846,"y":-1.207249299999944},{"x":-23.875987299999906,"y":-1.207249299999944},{"x":-23.875987299999906,"y":-0.1912492999999813}]} strokeWidth="0mm" isFilled hasStroke={false} />
<fabricationnotepath route={[{"x":-26.796987299999955,"y":0.6977507000000287},{"x":26.79701270000021,"y":0.6977507000000287},{"x":26.8868152612107,"y":0.6605532612107936},{"x":26.924012700000162,"y":0.5707506999999623},{"x":26.924012700000162,"y":-1.9692493000000013},{"x":26.8868152612107,"y":-2.0590518612106052},{"x":26.79701270000021,"y":-2.096249299999954},{"x":-26.796987299999955,"y":-2.096249299999954},{"x":-26.923987299999908,"y":-1.9692493000000013},{"x":-26.796987299999955,"y":-1.842249299999935},{"x":26.67001270000003,"y":-1.842249299999935},{"x":26.67001270000003,"y":0.4437507000000096},{"x":-26.796987299999955,"y":0.4437507000000096},{"x":-26.923987299999908,"y":0.5707506999999623},{"x":-26.796987299999955,"y":0.6977507000000287}]} strokeWidth="0mm" isFilled hasStroke={false} />
<fabricationnotepath route={[{"x":-26.923961899999995,"y":-1.9692493000000013},{"x":-26.923961899999995,"y":0.5707506999999623},{"x":-26.796961900000042,"y":0.6977507000000287},{"x":-26.669961899999976,"y":0.5707506999999623},{"x":-26.669961899999976,"y":-1.9692493000000013},{"x":-26.796961900000042,"y":-2.096249299999954},{"x":-26.923961899999995,"y":-1.9692493000000013}]} strokeWidth="0mm" isFilled hasStroke={false} />
<courtyardoutline outline={[{"x":-37.9944127,"y":5.698058700000047},{"x":38.01978729999985,"y":5.698058700000047},{"x":38.01978729999985,"y":-5.698541300000102},{"x":-37.9944127,"y":-5.698541300000102},{"x":-37.9944127,"y":5.698058700000047}]} />
      </footprint>}
      
      cadModel={{
        stepUrl: stepPath,
        rotationOffset: modelRotationFor(props.pcbRotation),
        modelOriginPosition: { x: 0, y: 0, z: 0 },
      }}
      {...props}
    />
  )
}
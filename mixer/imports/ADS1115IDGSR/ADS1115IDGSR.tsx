const objPath = ""
const stepPath = ""
import type { ChipProps } from "@tscircuit/props"

const pinLabels = {
  pin1: ["ADDR"],
  pin2: ["ALERT","RDY"],
  pin3: ["GND"],
  pin4: ["AIN0"],
  pin5: ["AIN1"],
  pin6: ["AIN2"],
  pin7: ["AIN3"],
  pin8: ["VDD"],
  pin9: ["SDA"],
  pin10: ["SCL"]
} as const

const pinAttributes = {
  pin3: {requiresGround: true},
  pin8: {requiresPower: true, shouldHaveDecouplingCapacitor: true, recommendedDecouplingCapacitorCapacitance: "100nF"},
  pin1: {isInput: true},
  pin2: {isOutput: true, needsExternalPullup: true, canUseOpenDrain: true},
  pin4: {isInput: true},
  pin5: {isInput: true},
  pin10: {isInput: true, capabilities: ["i2c_scl"], needsExternalPullup: true},
  pin9: {isBidirectional: true, capabilities: ["i2c_sda"], needsExternalPullup: true, canUseOpenDrain: true},
  pin7: {isInput: true},
  pin6: {isInput: true}
} satisfies NonNullable<ChipProps["pinAttributes"]>

export const ADS1115IDGSR = (props: ChipProps<typeof pinLabels>) => {
  return (
    <chip
      pinLabels={pinLabels}
      pinAttributes={pinAttributes}
      supplierPartNumbers={{
  "jlcpcb": [
    "C37593"
  ]
}}
      manufacturerPartNumber="ADS1115IDGSR"
      footprint="dfn10_pillpads_p0.5mm_w5.84mm_pw0.28mm_pl1.62mm_pin1location(leftside,bottom)"
      cadModel={{
        objUrl: objPath,
        stepUrl: stepPath,
        pcbRotationOffset: 0,
        modelOriginPosition: { x: 0, y: 0, z: 0 },
      }}
      {...props}
    />
  )
}
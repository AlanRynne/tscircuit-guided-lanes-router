const objPath = ""
const stepPath = ""
import type { ChipProps } from "@tscircuit/props"

const pinLabels = {
  pin1: ["A0"],
  pin2: ["A1"],
  pin3: ["A2"],
  pin4: ["IO0"],
  pin5: ["IO1"],
  pin6: ["IO2"],
  pin7: ["IO3"],
  pin8: ["VSS"],
  pin9: ["IO4"],
  pin10: ["IO5"],
  pin11: ["IO6"],
  pin12: ["IO7"],
  pin13: ["N_INT"],
  pin14: ["SCL"],
  pin15: ["SDA"],
  pin16: ["VDD"]
} as const

const pinAttributes = {
  pin8: {requiresGround: true},
  pin16: {requiresPower: true}
} as const

export const PCA9554APW_118 = (props: ChipProps<typeof pinLabels>) => {
  return (
    <chip
      pinLabels={pinLabels}
      pinAttributes={pinAttributes}
      supplierPartNumbers={{
  "jlcpcb": [
    "C86803"
  ]
}}
      manufacturerPartNumber="PCA9554APW,118"
      footprint="tssop16_p0.65mm_w4mm_pw0.343mm_pl1.7315mm_rounded0.1715mm_pin1location(leftside,bottom)"
      cadModel={{
        objUrl: objPath,
        stepUrl: stepPath,
        pcbRotationOffset: 90,
        modelOriginPosition: { x: -0.00012700000002041634, y: 0, z: -0.019205 },
      }}
      {...props}
    />
  )
}
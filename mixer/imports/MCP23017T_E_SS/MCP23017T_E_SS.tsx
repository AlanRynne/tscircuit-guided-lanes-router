const objPath = ""
const stepPath = ""
import type { ChipProps } from "@tscircuit/props"

const pinLabels = {
  pin1: ["GPB0"],
  pin2: ["GPB1"],
  pin3: ["GPB2"],
  pin4: ["GPB3"],
  pin5: ["GPB4"],
  pin6: ["GPB5"],
  pin7: ["GPB6"],
  pin8: ["GPB7"],
  pin9: ["VDD"],
  pin10: ["VSS"],
  pin11: ["NC1"],
  pin12: ["SCK"],
  pin13: ["SDA"],
  pin14: ["NC2"],
  pin15: ["A0"],
  pin16: ["A1"],
  pin17: ["A2"],
  pin18: ["N_RESET"],
  pin19: ["INTB"],
  pin20: ["INTA"],
  pin21: ["GPA0"],
  pin22: ["GPA1"],
  pin23: ["GPA2"],
  pin24: ["GPA3"],
  pin25: ["GPA4"],
  pin26: ["GPA5"],
  pin27: ["GPA6"],
  pin28: ["GPA7"]
} as const

const pinAttributes = {
  pin9: {requiresPower: true},
  pin10: {requiresGround: true},
  pin11: {doNotConnect: true},
  pin14: {doNotConnect: true}
} as const

export const MCP23017T_E_SS = (props: ChipProps<typeof pinLabels>) => {
  return (
    <chip
      pinLabels={pinLabels}
      pinAttributes={pinAttributes}
      supplierPartNumbers={{
  "jlcpcb": [
    "C558584"
  ]
}}
      manufacturerPartNumber="MCP23017T-E/SS"
      footprint="dfn28_pillpads_p0.65mm_w8.93mm_pw0.36mm_pl2.02mm_pin1location(leftside,bottom)"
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
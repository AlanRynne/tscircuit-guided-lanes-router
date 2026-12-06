// DISP: 40-pin FPC + PCA9554A init expander.
import React from "react"
import { CC0603KRX7R9BB104 as C100n } from "../imports/CC0603KRX7R9BB104/CC0603KRX7R9BB104"
import { XY_FPC_0_5_FB_40P } from "../imports/XY_FPC_0_5_FB_40P/XY_FPC_0_5_FB_40P"
import { PCA9554APW_118 } from "../imports/PCA9554APW_118/PCA9554APW_118"
import { A_0603WAF1002T5E as R10k } from "../imports/A_0603WAF1002T5E/A_0603WAF1002T5E"

// display bus: [net, ESP32 GPIO]; walking the module's pins clockwise gives the panel's pin order (planar)
export const LCD_BUS: [string, string][] = [
  ["LCD_R5", "IO1"], ["LCD_R4", "IO2"], ["LCD_R3", "IO42"], ["LCD_R2", "IO41"], ["LCD_R1", "IO40"],
  ["LCD_G5", "IO39"], ["LCD_G4", "IO38"], ["LCD_G3", "IO0"], ["LCD_G2", "IO45"], ["LCD_G1", "IO48"], ["LCD_G0", "IO47"],
  ["LCD_B5", "IO21"], ["LCD_B4", "IO14"], ["LCD_B3", "IO13"], ["LCD_B2", "IO12"], ["LCD_B1", "IO11"],
  ["LCD_HSYNC", "IO10"], ["LCD_VSYNC", "IO9"], ["LCD_DE", "IO46"], ["LCD_PCLK", "IO3"],
]
// panel FPC pin -> net (pins 6, 9-12 are wired locally inside DISP)
export const FPC_PINS: Record<number, string> = {
  1: "VLED", 2: "LEDK", 3: "LEDK", 4: "GND", 5: "V3V3",
  13: "LCD_DE", 14: "LCD_VSYNC", 15: "LCD_HSYNC",
  16: "LCD_B1", 17: "LCD_B1", 18: "LCD_B2", 19: "LCD_B3", 20: "LCD_B4", 21: "LCD_B5",
  22: "LCD_G0", 23: "LCD_G1", 24: "LCD_G2", 25: "LCD_G3", 26: "LCD_G4", 27: "LCD_G5",
  28: "LCD_R1", 29: "LCD_R1", 30: "LCD_R2", 31: "LCD_R3", 32: "LCD_R4", 33: "LCD_R5",
  34: "GND", 40: "GND",
}

// ---------------------------------------------------------------- DISP: FPC + PCA9554A init expander
// PCA9554A 0x3F. v0.9: U4 sits right beside FPC pins 6-11, its IO column facing them, and the IO pins are assigned in
// the connector's order (no crossings): IO0 RESET (pin 6), IO1 MOSI (9), IO2 SCK (10), IO3 CS (11), IO4 backlight
// enable. NOTE firmware: this differs from the Qualia's IO0 SCK / IO1 CS / IO2 RESET / IO7 MOSI.
export const DISP_XY = [1, 50.4]
export const DisplayBlock = () => (
  <group name="DISP" pcbX={DISP_XY[0]} pcbY={DISP_XY[1]}>
    <breakout name="FPC_BREAKOUT" padding="3mm" fanoutPourNetMap={{ inner1: "GND" }}>
      <XY_FPC_0_5_FB_40P name="J2" pcbX={0} pcbY={0} pcbRotation={90} />
    </breakout>
    <PCA9554APW_118 name="U4" pcbX={-9.0} pcbY={-5.15} pcbRotation={90} />{/* v0.12: 1.5 mm up (IO_MID's strip-4 bundle turns in below it) and 1.5 mm left (room to jog to pins 6-11) */}
    <C100n name="C26" pcbX={-11.0} pcbY={-9.3} />{/* at VDD (pin 16); v0.12: just under U4 */}
    <R10k name="R27" pcbX={-12.3} pcbY={0.6} pcbRotation={90} />{/* backlight enable pull-up (IO4, pin 9); v0.12: up */}
    <R10k name="R26" pcbX={-8.4} pcbY={2.4} />{/* CS pull-up; v0.12: above U4 */}
    <trace from=".C26 > .pin1" to=".U4 > .VDD" maxLength="4mm" />
    <trace from=".U4 > .A0" to=".U4 > .VDD" />
    <trace from=".U4 > .A1" to=".U4 > .VDD" />
    <trace from=".U4 > .A2" to=".U4 > .VDD" />
    <trace from=".U4 > .IO0" to=".J2 > .pin6" />{/* TFT_RESET */}
    <trace from=".U4 > .IO1" to=".J2 > .pin9" />{/* TFT_MOSI */}
    <trace from=".U4 > .IO2" to=".J2 > .pin10" />{/* TFT_SCK */}
    <trace from=".U4 > .IO3" to=".J2 > .pin11" />{/* TFT_CS */}
    <trace from=".R26 > .pin1" to=".U4 > .IO3" />
    <trace from=".R27 > .pin1" to=".U4 > .IO4" />
  </group>
)


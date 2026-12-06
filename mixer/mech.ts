// Shared mechanical layout for the 3-board sandwich (all coordinates in the main board's frame, mm).
//
//   top plate      1.6 mm FR4, black, white silkscreen; cutouts for every control + display window
//   ── 8 mm M3 standoffs ──
//   main board     clamped between the 8 mm (above) and 5 mm (below) standoffs at each of six posts
//   ── 5 mm M3 standoffs ──
//   bottom plate   1.6 mm FR4, black, silkscreen on the outside (bottom) face
//
// v0.6 layout: console order front-to-back on every strip (fader -> MUTE/SOLO -> encoder -> screen),
// strips evenly spaced under the four screen zones, transport column on the right.
//
// Heights above the main board's top surface (from the parts' 3D models):
//   fader body 6.5, encoder body 4.5 / shaft tip 19.5, button 13.0 (TE STEP), tallest cap under the screen 4.8,
//   10 µF electrolytic 7.0.  Top plate underside = 8.0, top face = 9.6.
//   Display: 2.08 mm panel (BuyDisplay STEP) + ~0.15 mm adhesive under the plate -> underside 5.77 above the main board.

// v0.7 (option B): rows tightened (keys, encoders and screen moved toward the faders), transport grid narrowed.
// Origin unchanged (strip/fader positions are the same as v0.6), so the outline is not centred on it.
export const BOARD_X0 = -75 // left edge
export const BOARD_X1 = 63.5 // right edge (v0.7.3: key columns with labels on the left)
export const BOARD_Y0 = -82.5 // front edge
export const BOARD_Y1 = 77.4 // rear edge (band behind the screen holds the rear posts)
export const BOARD_W = BOARD_X1 - BOARD_X0 // 142.5
export const BOARD_H = BOARD_Y1 - BOARD_Y0 // 159.9
export const BOARD_CX = (BOARD_X0 + BOARD_X1) / 2
export const BOARD_CY = (BOARD_Y0 + BOARD_Y1) / 2
// v0.6.2 (option A): the plates are the same size as the main board; the posts go THROUGH the main board.
// Each post = M3 female-female 8 mm standoff above the board + M3 male-female 5 mm standoff below it,
// whose thread passes up through the board into the upper one (clamping the board), screws top and bottom.
export const PLATE_W = BOARD_W
export const PLATE_H = BOARD_H
export const PLATE_R = 4 // corner radius (plates and main board)
// shared outline of all three boards (rounded rectangle, not centred on the origin in y)
export const OUTLINE: { x: number; y: number }[] = (() => {
  const x0 = BOARD_X0, x1 = BOARD_X1, r = PLATE_R
  const corners: [number, number, number][] = [
    [x1 - r, BOARD_Y1 - r, 0], [x0 + r, BOARD_Y1 - r, 90], [x0 + r, BOARD_Y0 + r, 180], [x1 - r, BOARD_Y0 + r, 270],
  ]
  return corners.flatMap(([cx, cy, a0]) =>
    Array.from({ length: 7 }, (_, i) => {
      const a = ((a0 + i * 15) * Math.PI) / 180
      return { x: Math.round((cx + r * Math.cos(a)) * 1000) / 1000, y: Math.round((cy + r * Math.sin(a)) * 1000) / 1000 }
    }),
  )
})()

export const MAIN_STANDOFF = 5 // bottom plate to main board
export const TOP_STANDOFF = 8 // main board to top plate (standard length)
export const TOP_GAP = TOP_STANDOFF // main board top to top plate underside
export const POST_STANDOFF = MAIN_STANDOFF + 1.6 + TOP_STANDOFF // plate-to-plate, 14.6

// six through-posts: four corners (the rear pair in the band behind the screen) + one each side: right in the gap
// between NAVIGATE and TRANSPORT, left between strip 1's dB labels (10 and 20)
export const MAIN_HOLES: [number, number][] = [
  [-72, 73.9], [60.5, 73.9], [-72, -40], [60.5, 20], [-72, -79], [60.5, -79],
]
export const POSTS = MAIN_HOLES

// display: BuyDisplay ER-TFT4.58-1 / HD458002C40 drawing. FPC leaves the +x short end.
// Centred over the four strips (the transport column sits to its right).
export const PANEL = { x: -15, y: 49.6, w: 117.9, h: 40.37, t: 2.08 }
// viewing area 110.70 x 37.17; active area is 1.8 mm from the far (-x) end and 5.8 mm from the FPC end
export const VA = { x: -17.0, y: 49.6, w: 110.7, h: 37.17 }

// channel strips: one under each fifth of the visible screen (22.1 mm pitch) — v0.8 five-strip test
export const N_CH = 5
export const CH_X = Array.from({ length: N_CH }, (_, i) => Math.round((VA.x + (i - (N_CH - 1) / 2) * (VA.w / N_CH)) * 100) / 100)
export const FADER_Y = -41.5
export const FADER_TRAVEL = 60
export const FADER_LEVER = [1.8, 5.0] // lever across x along travel, from the Bourns STEP
export const CAP_XY: [number, number] = [-1.0, -2.0] // fader filter cap (0603): pin 1 straight above the wiper (pin 2, x -1.75), pin 2 drops to GND
export const BTN_Y = 3 // MUTE / SOLO row
export const BTN_DX = 5 // MUTE at x - 5, SOLO at x + 5
export const ENC_Y = 19 // encoder footprint origin
export const ENC_SHAFT_Y = ENC_Y + 0.25 // PEC11L shaft centre (0.25 mm off its footprint origin)
export const ENC_SHAFT_D = 6
export const BTN_STEM_D = 3.2 // TE STEP: plunger tapers 3.51 -> 2.89 mm; ~3.2 mm where it passes the plate

// Two key groups, each a single centred column (v0.7.2):
//   NAVIGATE  beside the screen, centred on it and within its height:          BANK < / BANK > / MODE
//   TRANSPORT beside strip 4, centred on the controls:  LOOP / REC / STOP / PLAY / SHIFT (SHIFT nearest the hand)
// The column sits just clear of the display's folded FPC (x > 47 on the main board).
export type KeyDef = { net: string; label: string; x: number; y: number }
export const KEY_COL_X = 55.2
export const NAV: KeyDef[] = [
  { net: "T_BANK_L", label: "< BANK", x: KEY_COL_X, y: 61.5 },
  { net: "T_BANK_R", label: "BANK >", x: KEY_COL_X, y: 49.0 },
  { net: "T_MODE", label: "MODE", x: KEY_COL_X, y: 36.5 },
]
const TP_C = -22.6 // centre of the control area (fader slot bottom .. encoder dials)
const TP_P = 12.5 // key pitch (labels sit left of the keys)
export const TP_X = [KEY_COL_X, KEY_COL_X]
export const TRANSPORT: KeyDef[] = [
  { net: "T_LOOP", label: "LOOP", x: KEY_COL_X, y: TP_C + 2 * TP_P },
  { net: "T_REC", label: "REC", x: KEY_COL_X, y: TP_C + TP_P },
  { net: "T_STOP", label: "STOP", x: KEY_COL_X, y: TP_C },
  { net: "T_PLAY", label: "PLAY", x: KEY_COL_X, y: TP_C - TP_P },
  { net: "T_SHIFT", label: "SHIFT", x: KEY_COL_X, y: TP_C - 2 * TP_P },
]

// RESET / BOOT: service only (USB firmware updates don't need them). Small switches in the rear band,
// reached through 1.5 mm pinholes in the header strip, between the subtitle and the version text.
export const RST_XY: [number, number] = [9, 72.8]
export const BOOT_XY: [number, number] = [17.5, 72.8]
export const DISPLAY_Z = TOP_GAP - 0.15 - 2.08 // panel underside above the main board: 5.77

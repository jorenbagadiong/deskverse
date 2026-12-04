/**
 * A 3×5 pixel font for the door plaques ("SCOUT · RESEARCH"). Uppercase
 * letters, digits, space, "·", "&" and "!". Unknown characters draw nothing.
 */
import { set, type Grid } from "../office-sprites/raster"

const GLYPHS: Record<string, string> = {
  A: "010101111101101",
  B: "110101110101110",
  C: "011100100100011",
  D: "110101101101110",
  E: "111100110100111",
  F: "111100110100100",
  G: "011100101101011",
  H: "101101111101101",
  I: "111010010010111",
  J: "001001001101010",
  K: "101101110101101",
  L: "100100100100111",
  M: "101111111101101",
  N: "110101101101101",
  O: "010101101101010",
  P: "110101110100100",
  Q: "010101101110011",
  R: "110101110101101",
  S: "011100010001110",
  T: "111010010010010",
  U: "101101101101111",
  V: "101101101101010",
  W: "101101111111101",
  X: "101101010101101",
  Y: "101101010010010",
  Z: "111001010100111",
  "0": "111101101101111",
  "1": "010110010010111",
  "2": "110001010100111",
  "3": "110001010001110",
  "4": "101101111001001",
  "5": "111100110001110",
  "6": "011100111101111",
  "7": "111001010010010",
  "8": "111101111101111",
  "9": "111101111001110",
  "·": "000000010000000",
  "&": "010101010101011",
  "!": "010010010000010",
  " ": "000000000000000",
}

export const GLYPH_W = 3
export const GLYPH_H = 5

/** Width in pixels of a string (glyphs plus one-pixel gaps). */
export const textWidth = (text: string) =>
  Math.max(0, text.length * (GLYPH_W + 1) - 1)

export function drawText(
  g: Grid,
  text: string,
  x: number,
  y: number,
  index: number,
) {
  ;[...text.toUpperCase()].forEach((ch, i) => {
    const glyph = GLYPHS[ch]
    if (!glyph) return
    for (let p = 0; p < glyph.length; p++)
      if (glyph[p] === "1")
        set(
          g,
          x + i * (GLYPH_W + 1) + (p % GLYPH_W),
          y + Math.floor(p / GLYPH_W),
          index,
        )
  })
}

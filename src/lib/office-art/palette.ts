/**
 * World palette for the office art, in light and dark themes. Drawings use
 * the names below (as indices); the theme only swaps colors, so switching
 * themes repaints the same pixels. Private-office floors and rugs are tinted
 * from each employee's identity color.
 */
import { officeEmployees, type OfficeEmployeeId } from "@/config/office"

import { hexToRgba, type Palette } from "../office-sprites/raster"

export type Theme = "light" | "dark"

type Pair = readonly [light: string, dark: string]
type Color =
  | Pair
  | readonly [light: string, dark: string, alpha: number, darkAlpha: number]

const BASE = {
  outline: ["#2b2230", "#141019"],
  hall: ["#ebdfc8", "#4b4339"],
  hall2: ["#e3d5bb", "#443d34"],
  grout: ["#d8c8aa", "#3d362e"],
  pantry: ["#f4f2ec", "#5a5c63"],
  pantry2: ["#e4e2db", "#50525a"],
  carpet: ["#93a6c4", "#3d4b67"],
  carpet2: ["#889bba", "#374460"],
  wood: ["#cf9761", "#7b5436"],
  wood2: ["#c08954", "#6e4b30"],
  woodSeam: ["#ab7543", "#5d3f28"],
  recep: ["#dfe3ec", "#4b5262"],
  recep2: ["#d3d8e2", "#444b5a"],
  baseTop: ["#f3e9d7", "#5e5448"],
  baseL: ["#c2b293", "#332d28"],
  baseR: ["#ab9b7d", "#29241f"],
  glass: ["#cfe8ff", "#9fd0ff", 70, 46],
  glassHi: ["#ffffff", "#e0f0ff", 150, 90],
  frame: ["#ffffff", "#cfd6e4"],
  frameShade: ["#d6dbe5", "#8f99ad"],
  woodT: ["#c98d57", "#a06f42"],
  woodL: ["#a9723f", "#845a33"],
  woodR: ["#8f5f33", "#6e4a29"],
  deskT: ["#ecdcc2", "#a08a6f"],
  deskL: ["#c9b394", "#7e6b55"],
  deskR: ["#b29b7b", "#6c5a46"],
  metalT: ["#c3cad6", "#9aa3b2"],
  metalL: ["#a1a9b8", "#7d8696"],
  metalR: ["#868f9f", "#666f7f"],
  darkT: ["#3a4050", "#3a4050"],
  darkL: ["#2b303c", "#2b303c"],
  darkR: ["#20242d", "#20242d"],
  whiteT: ["#f6f7fa", "#d5d8df"],
  whiteL: ["#dfe2e9", "#b9bdc7"],
  whiteR: ["#c8ccd6", "#a2a7b2"],
  leaf: ["#57b874", "#3f9a5c"],
  leafD: ["#3c9558", "#2d7746"],
  leafL: ["#8fd99f", "#62b878"],
  potT: ["#e3966a", "#b9774f"],
  potL: ["#c67a4f", "#9a613f"],
  potR: ["#a86440", "#7e4f33"],
  paper: ["#fbfaf6", "#e6e4dc"],
  paperD: ["#e4e1d8", "#c9c6bc"],
  boxT: ["#d6a467", "#b88a52"],
  boxL: ["#b9864d", "#9a6f3e"],
  boxR: ["#9d6f3c", "#7f5a31"],
  chairT: ["#56607a", "#4a536a"],
  chairL: ["#454e65", "#3b4357"],
  chairR: ["#383f52", "#2f3546"],
  sofaT: ["#6878e6", "#5463c9"],
  sofaL: ["#5262cc", "#4251b0"],
  sofaR: ["#4352b0", "#364394"],
  red: ["#e0304a", "#ff5c70"],
  green: ["#22c55e", "#4ade80"],
  amber: ["#f59e0b", "#fbbf24"],
  sky: ["#9fd8ff", "#1f2c52"],
  sky2: ["#ffe2b0", "#3a4a80"],
  star: ["#ffffff", "#fff3c4"],
  text: ["#2b2230", "#f4f1ea"],
  plaque: ["#ffffff", "#262b38"],
  plaqueEdge: ["#cfd5e1", "#5b6478"],
  water: ["#8fd3ff", "#5fb8f0"],
  waterD: ["#5fb2ea", "#3f93cf"],
  screenOff: ["#3a4458", "#2a3244"],
  glowTeal: ["#2dd4bf", "#2dd4bf"],
  glowPurple: ["#c084fc", "#c084fc"],
  glowOrange: ["#fb923c", "#fb923c"],
  glowBlue: ["#60a5fa", "#60a5fa"],
  glowViolet: ["#a78bfa", "#a78bfa"],
  glowCoral: ["#fb7185", "#fb7185"],
  glowGold: ["#fbbf24", "#fbbf24"],
  greenScreen: ["#38c96a", "#2fa85a"],
  greenScreenD: ["#2ea85a", "#258a4a"],
} satisfies Record<string, Color>

type BaseName = keyof typeof BASE
type EmployeeColor =
  | `floor-${OfficeEmployeeId}`
  | `floor2-${OfficeEmployeeId}`
  | `rug-${OfficeEmployeeId}`
  | `rugD-${OfficeEmployeeId}`
export type ColorName = BaseName | EmployeeColor

/** Mixes two hex colors (t = share of b). */
function mix(a: string, b: string, t: number) {
  const ca = hexToRgba(a)
  const cb = hexToRgba(b)
  const c = [0, 1, 2].map((i) => Math.round(ca[i] * (1 - t) + cb[i] * t))
  return `#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`
}

function employeeColors(): Record<EmployeeColor, Color> {
  const out = {} as Record<EmployeeColor, Color>
  for (const e of officeEmployees) {
    out[`floor-${e.id}`] = [
      mix(BASE.hall[0], e.glow, 0.22),
      mix(BASE.hall[1], e.glow, 0.18),
    ]
    out[`floor2-${e.id}`] = [
      mix(BASE.hall2[0], e.glow, 0.28),
      mix(BASE.hall2[1], e.glow, 0.22),
    ]
    out[`rug-${e.id}`] = [
      mix("#ffffff", e.glow, 0.55),
      mix("#2a2433", e.glow, 0.45),
    ]
    out[`rugD-${e.id}`] = [
      mix("#ffffff", e.glow, 0.75),
      mix("#2a2433", e.glow, 0.6),
    ]
  }
  return out
}

const COLORS: Record<ColorName, Color> = { ...BASE, ...employeeColors() }

/** Palette index for every color name (0 is transparent). */
export const C = Object.fromEntries(
  Object.keys(COLORS).map((name, i) => [name, i + 1]),
) as Record<ColorName, number>

const cache = new Map<Theme, Palette>()

export function worldPalette(theme: Theme): Palette {
  const hit = cache.get(theme)
  if (hit) return hit
  const palette: (readonly [number, number, number, number])[] = [[0, 0, 0, 0]]
  for (const [name, color] of Object.entries(COLORS) as [ColorName, Color][]) {
    const dark = theme === "dark"
    const alpha = color.length === 4 ? (dark ? color[3] : color[2]) : 255
    palette[C[name]] = hexToRgba(dark ? color[1] : color[0], alpha)
  }
  cache.set(theme, palette)
  return palette
}

/** Identity glow color name for an employee (screens, chair accents). */
export const GLOW: Record<OfficeEmployeeId, ColorName> = {
  scout: "glowTeal",
  quill: "glowPurple",
  pixel: "glowOrange",
  vera: "glowBlue",
  tempo: "glowViolet",
  relay: "glowCoral",
  ledger: "glowGold",
}

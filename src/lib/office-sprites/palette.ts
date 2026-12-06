/**
 * Character palettes: one palette per employee, indexed by the keys below.
 * The pixel drawings only ever use keys, so recoloring (palette swaps) never
 * changes a single pixel's position. Identity colors are the bright,
 * dark-theme `--identity-*` tokens (checked in tests/sprites.test.ts).
 */
import type { OfficeEmployeeId } from "@/config/office"

import { hexToRgba, type Palette } from "./raster"

/** Palette indices used by character sprites. 0 is transparent. */
export const K = {
  outline: 1,
  skin: 2,
  skinShade: 3,
  blush: 4,
  eye: 5,
  eyeHi: 6,
  mouth: 7,
  hair: 8,
  hairShade: 9,
  hairHi: 10,
  shirt: 11,
  shirtShade: 12,
  collar: 13,
  collarShade: 14,
  outer: 15,
  outerShade: 16,
  tie: 17,
  pants: 18,
  pantsShade: 19,
  shoes: 20,
  accent: 21,
  accentShade: 22,
  glasses: 23,
  lanyard: 24,
  prop: 25,
  propShade: 26,
  propHi: 27,
  shadow: 28,
  white: 29,
  sweat: 30,
  /** Handoff folder (carry animation) and coffee mug (drink animation). */
  folder: 31,
  folderShade: 32,
  coffee: 33,
  /** The folder's highlight (Phase 3: it reads at 1×). */
  folderHi: 34,
} as const

export type ColorKey = keyof typeof K

/** Soft plum outline instead of pure black. */
export const OUTLINE = "#2b2230"

type Colors = Partial<Record<ColorKey, string>>

const SKIN = {
  light: { skin: "#ffdcbf", skinShade: "#eab08e" },
  warm: { skin: "#f6c49c", skinShade: "#d9996f" },
  tan: { skin: "#d9a06e", skinShade: "#b57c4c" },
  deep: { skin: "#9c6440", skinShade: "#7a4a2d" },
} as const

const BASE: Colors = {
  outline: OUTLINE,
  blush: "#f28b8b",
  eye: OUTLINE,
  eyeHi: "#ffffff",
  mouth: "#a8434f",
  collar: "#f6f6fa",
  collarShade: "#d4d6e1",
  pants: "#3a4563",
  pantsShade: "#2b334a",
  shoes: "#2b2230",
  glasses: "#5b5170",
  white: "#ffffff",
  sweat: "#8fd3ff",
  folder: "#ffcc33",
  folderShade: "#e09a12",
  folderHi: "#fff4c4",
  coffee: "#6b3f2a",
}

/** Per-employee colors. Shirts use the bright identity colors. */
const EMPLOYEE: Record<OfficeEmployeeId, Colors> = {
  scout: {
    ...SKIN.warm,
    hair: "#7a4b2a",
    hairShade: "#5a341c",
    hairHi: "#a06a42",
    shirt: "#2dd4bf",
    shirtShade: "#1c9e8f",
    accent: "#0f8f83",
    accentShade: "#0a6a61",
    prop: "#c9d6e3",
    propShade: "#8a5a35",
    propHi: "#ffffff",
  },
  quill: {
    ...SKIN.light,
    hair: "#2e2638",
    hairShade: "#1e1826",
    hairHi: "#4f4462",
    shirt: "#c084fc",
    shirtShade: "#9b5fd8",
    accent: "#c084fc",
    accentShade: "#9b5fd8",
    prop: "#7c3aed",
    propShade: "#5b21b6",
    propHi: "#f6f6fa",
  },
  pixel: {
    ...SKIN.tan,
    hair: "#3b2a22",
    hairShade: "#271b15",
    hairHi: "#5c4235",
    shirt: "#fb923c",
    shirtShade: "#d46f1f",
    accent: "#3b4252",
    accentShade: "#262b36",
    prop: "#2f3440",
    propShade: "#1c2028",
    propHi: "#8fd3ff",
  },
  vera: {
    ...SKIN.light,
    hair: "#d9dce6",
    hairShade: "#aeb3c2",
    hairHi: "#f6f7fb",
    shirt: "#f6f6fa",
    shirtShade: "#d4d6e1",
    outer: "#60a5fa",
    outerShade: "#3d80d6",
    lanyard: "#1d5fc4",
    prop: "#a0703f",
    propShade: "#7a5230",
    propHi: "#f6f6fa",
  },
  tempo: {
    ...SKIN.deep,
    hair: "#262a33",
    hairShade: "#16191f",
    hairHi: "#434a58",
    shirt: "#a78bfa",
    shirtShade: "#8468db",
    accent: "#e5e7eb",
    accentShade: "#9ca3af",
    prop: "#6d4fd1",
    propShade: "#4c33a6",
    propHi: "#f6f6fa",
  },
  relay: {
    ...SKIN.light,
    hair: "#e07a3a",
    hairShade: "#b85b24",
    hairHi: "#f5a066",
    shirt: "#fb7185",
    shirtShade: "#d64e64",
    accent: "#8a5a35",
    accentShade: "#64401f",
    prop: "#c9965b",
    propShade: "#9c6f3c",
    propHi: "#f1d3a6",
  },
  ledger: {
    ...SKIN.warm,
    hair: "#9097a3",
    hairShade: "#6e7480",
    hairHi: "#b9bec8",
    shirt: "#f6f6fa",
    shirtShade: "#d4d6e1",
    outer: "#fbbf24",
    outerShade: "#d69e0a",
    tie: "#d7263d",
    prop: "#2f3440",
    propShade: "#1c2028",
    propHi: "#fbbf24",
  },
}

/** Fallbacks so every key resolves for every employee. */
const DEFAULTS: Colors = {
  outer: "#475569",
  outerShade: "#334155",
  tie: "#d7263d",
  accent: "#475569",
  accentShade: "#334155",
  lanyard: "#475569",
}

export function characterPalette(id: OfficeEmployeeId): Palette {
  const colors = { ...DEFAULTS, ...BASE, ...EMPLOYEE[id] }
  const palette: (readonly [number, number, number, number])[] = [[0, 0, 0, 0]]
  for (const [key, index] of Object.entries(K) as [ColorKey, number][]) {
    if (key === "shadow") {
      palette[index] = [20, 16, 30, 70]
      continue
    }
    const hex = colors[key]
    palette[index] = hex ? hexToRgba(hex) : [255, 0, 255, 255]
  }
  return palette
}

/** The identity (shirt) color of each employee, for tests and UI accents. */
export const identityColor = (id: OfficeEmployeeId) =>
  EMPLOYEE[id].shirt === "#f6f6fa"
    ? (EMPLOYEE[id].outer as string)
    : (EMPLOYEE[id].shirt as string)

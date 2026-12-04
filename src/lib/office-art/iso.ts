/**
 * 2:1 isometric projection for the office (DV-002C): a floor tile is 32×16
 * pixels at 1×, one unit of height is 16 pixels. World units are tiles;
 * +x runs to the lower right, +z to the lower left, y is height.
 * Pure and unit-tested (tests/office-art.test.ts).
 */
import { OFFICE_BOUNDS } from "@/config/office"

export const TILE_W = 32
export const TILE_H = 16
export const UNIT_H = 16

/** Room above the back corner for tall things, and below for the base. */
const PAD = { top: 64, side: 20, bottom: 28 }

/** The whole world at 1×, in pixels. */
export const WORLD = {
  width:
    (OFFICE_BOUNDS.x1 -
      OFFICE_BOUNDS.x0 +
      OFFICE_BOUNDS.z1 -
      OFFICE_BOUNDS.z0) *
      (TILE_W / 2) +
    PAD.side * 2,
  height:
    (OFFICE_BOUNDS.x1 -
      OFFICE_BOUNDS.x0 +
      OFFICE_BOUNDS.z1 -
      OFFICE_BOUNDS.z0) *
      (TILE_H / 2) +
    PAD.top +
    PAD.bottom,
  /** Screen position of the floor's back corner (x0, z0). */
  originX: (OFFICE_BOUNDS.z1 - OFFICE_BOUNDS.z0) * (TILE_W / 2) + PAD.side,
  originY: PAD.top,
} as const

/** World point → world-pixel position at 1×. */
export function project(x: number, y: number, z: number): [number, number] {
  return [
    WORLD.originX + (x - z) * (TILE_W / 2),
    WORLD.originY + (x + z) * (TILE_H / 2) - y * UNIT_H,
  ]
}

/** World-pixel position → floor point (y = 0). */
export function unproject(px: number, py: number): [number, number] {
  const a = (px - WORLD.originX) / (TILE_W / 2) // x - z
  const b = (py - WORLD.originY) / (TILE_H / 2) // x + z
  return [(a + b) / 2, (b - a) / 2]
}

/**
 * Painter's-algorithm depth: larger is nearer the viewer. Things on the
 * floor are ordered by x + z; ties are broken by the bias.
 */
export const depthOf = (x: number, z: number, bias = 0) => x + z + bias

/** Something drawn in depth order. */
export type Drawable = { depth: number; id: string }

/** Stable depth sort (equal depths keep their input order). */
export function sortByDepth<T extends Drawable>(items: readonly T[]): T[] {
  return items
    .map((item, i) => ({ item, i }))
    .sort((a, b) => a.item.depth - b.item.depth || a.i - b.i)
    .map(({ item }) => item)
}

export type Rect = { x: number; y: number; w: number; h: number }

/** Screen rectangle (1×) covering a footprint up to a height. */
export function footprintRect(
  x: number,
  z: number,
  w: number,
  d: number,
  height: number,
): Rect {
  const corners = [
    project(x, 0, z),
    project(x + w, 0, z),
    project(x, 0, z + d),
    project(x + w, 0, z + d),
    project(x, height, z),
    project(x + w, height, z + d),
    project(x + w, height, z),
    project(x, height, z + d),
  ]
  const xs = corners.map((c) => c[0])
  const ys = corners.map((c) => c[1])
  const x0 = Math.floor(Math.min(...xs)) - 1
  const y0 = Math.floor(Math.min(...ys)) - 1
  return {
    x: x0,
    y: y0,
    w: Math.ceil(Math.max(...xs)) + 2 - x0,
    h: Math.ceil(Math.max(...ys)) + 2 - y0,
  }
}

export const rectsOverlap = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

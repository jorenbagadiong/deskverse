/**
 * Indexed pixel grids: the drawing surface for every sprite and piece of
 * office art. A grid stores palette indices (0 = transparent), so the same
 * drawing can be recolored per employee or theme and stays deterministic.
 * No DOM: unit-tested in tests/sprites.test.ts.
 */

export type Grid = { w: number; h: number; px: Uint8Array }

export const createGrid = (w: number, h: number): Grid => ({
  w,
  h,
  px: new Uint8Array(w * h),
})

export function set(g: Grid, x: number, y: number, index: number) {
  if (index === 0) return
  const xi = Math.round(x)
  const yi = Math.round(y)
  if (xi < 0 || yi < 0 || xi >= g.w || yi >= g.h) return
  g.px[yi * g.w + xi] = index
}

export const get = (g: Grid, x: number, y: number) =>
  x < 0 || y < 0 || x >= g.w || y >= g.h ? 0 : g.px[y * g.w + x]

export function fillRect(
  g: Grid,
  x: number,
  y: number,
  w: number,
  h: number,
  index: number,
) {
  for (let yy = y; yy < y + h; yy++)
    for (let xx = x; xx < x + w; xx++) set(g, xx, yy, index)
}

/**
 * Stamps a string template. Each character maps through `keys` to a palette
 * index; characters missing from `keys` (such as ".") are transparent.
 */
export function stamp(
  g: Grid,
  rows: readonly string[],
  ox: number,
  oy: number,
  keys: Readonly<Record<string, number>>,
) {
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      const index = keys[row[x]]
      if (index) set(g, ox + x, oy + y, index)
    }
  })
}

/** Copies the non-transparent pixels of `src` onto `g` at (ox, oy). */
export function blit(g: Grid, src: Grid, ox: number, oy: number) {
  for (let y = 0; y < src.h; y++)
    for (let x = 0; x < src.w; x++) {
      const index = src.px[y * src.w + x]
      if (index) set(g, ox + x, oy + y, index)
    }
}

/** Left-right mirror (SE → SW, NE → NW). */
export function mirror(g: Grid): Grid {
  const out = createGrid(g.w, g.h)
  for (let y = 0; y < g.h; y++)
    for (let x = 0; x < g.w; x++)
      out.px[y * g.w + (g.w - 1 - x)] = g.px[y * g.w + x]
  return out
}

/**
 * Outlines every opaque region: transparent pixels that touch an opaque one
 * (4-neighbours) become `index`. Used for prop silhouettes.
 */
export function outline(g: Grid, index: number, inside?: Set<number>) {
  const copy = g.px.slice()
  for (let y = 0; y < g.h; y++)
    for (let x = 0; x < g.w; x++) {
      if (copy[y * g.w + x]) continue
      const touches = [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ].some(([dx, dy]) => {
        const v =
          x + dx < 0 || y + dy < 0 || x + dx >= g.w || y + dy >= g.h
            ? 0
            : copy[(y + dy) * g.w + x + dx]
        return v !== 0 && v !== index && (!inside || inside.has(v))
      })
      if (touches) g.px[y * g.w + x] = index
    }
}

/**
 * Scanline polygon fill with integer pixel centers, no anti-aliasing, so
 * isometric shapes stay crisp at every zoom.
 */
export function fillPolygon(
  g: Grid,
  points: readonly (readonly [number, number])[],
  index: number,
) {
  const ys = points.map((p) => p[1])
  const minY = Math.max(0, Math.floor(Math.min(...ys)))
  const maxY = Math.min(g.h - 1, Math.ceil(Math.max(...ys)))
  for (let y = minY; y <= maxY; y++) {
    const cy = y + 0.5
    const xs: number[] = []
    for (let i = 0; i < points.length; i++) {
      const [x1, y1] = points[i]
      const [x2, y2] = points[(i + 1) % points.length]
      if ((y1 <= cy && y2 > cy) || (y2 <= cy && y1 > cy))
        xs.push(x1 + ((cy - y1) / (y2 - y1)) * (x2 - x1))
    }
    xs.sort((a, b) => a - b)
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const from = Math.max(0, Math.ceil(xs[i] - 0.5))
      const to = Math.min(g.w - 1, Math.floor(xs[i + 1] - 0.5))
      for (let x = from; x <= to; x++) g.px[y * g.w + x] = index
    }
  }
}

/** A palette: index → RGBA (0 is always transparent). */
export type Palette = readonly (readonly [number, number, number, number])[]

export function hexToRgba(hex: string, alpha = 255) {
  const v = hex.replace("#", "")
  return [
    parseInt(v.slice(0, 2), 16),
    parseInt(v.slice(2, 4), 16),
    parseInt(v.slice(4, 6), 16),
    alpha,
  ] as const
}

/** Indexed grid → RGBA bytes (ImageData layout). */
export function toRgba(g: Grid, palette: Palette): Uint8ClampedArray {
  const out = new Uint8ClampedArray(g.w * g.h * 4)
  for (let i = 0; i < g.px.length; i++) {
    const c = palette[g.px[i]]
    if (!c || g.px[i] === 0) continue
    out[i * 4] = c[0]
    out[i * 4 + 1] = c[1]
    out[i * 4 + 2] = c[2]
    out[i * 4 + 3] = c[3]
  }
  return out
}

/** FNV-1a over bytes: a cheap fingerprint for determinism tests. */
export function fingerprint(bytes: ArrayLike<number>) {
  let h = 0x811c9dc5
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i]
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, "0")
}

/**
 * Isometric drawing primitives on an indexed grid: boxes, vertical plates,
 * lines and dots in world coordinates. A painter covers one screen
 * rectangle (1× world pixels); everything is crisp (no anti-aliasing).
 */
import {
  createGrid,
  fillPolygon,
  set,
  type Grid,
} from "../office-sprites/raster"

import { project, type Rect } from "./iso"

/** Top, left (+z face) and right (+x face) colors of a box. */
export type Faces = readonly [top: number, left: number, right: number]

export class Painter {
  readonly g: Grid
  constructor(readonly rect: Rect) {
    this.g = createGrid(rect.w, rect.h)
  }

  /** World point → grid pixel. */
  p(x: number, y: number, z: number): [number, number] {
    const [px, py] = project(x, y, z)
    return [px - this.rect.x, py - this.rect.y]
  }

  poly(points: [number, number, number][], index: number) {
    fillPolygon(
      this.g,
      points.map(([x, y, z]) => this.p(x, y, z)),
      index,
    )
  }

  /** Axis-aligned box from (x, y0, z) to (x + w, y0 + h, z + d). */
  box(
    x: number,
    z: number,
    w: number,
    d: number,
    y0: number,
    h: number,
    faces: Faces,
  ) {
    const y1 = y0 + h
    const [top, left, right] = faces
    if (h > 0) {
      this.poly(
        [
          [x, y0, z + d],
          [x + w, y0, z + d],
          [x + w, y1, z + d],
          [x, y1, z + d],
        ],
        left,
      )
      this.poly(
        [
          [x + w, y0, z],
          [x + w, y0, z + d],
          [x + w, y1, z + d],
          [x + w, y1, z],
        ],
        right,
      )
    }
    this.poly(
      [
        [x, y1, z],
        [x + w, y1, z],
        [x + w, y1, z + d],
        [x, y1, z + d],
      ],
      top,
    )
  }

  /** A vertical plate in the plane z = const (faces ±z), from x to x + w. */
  plateZ(
    x: number,
    z: number,
    w: number,
    y0: number,
    h: number,
    index: number,
  ) {
    this.poly(
      [
        [x, y0, z],
        [x + w, y0, z],
        [x + w, y0 + h, z],
        [x, y0 + h, z],
      ],
      index,
    )
  }

  /** A vertical plate in the plane x = const (faces ±x), from z to z + d. */
  plateX(
    x: number,
    z: number,
    d: number,
    y0: number,
    h: number,
    index: number,
  ) {
    this.poly(
      [
        [x, y0, z],
        [x, y0, z + d],
        [x, y0 + h, z + d],
        [x, y0 + h, z],
      ],
      index,
    )
  }

  /** Flat floor quad (rugs, zones), slightly above the floor. */
  flat(x: number, z: number, w: number, d: number, index: number, y = 0.01) {
    this.poly(
      [
        [x, y, z],
        [x + w, y, z],
        [x + w, y, z + d],
        [x, y, z + d],
      ],
      index,
    )
  }

  dot(x: number, y: number, z: number, index: number) {
    const [px, py] = this.p(x, y, z)
    set(this.g, Math.floor(px), Math.floor(py), index)
  }

  /** Pixel offset from a projected point (for small hand-placed details). */
  px(x: number, y: number, z: number, dx: number, dy: number, index: number) {
    const [px, py] = this.p(x, y, z)
    set(this.g, Math.floor(px) + dx, Math.floor(py) + dy, index)
  }

  line(
    a: [number, number, number],
    b: [number, number, number],
    index: number,
  ) {
    const [x0, y0] = this.p(...a).map(Math.round)
    const [x1, y1] = this.p(...b).map(Math.round)
    const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1)
    for (let i = 0; i <= steps; i++)
      set(
        this.g,
        Math.round(x0 + ((x1 - x0) * i) / steps),
        Math.round(y0 + ((y1 - y0) * i) / steps),
        index,
      )
  }

  /** Filled ellipse in screen space around a projected point. */
  blob(x: number, y: number, z: number, rx: number, ry: number, index: number) {
    const [cx, cy] = this.p(x, y, z)
    for (let dy = -Math.ceil(ry); dy <= Math.ceil(ry); dy++)
      for (let dx = -Math.ceil(rx); dx <= Math.ceil(rx); dx++)
        if ((dx / rx) ** 2 + (dy / ry) ** 2 <= 1)
          set(this.g, Math.floor(cx + dx), Math.floor(cy + dy), index)
  }
}

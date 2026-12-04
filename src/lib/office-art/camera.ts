/**
 * Camera for the 2D office: a center point in world pixels (1×) and a
 * whole-number zoom, so every world pixel is an exact square of screen
 * pixels (nearest-neighbour, always sharp). No rotation: flat sprites have
 * one viewing angle. Pure and unit-tested (tests/office-art.test.ts).
 */
import { OFFICE_BOUNDS, ROOMS, type ViewMode } from "@/config/office"

import { footprintRect, WORLD, type Rect } from "./iso"

export type Camera = { cx: number; cy: number; zoom: number }

export const MIN_ZOOM = 1
export const MAX_ZOOM = 6

/** Screen rectangle (1×) a view must show. */
export function viewRect(view: ViewMode): Rect {
  if (view === "office") {
    const { x0, x1, z0, z1 } = OFFICE_BOUNDS
    return footprintRect(x0, z0, x1 - x0, z1 - z0, 2.2)
  }
  const b = ROOMS[view].bounds
  return footprintRect(b.x0, b.z0, b.x1 - b.x0, b.z1 - b.z0, 1.8)
}

export const clampZoom = (zoom: number) =>
  Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(zoom)))

/** The largest whole-number zoom that fits a rectangle (at least 1×). */
export function fitZoom(
  rect: Rect,
  width: number,
  height: number,
  margin = 1.04,
) {
  return clampZoom(
    Math.floor(Math.min(width / (rect.w * margin), height / (rect.h * margin))),
  )
}

/** Camera that frames a view. */
export function frameView(
  view: ViewMode,
  width: number,
  height: number,
): Camera {
  const rect = viewRect(view)
  return {
    cx: rect.x + rect.w / 2,
    cy: rect.y + rect.h / 2,
    zoom: fitZoom(rect, width, height),
  }
}

/** Keeps the center within the world so the office never leaves the view. */
export function clampCamera(
  cam: Camera,
  width: number,
  height: number,
): Camera {
  const halfW = width / 2 / cam.zoom
  const halfH = height / 2 / cam.zoom
  const clampAxis = (c: number, size: number, half: number) =>
    half * 2 >= size ? size / 2 : Math.min(size - half, Math.max(half, c))
  return {
    zoom: cam.zoom,
    cx: clampAxis(cam.cx, WORLD.width, halfW),
    cy: clampAxis(cam.cy, WORLD.height, halfH),
  }
}

/** World pixel → screen (CSS) pixel. */
export function worldToScreen(
  cam: Camera,
  width: number,
  height: number,
  wx: number,
  wy: number,
): [number, number] {
  return [
    (wx - cam.cx) * cam.zoom + width / 2,
    (wy - cam.cy) * cam.zoom + height / 2,
  ]
}

/** Screen (CSS) pixel → world pixel. */
export function screenToWorld(
  cam: Camera,
  width: number,
  height: number,
  sx: number,
  sy: number,
): [number, number] {
  return [
    (sx - width / 2) / cam.zoom + cam.cx,
    (sy - height / 2) / cam.zoom + cam.cy,
  ]
}

/**
 * Zooms one whole step in or out, keeping the world point under the
 * pointer (or the view center) where it is on screen.
 */
export function zoomStep(
  cam: Camera,
  direction: 1 | -1,
  width: number,
  height: number,
  anchor: [number, number] = [width / 2, height / 2],
): Camera {
  const zoom = clampZoom(cam.zoom + direction)
  if (zoom === cam.zoom) return cam
  const [wx, wy] = screenToWorld(cam, width, height, anchor[0], anchor[1])
  return clampCamera(
    {
      zoom,
      cx: wx - (anchor[0] - width / 2) / zoom,
      cy: wy - (anchor[1] - height / 2) / zoom,
    },
    width,
    height,
  )
}

/** Pans by a screen-pixel drag. */
export function pan(
  cam: Camera,
  dx: number,
  dy: number,
  width: number,
  height: number,
) {
  return clampCamera(
    { ...cam, cx: cam.cx - dx / cam.zoom, cy: cam.cy - dy / cam.zoom },
    width,
    height,
  )
}

/** Focus on an employee: center on them, one step closer than the view. */
export function focusCamera(
  view: ViewMode,
  width: number,
  height: number,
  point: [number, number],
): Camera {
  const base = frameView(view, width, height)
  return clampCamera(
    { zoom: clampZoom(base.zoom + 1), cx: point[0], cy: point[1] - 12 },
    width,
    height,
  )
}

/** Device-pixel factor: whole numbers only, capped at 2 (a 3× screen does 2×). */
export const pixelRatio = (dpr: number) =>
  Math.min(2, Math.max(1, Math.floor(dpr || 1)))

/** Moves a camera toward a goal (exponential ease); snaps when close. */
export function easeCamera(
  cam: Camera,
  goal: Camera,
  dt: number,
  instant: boolean,
): Camera {
  if (instant) return goal
  const k = 1 - Math.exp(-10 * dt)
  const next = {
    zoom: goal.zoom,
    cx: cam.cx + (goal.cx - cam.cx) * k,
    cy: cam.cy + (goal.cy - cam.cy) * k,
  }
  return Math.abs(next.cx - goal.cx) < 0.2 && Math.abs(next.cy - goal.cy) < 0.2
    ? goal
    : next
}

export const sameCamera = (a: Camera, b: Camera) =>
  a.zoom === b.zoom && a.cx === b.cx && a.cy === b.cy

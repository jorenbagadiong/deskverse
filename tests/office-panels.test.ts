import { describe, expect, it } from "vitest"

import { project } from "@/lib/office-art/iso"
import {
  clampCamera,
  easeCamera,
  sameCamera,
  focusCamera,
  frameView,
  freeArea,
  NO_INSETS,
  viewRect,
  worldToScreen,
  zoomStep,
  type Insets,
} from "@/lib/office-art/camera"
import {
  defaultPanels,
  followTarget,
  layoutFor,
  panelsFor,
  parseChoices,
} from "@/lib/office-panels"
import { WORLD } from "@/lib/office-art/iso"

/**
 * The full-screen office (DV-002C Phase 3): panel defaults by width, the
 * owner's session choices, the camera's free area between panels, and the
 * Follow handoffs target.
 */

/** Panels as they sit at 1920×1023 (the window minus the header). */
const OPEN: Insets = { top: 56, right: 330, bottom: 60, left: 330 }
const COLLAPSED: Insets = { top: 56, right: 68, bottom: 60, left: 68 }

describe("panel defaults by width", () => {
  it.each([
    [1920, "wide", "expanded", "expanded"],
    [1280, "wide", "expanded", "expanded"],
    [1279, "medium", "collapsed", "collapsed"],
    [768, "medium", "collapsed", "collapsed"],
    [767, "narrow", "hidden", "hidden"],
    [375, "narrow", "hidden", "hidden"],
  ] as const)("%i px: %s", (width, layout, team, activity) => {
    expect(layoutFor(width)).toBe(layout)
    expect(defaultPanels(width)).toEqual({ layout, team, activity })
  })

  it("the owner's choices win for the session (side layouts only)", () => {
    expect(panelsFor(1920, { team: false })).toEqual({
      layout: "wide",
      team: "collapsed",
      activity: "expanded",
    })
    expect(panelsFor(1024, { activity: true })).toMatchObject({
      team: "collapsed",
      activity: "expanded",
    })
    // Phones always use bottom sheets.
    expect(panelsFor(375, { team: true, activity: true })).toMatchObject({
      team: "hidden",
      activity: "hidden",
    })
  })

  it("reads stored choices defensively", () => {
    expect(parseChoices('{"team":false,"activity":true}')).toEqual({
      team: false,
      activity: true,
    })
    expect(parseChoices('{"team":"yes"}')).toEqual({})
    expect(parseChoices("not json")).toEqual({})
    expect(parseChoices(null)).toEqual({})
  })
})

describe("camera in the free area between panels", () => {
  const W = 1920
  const H = 1023

  it("selection lands at the free area's centre, never under a panel", () => {
    for (const insets of [OPEN, COLLAPSED, NO_INSETS]) {
      for (const [x, z] of [
        [1, 1],
        [27, 1],
        [1, 19],
        [27, 19],
        [14, 10],
      ]) {
        const [wx, wy] = project(x, 0, z)
        const cam = focusCamera("office", W, H, [wx, wy], insets)
        const [sx, sy] = worldToScreen(cam, W, H, wx, wy)
        expect(Number.isInteger(cam.zoom)).toBe(true)
        expect(sx).toBeGreaterThanOrEqual(insets.left)
        expect(sx).toBeLessThanOrEqual(W - insets.right)
        expect(sy).toBeGreaterThanOrEqual(insets.top)
        expect(sy).toBeLessThanOrEqual(H - insets.bottom)
      }
    }
  })

  it("a selection in the middle is exactly centred in the free area", () => {
    const [wx, wy] = project(14, 0, 10)
    const cam = focusCamera("office", W, H, [wx, wy], OPEN)
    const free = freeArea(W, H, OPEN)
    const [sx] = worldToScreen(cam, W, H, wx, wy)
    expect(sx).toBeCloseTo(W / 2 + free.dx, 5)
  })

  it("Entire office fits the whole canvas: 2× at 1920×1080 with both panels open", () => {
    for (const insets of [OPEN, COLLAPSED, NO_INSETS]) {
      const cam = frameView("office", W, H, insets)
      expect(cam.zoom).toBe(2)
      // Framed in the whole canvas, centred on it.
      const r = viewRect("office")
      const [x0, y0] = worldToScreen(cam, W, H, r.x, r.y)
      const [x1, y1] = worldToScreen(cam, W, H, r.x + r.w, r.y + r.h)
      expect(x0).toBeGreaterThanOrEqual(-1)
      expect(x1).toBeLessThanOrEqual(W + 1)
      expect(y0).toBeGreaterThanOrEqual(-1)
      expect(y1).toBeLessThanOrEqual(H + 1)
      expect((x0 + x1) / 2).toBeCloseTo(W / 2, 0)
    }
    // A smaller window: still a whole step.
    expect(frameView("office", 1280, 743, OPEN).zoom).toBe(1)
  })

  it("room views still fit the free area between the panels", () => {
    const open = frameView("pantry", W, H, OPEN)
    const none = frameView("pantry", W, H, NO_INSETS)
    expect(open.zoom).toBeLessThanOrEqual(none.zoom)
    const r = viewRect("pantry")
    const [x0] = worldToScreen(open, W, H, r.x, r.y)
    const [x1] = worldToScreen(open, W, H, r.x + r.w, r.y)
    expect(x0).toBeGreaterThanOrEqual(OPEN.left - 1)
    expect(x1).toBeLessThanOrEqual(W - OPEN.right + 1)
  })

  it("a world smaller than the free area is centred in it, not the canvas", () => {
    const cam = clampCamera({ cx: 0, cy: 0, zoom: 1 }, W, H, OPEN)
    const [cx] = worldToScreen(cam, W, H, WORLD.width / 2, WORLD.height / 2)
    expect(cx).toBeCloseTo(OPEN.left + (W - OPEN.left - OPEN.right) / 2, 5)
  })

  it("easing toward a framed view always settles (no endless frame loop)", () => {
    for (const insets of [OPEN, COLLAPSED, NO_INSETS])
      for (const [w, h] of [
        [1920, 1023],
        [1440, 843],
        [1280, 743],
        [768, 967],
        [375, 610],
      ]) {
        // The renderer eases toward the clamped goal, clamping each step.
        const goal = clampCamera(
          frameView("office", w, h, insets),
          w,
          h,
          insets,
        )
        let cam = clampCamera({ cx: 0, cy: 0, zoom: goal.zoom }, w, h, insets)
        let steps = 0
        while (!sameCamera(cam, goal) && steps < 200) {
          cam = clampCamera(easeCamera(cam, goal, 1 / 60, false), w, h, insets)
          steps++
        }
        expect(sameCamera(cam, goal), `${w}×${h}`).toBe(true)
      }
  })

  it("zoom stays in whole steps with panels open", () => {
    let cam = frameView("office", W, H, OPEN)
    for (const d of [1, 1, -1, 1] as const) {
      cam = zoomStep(cam, d, W, H, undefined, OPEN)
      expect(Number.isInteger(cam.zoom)).toBe(true)
    }
  })
})

describe("Follow handoffs", () => {
  const handoffs = {
    quill: { id: 3, phase: "out" as const, stop: "hall:door-pixel" },
  }

  it("off: nobody to follow, so the camera never moves on its own", () => {
    expect(
      followTarget({ follow: false, selectedId: null, handoffs }),
    ).toBeNull()
  })

  it("on: follows the walker; a selection always takes priority", () => {
    expect(followTarget({ follow: true, selectedId: null, handoffs })).toBe(
      "quill",
    )
    expect(
      followTarget({ follow: true, selectedId: "scout", handoffs }),
    ).toBeNull()
    expect(
      followTarget({
        follow: true,
        selectedId: null,
        handoffs: {
          quill: { id: 3, phase: "celebrating", stop: "hall:door-pixel" },
        },
      }),
    ).toBeNull()
  })
})

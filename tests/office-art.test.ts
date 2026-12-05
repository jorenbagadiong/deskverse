import { describe, expect, it } from "vitest"

import { OFFICE_BOUNDS, ROOMS, type ViewMode } from "@/config/office"
import {
  clampCamera,
  fitZoom,
  focusCamera,
  frameView,
  MAX_ZOOM,
  pixelRatio,
  screenToWorld,
  viewRect,
  worldToScreen,
  zoomStep,
} from "@/lib/office-art/camera"
import {
  depthOf,
  project,
  sortByDepth,
  unproject,
  WORLD,
} from "@/lib/office-art/iso"
import {
  buildFloor,
  buildItems,
  buildPlaques,
  plaqueText,
} from "@/lib/office-art/scene"
import { getNode } from "@/lib/office-navigation"

const VIEWS: ViewMode[] = ["office", ...(Object.keys(ROOMS) as ViewMode[])]

describe("isometric projection", () => {
  it("uses 2:1 tiles of 32×16 pixels", () => {
    const [x0, y0] = project(0, 0, 0)
    const [x1, y1] = project(1, 0, 0)
    const [x2, y2] = project(0, 0, 1)
    expect([x1 - x0, y1 - y0]).toEqual([16, 8])
    expect([x2 - x0, y2 - y0]).toEqual([-16, 8])
    expect(project(0, 1, 0)[1]).toBe(y0 - 16)
  })

  it("round-trips floor points", () => {
    for (const [x, z] of [
      [0, 0],
      [3.5, 7.25],
      [28, 20],
    ]) {
      const [px, py] = project(x, 0, z)
      const [bx, bz] = unproject(px, py)
      expect(bx).toBeCloseTo(x)
      expect(bz).toBeCloseTo(z)
    }
  })

  it("keeps the whole floor inside the world canvas", () => {
    const { x0, x1, z0, z1 } = OFFICE_BOUNDS
    for (const [x, z] of [
      [x0, z0],
      [x1, z0],
      [x0, z1],
      [x1, z1],
    ]) {
      const [px, py] = project(x, 0, z)
      expect(px).toBeGreaterThanOrEqual(0)
      expect(px).toBeLessThanOrEqual(WORLD.width)
      expect(py).toBeGreaterThanOrEqual(0)
      expect(py).toBeLessThanOrEqual(WORLD.height)
    }
  })
})

describe("depth sorting", () => {
  it("draws things nearer the viewer later", () => {
    const sorted = sortByDepth([
      { id: "front", depth: depthOf(10, 10) },
      { id: "back", depth: depthOf(1, 1) },
      { id: "middle", depth: depthOf(5, 4) },
    ])
    expect(sorted.map((s) => s.id)).toEqual(["back", "middle", "front"])
  })

  it("keeps the input order for equal depths (stable)", () => {
    const sorted = sortByDepth([
      { id: "a", depth: 3 },
      { id: "b", depth: 3 },
      { id: "c", depth: 1 },
    ])
    expect(sorted.map((s) => s.id)).toEqual(["c", "a", "b"])
  })

  it("puts each desk in front of the person sitting at it", () => {
    const items = buildItems()
    for (const id of ["scout", "tempo"] as const) {
      const seat = getNode(`desk:${id}`)
      const desk = items.find((i) => i.id === `${id}:desk:0`)!
      expect(desk.depth).toBeGreaterThan(depthOf(seat.x, seat.z))
      // The office chair (facing the viewer) is behind its sitter.
      const chair = items.find((i) => i.id === `${id}:office-chair:0`)!
      expect(chair.depth).toBeLessThan(depthOf(seat.x, seat.z))
    }
  })

  it("puts a chair that faces away in front of its sitter", () => {
    const items = buildItems()
    const seat = getNode("gaming:1")
    const chair = items.find((i) => i.id === "lounge:gaming-chair:1")!
    expect(chair.depth).toBeGreaterThan(depthOf(seat.x, seat.z))
  })
})

describe("office art", () => {
  it("draws the floor and every item inside the world canvas", () => {
    const floor = buildFloor()
    expect([floor.w, floor.h]).toEqual([WORLD.width, WORLD.height])
    expect(floor.px.some((v) => v !== 0)).toBe(true)
    for (const item of buildItems()) {
      expect(item.rect.x, item.id).toBeGreaterThanOrEqual(0)
      expect(item.rect.y, item.id).toBeGreaterThanOrEqual(0)
      expect(item.rect.x + item.rect.w, item.id).toBeLessThanOrEqual(
        WORLD.width,
      )
      expect(item.rect.y + item.rect.h, item.id).toBeLessThanOrEqual(
        WORLD.height,
      )
      expect(
        item.grid.px.some((v) => v !== 0),
        item.id,
      ).toBe(true)
    }
  })

  it("labels every walled room with a plaque (drawn per frame, not in the static layer)", () => {
    expect(plaqueText("scout")).toBe("SCOUT · RESEARCH")
    expect(plaqueText("lounge")).toBe("LOUNGE")
    const ids = buildPlaques().map((i) => i.id)
    for (const room of Object.keys(ROOMS))
      if (room !== "operations") expect(ids).toContain(`plaque:${room}`)
    expect(buildItems().some((i) => i.id.startsWith("plaque:"))).toBe(false)
  })
})

describe("camera", () => {
  it("only uses whole-number zoom levels", () => {
    for (const [w, h] of [
      [360, 400],
      [768, 600],
      [1280, 700],
      [2560, 1400],
    ])
      for (const view of VIEWS) {
        const cam = frameView(view, w, h)
        expect(Number.isInteger(cam.zoom), view).toBe(true)
        expect(cam.zoom).toBeGreaterThanOrEqual(1)
        expect(cam.zoom).toBeLessThanOrEqual(MAX_ZOOM)
      }
  })

  it("fits the framed view inside the viewport whenever 1× allows", () => {
    for (const view of VIEWS) {
      const rect = viewRect(view)
      const zoom = fitZoom(rect, 1600, 900)
      if (zoom > 1) {
        expect(rect.w * zoom).toBeLessThanOrEqual(1600)
        expect(rect.h * zoom).toBeLessThanOrEqual(900)
      }
    }
  })

  it("zooms in further for a room than for the entire office", () => {
    const office = frameView("office", 1280, 700).zoom
    for (const room of ["scout", "pantry", "meeting"] as const)
      expect(frameView(room, 1280, 700).zoom).toBeGreaterThan(office)
  })

  it("keeps the point under the pointer still when zooming", () => {
    const cam = clampCamera({ cx: 400, cy: 240, zoom: 2 }, 1200, 700)
    const anchor: [number, number] = [900, 200]
    const before = screenToWorld(cam, 1200, 700, ...anchor)
    const next = zoomStep(cam, 1, 1200, 700, anchor)
    expect(next.zoom).toBe(3)
    const after = worldToScreen(next, 1200, 700, ...before)
    expect(after[0]).toBeCloseTo(anchor[0], 0)
    expect(after[1]).toBeCloseTo(anchor[1], 0)
  })

  it("stops at the zoom limits", () => {
    const max = { cx: 400, cy: 240, zoom: MAX_ZOOM }
    expect(zoomStep(max, 1, 800, 600)).toBe(max)
    const min = { cx: 400, cy: 240, zoom: 1 }
    expect(zoomStep(min, -1, 800, 600)).toBe(min)
  })

  it("focuses one step closer on a selected employee", () => {
    const point = project(3, 0, 2.5)
    const cam = focusCamera("office", 1280, 700, [point[0], point[1]])
    expect(cam.zoom).toBe(frameView("office", 1280, 700).zoom + 1)
  })

  it("caps device pixels at 2× in whole numbers", () => {
    expect(pixelRatio(1)).toBe(1)
    expect(pixelRatio(1.5)).toBe(1)
    expect(pixelRatio(2)).toBe(2)
    expect(pixelRatio(3)).toBe(2)
  })
})

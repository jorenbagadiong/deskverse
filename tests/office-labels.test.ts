import { describe, expect, it } from "vitest"

import { WALLED_ROOMS } from "@/config/office"
import {
  buildPlaques,
  plaqueAnchor,
  restingNameplates,
  RESTING_NODES,
} from "@/lib/office-art/scene"
import {
  estimateNameplate,
  hiddenPlaques,
  layoutNameplates,
  nameplateRect,
  overlaps,
  plaquesVisibleAt,
  type Rect,
} from "@/lib/office-labels"

/**
 * Labels never cover each other (DV-002C Phase 2 fixes): room plaques sit
 * where no resting nameplate reaches, overlapping nameplates are nudged
 * apart vertically, and a plaque a walker's nameplate passes over hides.
 */

const noOverlaps = (rects: Rect[]) => {
  for (let i = 0; i < rects.length; i++)
    for (let j = i + 1; j < rects.length; j++)
      if (overlaps(rects[i], rects[j])) return false
  return true
}

describe("nameplate layout", () => {
  it("leaves separate nameplates where they are", () => {
    const a = { id: "scout", rect: { x: 0, y: 0, w: 40, h: 18 } }
    const b = { id: "quill", rect: { x: 100, y: 0, w: 40, h: 18 } }
    expect(layoutNameplates([a, b])).toEqual({ scout: a.rect, quill: b.rect })
  })

  it("nudges overlapping nameplates apart vertically only", () => {
    const labels = ["scout", "quill", "pixel", "vera"].map((id, i) => ({
      id,
      rect: { x: 10 + i * 5, y: 50 + i, w: 42, h: 18 },
    }))
    const out = layoutNameplates(labels)
    expect(noOverlaps(Object.values(out))).toBe(true)
    for (const l of labels) {
      expect(out[l.id as keyof typeof out].x).toBe(l.rect.x)
      expect(out[l.id as keyof typeof out].y).toBeGreaterThanOrEqual(l.rect.y)
    }
    // Deterministic, whatever the input order.
    expect(layoutNameplates([...labels].reverse())).toEqual(out)
  })

  it("handles everyone standing on the same spot", () => {
    const same = ["a", "b", "c", "d", "e", "f", "g"].map((id) => ({
      id,
      rect: { x: 0, y: 0, w: 40, h: 18 },
    }))
    expect(noOverlaps(Object.values(layoutNameplates(same)))).toBe(true)
  })

  it("estimates a nameplate below the feet", () => {
    const size = estimateNameplate("Ledger")
    expect(size.w).toBeGreaterThan(40)
    expect(nameplateRect(100, 200, size)).toMatchObject({ y: 204, h: 18 })
  })
})

describe("room plaques", () => {
  it("no plaque sits under a resting nameplate (widest name, zoom 1)", () => {
    const plates = restingNameplates()
    expect(plates.length).toBe(RESTING_NODES.length)
    for (const plaque of buildPlaques()) {
      const hits = plates.filter((p) => overlaps(plaque.rect, p.rect))
      expect(
        hits.map((h) => h.node),
        plaque.id,
      ).toEqual([])
    }
  })

  it("plaques never overlap each other", () => {
    expect(noOverlaps(buildPlaques().map((p) => p.rect))).toBe(true)
  })

  it("each plaque hangs at the back of its own room", () => {
    for (const room of WALLED_ROOMS) {
      const [x, z] = plaqueAnchor(room.id)
      const { x0, x1, z0, z1 } = room.bounds
      expect(x >= x0 && x <= x1 && z >= z0 && z <= z1, room.id).toBe(true)
      // On (or just inside) the north or west wall: the far side in this view.
      expect(z - z0 <= 0.5 || x - x0 <= 0.5, room.id).toBe(true)
    }
  })

  it("room signs show from 2× zoom up, never at 1×", () => {
    expect(plaquesVisibleAt(1)).toBe(false)
    expect(plaquesVisibleAt(2)).toBe(true)
    expect(plaquesVisibleAt(6)).toBe(true)
  })

  it("a sign never hides a status bubble", () => {
    const plaques = [{ id: "plaque:tempo", rect: { x: 0, y: 0, w: 80, h: 22 } }]
    const bubble = { x: 30, y: 10, w: 26, h: 26 }
    expect([...hiddenPlaques(plaques, [bubble])]).toEqual(["plaque:tempo"])
  })

  it("a plaque a nameplate passes over is hidden for that frame", () => {
    const plaques = [
      { id: "plaque:scout", rect: { x: 0, y: 0, w: 60, h: 11 } },
      { id: "plaque:quill", rect: { x: 200, y: 0, w: 60, h: 11 } },
    ]
    const walker = { x: 20, y: 5, w: 40, h: 18 }
    expect([...hiddenPlaques(plaques, [walker])]).toEqual(["plaque:scout"])
    expect(hiddenPlaques(plaques, []).size).toBe(0)
  })
})

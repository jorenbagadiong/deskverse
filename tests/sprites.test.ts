import { describe, expect, it } from "vitest"

import {
  getOfficeEmployee,
  OFFICE_EMPLOYEE_IDS,
  officeEmployees,
} from "@/config/office"
import {
  ANCHOR,
  characterFrame,
  dirFromHeading,
  dirFromVector,
  expressionFor,
  FRAME_H,
  FRAME_W,
  FRAMES,
  poseFor,
  type Anim,
} from "@/lib/office-sprites/character"
import { characterPalette, K } from "@/lib/office-sprites/palette"
import {
  fingerprint,
  mirror,
  toRgba,
  type Grid,
} from "@/lib/office-sprites/raster"

const frame = (
  id: (typeof OFFICE_EMPLOYEE_IDS)[number],
  dir: "SE" | "SW" | "NE" | "NW" = "SE",
  anim: Anim = "idle",
  n = 0,
) => {
  const e = getOfficeEmployee(id)
  return characterFrame(e.look, {
    dir,
    anim,
    frame: n,
    face: expressionFor("idle", e.look),
  })
}

const count = (g: Grid, index: number) =>
  g.px.reduce((n, v) => n + (v === index ? 1 : 0), 0)

describe("sprite compositor", () => {
  it("is deterministic: same input, same pixels", () => {
    for (const id of OFFICE_EMPLOYEE_IDS)
      for (const anim of Object.keys(FRAMES) as Anim[])
        for (let n = 0; n < FRAMES[anim]; n++) {
          const a = frame(id, "SE", anim, n)
          const b = frame(id, "SE", anim, n)
          expect(fingerprint(a.px)).toBe(fingerprint(b.px))
        }
  })

  it("draws 28×36 frames with the feet on the anchor", () => {
    const g = frame("scout")
    expect([g.w, g.h]).toEqual([FRAME_W, FRAME_H])
    // Shoes sit on the anchor row; nothing but shadow below it.
    const row = (y: number) => [...g.px.slice(y * g.w, (y + 1) * g.w)]
    expect(row(ANCHOR.y - 1)).toContain(K.shoes)
    for (let y = ANCHOR.y + 2; y < g.h; y++)
      expect(row(y).every((v) => v === 0 || v === K.shadow)).toBe(true)
  })

  it("mirrors SE into SW and NE into NW exactly", () => {
    for (const id of OFFICE_EMPLOYEE_IDS) {
      expect(frame(id, "SW").px).toEqual(mirror(frame(id, "SE")).px)
      expect(frame(id, "NW").px).toEqual(mirror(frame(id, "NE")).px)
      expect(mirror(mirror(frame(id))).px).toEqual(frame(id).px)
    }
  })

  it("shows a face only toward the viewer", () => {
    expect(count(frame("quill", "SE"), K.eye)).toBeGreaterThan(0)
    expect(count(frame("quill", "NE"), K.eye)).toBe(0)
  })

  it("outlines every silhouette in the soft outline color", () => {
    for (const id of OFFICE_EMPLOYEE_IDS)
      expect(count(frame(id), K.outline)).toBeGreaterThan(40)
  })

  it("gives all seven a different silhouette (shapes, not only colors)", () => {
    const shapes = OFFICE_EMPLOYEE_IDS.map((id) =>
      fingerprint(frame(id).px.map((v) => (v ? 1 : 0))),
    )
    expect(new Set(shapes).size).toBe(7)
  })

  it("swaps palettes without moving a pixel", () => {
    const g = frame("scout")
    const a = toRgba(g, characterPalette("scout"))
    const b = toRgba(g, characterPalette("relay"))
    for (let i = 0; i < g.px.length; i++) {
      // Transparency is identical; only colors may differ.
      expect(a[i * 4 + 3] > 0).toBe(b[i * 4 + 3] > 0)
    }
    expect(fingerprint(a)).not.toBe(fingerprint(b))
  })

  it("animates: walk frames differ, idle breathes, celebrate jumps", () => {
    const walk = Array.from({ length: FRAMES.walk }, (_, n) =>
      fingerprint(frame("pixel", "SE", "walk", n).px),
    )
    expect(new Set(walk).size).toBeGreaterThanOrEqual(4)
    expect(poseFor("idle", 0).dy).not.toBe(poseFor("idle", 2).dy)
    expect(
      Math.min(...[0, 1, 2, 3, 4, 5].map((n) => poseFor("celebrate", n).dy)),
    ).toBeLessThan(0)
    expect(poseFor("type", 0).seated).toBe(true)
    expect(poseFor("sleep", 0).seated).toBe(true)
  })
})

describe("faces and facings", () => {
  it("keeps each personality at rest and changes with status", () => {
    for (const e of officeEmployees)
      expect(expressionFor("idle", e.look)).toEqual({
        eyes: e.look.eyes,
        mouth: e.look.mouth,
      })
    const look = getOfficeEmployee("vera").look
    expect(expressionFor("completed", look)).toEqual({
      eyes: "happy",
      mouth: "grin",
    })
    expect(expressionFor("failed", look)).toEqual({
      eyes: "sad",
      mouth: "frown",
    })
    expect(expressionFor("waiting", look).mouth).toBe("o")
  })

  it("turns travel directions into the four diagonals", () => {
    expect(dirFromVector(1, 0)).toBe("SE")
    expect(dirFromVector(0, 1)).toBe("SW")
    expect(dirFromVector(-1, 0)).toBe("NW")
    expect(dirFromVector(0, -1)).toBe("NE")
    expect(dirFromHeading(Math.PI / 2)).toBe("SE")
    expect(dirFromHeading(0)).toBe("SW")
  })
})

describe("carry and drink (DV-002C Phase 2)", () => {
  const vera = (dir: "SE" | "NE" | "SW" | "NW", anim: Anim, n: number) =>
    frame("vera", dir, anim, n)
  const has = (g: Grid, index: number) => g.px.includes(index)

  it("has 8 carry frames and 6 drink frames", () => {
    expect(FRAMES.carry).toBe(8)
    expect(FRAMES.drink).toBe(6)
  })

  it("draws the same pixels every time (golden fingerprints)", () => {
    const golden = {
      "carry SE": [
        "02455799",
        "112ded2c",
        "4571af12",
        "112ded2c",
        "02455799",
        "8147291e",
      ],
      "carry NE": [
        "9d124738",
        "4799e1bd",
        "d3093eeb",
        "4799e1bd",
        "9d124738",
        "1f47f149",
      ],
      "drink SE": [
        "882fa4c2",
        "d54ba906",
        "c80ff6c4",
        "c1b22391",
        "c1b22391",
        "c80ff6c4",
      ],
      "drink NE": [
        "04e08439",
        "41e90d61",
        "0f3b0ffb",
        "e0e48467",
        "e0e48467",
        "0f3b0ffb",
      ],
    }
    for (const [name, prints] of Object.entries(golden)) {
      const [anim, dir] = name.split(" ") as [Anim, "SE" | "NE"]
      expect(prints.map((_, n) => fingerprint(vera(dir, anim, n).px))).toEqual(
        prints,
      )
    }
  })

  it("SE and NE are drawn; SW and NW are exact mirrors", () => {
    for (const id of OFFICE_EMPLOYEE_IDS)
      for (const anim of ["carry", "drink"] as const)
        for (let n = 0; n < FRAMES[anim]; n++) {
          expect(frame(id, "SW", anim, n).px).toEqual(
            mirror(frame(id, "SE", anim, n)).px,
          )
          expect(frame(id, "NW", anim, n).px).toEqual(
            mirror(frame(id, "NE", anim, n)).px,
          )
        }
  })

  it("carries a folder in both hands, seen from the front and behind", () => {
    for (let n = 0; n < FRAMES.carry; n++) {
      expect(has(vera("SE", "carry", n), K.folder)).toBe(true)
      expect(has(vera("NE", "carry", n), K.folder)).toBe(true)
    }
    // The prop is put away while carrying, and walking shows no folder.
    expect(has(vera("SE", "walk", 0), K.folder)).toBe(false)
    // Legs move through the cycle like the walk.
    const prints = new Set(
      Array.from({ length: FRAMES.carry }, (_, n) =>
        fingerprint(vera("SE", "carry", n).px),
      ),
    )
    expect(prints.size).toBeGreaterThan(2)
  })

  it("lifts the mug to the mouth and back", () => {
    const top = (g: Grid) => {
      const i = g.px.indexOf(K.coffee)
      return i < 0 ? Infinity : Math.floor(i / g.w)
    }
    const rows = Array.from({ length: FRAMES.drink }, (_, n) =>
      top(vera("SE", "drink", n)),
    )
    expect(rows.every(Number.isFinite)).toBe(true)
    expect(rows[3]).toBeLessThan(rows[0])
    expect(rows[5]).toBeGreaterThan(rows[3])
  })
})

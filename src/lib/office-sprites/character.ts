/**
 * Chibi office-worker sprites, composed from layers at runtime (DV-002C).
 *
 * A frame is an indexed 28×36 grid: shadow, back extras, legs, torso, arms,
 * head, hair, then one soft outline traced around the whole silhouette, then
 * face, collar and accessory details on top. Only SE (toward the viewer) and
 * NE (away) are drawn; SW and NW are mirrors. Same input, same pixels:
 * tests/sprites.test.ts fingerprints frames.
 */
import type { EmployeeStatus } from "@/config/employee-status"
import type { CharacterLook } from "@/config/office"

import { K } from "./palette"
import { createGrid, fillRect, mirror, outline, set, type Grid } from "./raster"

export const FRAME_W = 28
export const FRAME_H = 36
/** The feet's contact point inside a frame: aligned with the world position. */
export const ANCHOR = { x: 14, y: 31 } as const

export type Dir = "SE" | "SW" | "NE" | "NW"

export type Anim =
  | "idle"
  | "walk"
  | "type"
  | "sit"
  | "wave"
  | "celebrate"
  | "slump"
  | "sleep"
  /** Walking with a folder held in both hands (Live handoffs). */
  | "carry"
  /** Standing with a coffee mug, sipping (pantry). */
  | "drink"
  /** Phase 3 idle habits: a stretch at the desk, looking out of the window,
   * a nap on Ledger's beanbag, a wave from the desk to a visitor. */
  | "stretch"
  | "look"
  | "nap"
  | "sitwave"

/** Frames per animation (sprite frames, not render frames). */
export const FRAMES: Record<Anim, number> = {
  idle: 4,
  walk: 8,
  type: 4,
  sit: 2,
  wave: 6,
  celebrate: 6,
  slump: 4,
  sleep: 2,
  carry: 8,
  drink: 6,
  stretch: 4,
  look: 4,
  nap: 2,
  sitwave: 4,
}

/** Sprite frames per second for each animation. */
export const FPS: Record<Anim, number> = {
  idle: 3,
  walk: 10,
  type: 8,
  sit: 1.5,
  wave: 8,
  celebrate: 8,
  slump: 3,
  sleep: 1.5,
  carry: 10,
  drink: 3,
  stretch: 2,
  look: 1.5,
  nap: 1,
  sitwave: 8,
}

export type EyeShape =
  "round" | "pill" | "half" | "narrow" | "happy" | "sad" | "closed" | "worried"
export type MouthShape = "smile" | "grin" | "flat" | "frown" | "o"

export type Face = { eyes: EyeShape; mouth: MouthShape }

/**
 * Facial expression for a status (ported from the DV-002 3D faces): each
 * employee has a resting personality; status swaps eyes and mouth.
 */
export function expressionFor(
  status: EmployeeStatus,
  look: Pick<CharacterLook, "eyes" | "mouth">,
): Face {
  switch (status) {
    case "completed":
      return { eyes: "happy", mouth: "grin" }
    case "failed":
      return { eyes: "sad", mouth: "frown" }
    case "waiting":
      return { eyes: look.eyes === "round" ? "round" : "pill", mouth: "o" }
    case "working":
      return { eyes: look.eyes === "round" ? "round" : "half", mouth: "flat" }
    default:
      return { eyes: look.eyes, mouth: look.mouth }
  }
}

// ── Poses ─────────────────────────────────────────────────────────────────────

type ArmPose =
  | "down"
  | "fwd"
  | "back"
  | "type-a"
  | "type-b"
  | "up"
  | "wave-a"
  | "wave-b"
  | "lap"
  | "hang"
  | "hold"
  | "cup-low"
  | "cup-mid"
  | "cup-high"
  | "shade"

type Pose = {
  /** Whole-body vertical offset (bob, jump). */
  dy: number
  /** Extra head offset (slumping). */
  headDy: number
  seated: boolean
  /** Leg offsets [dx, dy] for the screen-left and screen-right leg. */
  legs: [[number, number], [number, number]]
  arms: { back: ArmPose; front: ArmPose }
  prop: boolean
  /** Holding the handoff folder in front (carry). */
  folder?: boolean
}

const STAND: Pose = {
  dy: 0,
  headDy: 0,
  seated: false,
  legs: [
    [0, 0],
    [0, 0],
  ],
  arms: { back: "down", front: "down" },
  prop: true,
}

export function poseFor(anim: Anim, frame: number): Pose {
  const f = ((frame % FRAMES[anim]) + FRAMES[anim]) % FRAMES[anim]
  switch (anim) {
    case "idle":
      // Breathing: a one-pixel bob on half the frames.
      return { ...STAND, dy: f >= 2 ? 1 : 0 }
    case "carry": {
      // The walk's legs and bob, both hands on a folder held in front.
      const walk = poseFor("walk", f)
      return {
        ...walk,
        arms: { back: "hold", front: "hold" },
        prop: false,
        folder: true,
      }
    }
    case "drink": {
      // Mug at the chest, up to the mouth for a sip, and back down.
      const cup = (
        [
          "cup-low",
          "cup-low",
          "cup-mid",
          "cup-high",
          "cup-high",
          "cup-mid",
        ] as const
      )[f]
      return {
        ...STAND,
        dy: f === 1 ? 1 : 0,
        arms: { back: "down", front: cup },
        prop: false,
      }
    }
    case "stretch": {
      // Seated: arms go up, the body lifts a pixel at the top, and back down.
      const up = f === 1 || f === 2
      return {
        ...STAND,
        seated: true,
        dy: f === 2 ? 2 : 3,
        arms: up ? { back: "up", front: "up" } : { back: "lap", front: "lap" },
        prop: false,
      }
    }
    case "look":
      // Standing at the window, a hand shading the eyes, breathing.
      return {
        ...STAND,
        dy: f >= 2 ? 1 : 0,
        arms: { back: "down", front: "shade" },
        prop: false,
      }
    case "nap":
      // Sunk deep into the beanbag, head nodding with each breath.
      return {
        ...STAND,
        seated: true,
        dy: 5,
        headDy: f === 1 ? 2 : 1,
        arms: { back: "lap", front: "lap" },
        prop: false,
      }
    case "sitwave":
      // Seated at the desk, waving to a colleague who dropped by.
      return {
        ...STAND,
        seated: true,
        dy: 3,
        arms: { back: "lap", front: f % 2 ? "wave-a" : "wave-b" },
        prop: false,
      }
    case "walk": {
      // Distance-driven cycle: legs scissor, arms swing opposite, bob on contact.
      const swing = [0, 1, 2, 1, 0, -1, -2, -1][f]
      const lift = (s: number) => (Math.abs(s) === 2 ? -1 : 0)
      return {
        ...STAND,
        dy: f % 4 === 0 ? 1 : 0,
        legs: [
          [-Math.sign(swing) * Math.min(1, Math.abs(swing)), lift(-swing)],
          [Math.sign(swing) * Math.min(1, Math.abs(swing)), lift(swing)],
        ],
        arms: {
          back: swing > 0 ? "fwd" : swing < 0 ? "back" : "down",
          front: swing > 0 ? "back" : swing < 0 ? "fwd" : "down",
        },
      }
    }
    case "type":
      return {
        ...STAND,
        seated: true,
        dy: 3,
        arms: {
          back: f % 2 ? "type-a" : "type-b",
          front: f % 2 ? "type-b" : "type-a",
        },
        prop: false,
      }
    case "sit":
      return {
        ...STAND,
        seated: true,
        dy: 3 + (f === 1 ? 1 : 0),
        arms: { back: "lap", front: "lap" },
        prop: false,
      }
    case "sleep":
      return {
        ...STAND,
        seated: true,
        dy: 3,
        headDy: f === 1 ? 2 : 1,
        arms: { back: "lap", front: "lap" },
        prop: false,
      }
    case "wave":
      return {
        ...STAND,
        dy: f >= 3 ? 1 : 0,
        arms: { back: "down", front: f % 2 ? "wave-a" : "wave-b" },
        prop: false,
      }
    case "celebrate":
      return {
        ...STAND,
        dy: [0, -2, -3, -2, 0, 0][f],
        arms: { back: "up", front: "up" },
        prop: false,
      }
    case "slump":
      return {
        ...STAND,
        dy: 1,
        headDy: f >= 2 ? 2 : 1,
        arms: { back: "hang", front: "hang" },
        prop: false,
      }
  }
}

// ── Layers ────────────────────────────────────────────────────────────────────

/** Head fill, 12×10 ("s" skin, "S" shade on the right: light from upper left). */
const HEAD = [
  "...ssssss...",
  ".ssssssssss.",
  "ssssssssssss",
  "ssssssssssss",
  "sssssssssssS",
  "sssssssssssS",
  "sssssssssssS",
  "ssssssssssSS",
  ".sssssssssS.",
  "...ssssss...",
] as const
const HEAD_W = 12

/** Lowest hair row (exclusive) per head column, toward the viewer (SE). */
const HAIRLINE_SE: Record<CharacterLook["hair"], number[]> = {
  "messy-cap": [8, 8, 6, 5, 5, 4, 4, 4, 4, 3, 3, 4],
  "long-bun": [10, 10, 9, 6, 4, 3, 3, 4, 4, 4, 4, 5],
  messy: [8, 8, 6, 5, 5, 4, 5, 4, 5, 3, 4, 4],
  "silver-bun": [8, 8, 7, 5, 4, 4, 4, 4, 4, 4, 4, 5],
  short: [8, 8, 7, 5, 4, 4, 4, 4, 3, 3, 3, 4],
  pigtails: [7, 7, 6, 5, 4, 4, 3, 4, 4, 3, 4, 5],
  "short-grey": [8, 8, 6, 4, 3, 3, 3, 3, 3, 3, 3, 4],
}

/** From behind (NE) hair covers the head; short styles show the nape. */
const hairlineNE = (hair: CharacterLook["hair"]) =>
  hair === "long-bun" || hair === "pigtails" || hair === "silver-bun"
    ? [10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10]
    : [8, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 8]

type Ctx = {
  g: Grid
  look: CharacterLook
  back: boolean
  pose: Pose
  /** Head origin (top-left of the 12×10 head) in frame pixels. */
  hx: number
  hy: number
  /** Torso origin. */
  tx: number
  ty: number
}

const TORSO_W = 10

function drawHead(c: Ctx) {
  HEAD.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      const ch = row[x]
      if (ch === ".") continue
      set(c.g, c.hx + x, c.hy + y, ch === "S" ? K.skinShade : K.skin)
    }
  })
}

function drawHair(c: Ctx) {
  const { g, look, hx, hy, back } = c
  const line = back ? hairlineNE(look.hair) : HAIRLINE_SE[look.hair]
  const color = (x: number, y: number) =>
    y <= 1 && x >= 2 && x <= 4 && !back
      ? K.hairHi
      : x >= 9
        ? K.hairShade
        : K.hair
  // Hair over the head, down to each column's hairline.
  HEAD.forEach((row, y) => {
    for (let x = 0; x < HEAD_W; x++)
      if (row[x] !== "." && y < line[x]) set(g, hx + x, hy + y, color(x, y))
  })
  // Volume above the head (neatly combed grey hair lies flat).
  if (look.hair !== "short-grey")
    for (let x = 2; x <= 9; x++) set(g, hx + x, hy - 1, color(x, -1))
  for (let x = 1; x <= 10; x++) set(g, hx + x, hy, color(x, 0))

  switch (look.hair) {
    case "messy":
      for (const x of [2, 4, 7, 9]) set(g, hx + x, hy - 2, color(x, -2))
      set(g, hx - 1, hy + 3, K.hair)
      set(g, hx + 12, hy + 3, K.hairShade)
      break
    case "messy-cap": {
      // Teal cap over messy hair, brim toward the facing side.
      for (let x = 0; x < HEAD_W; x++)
        for (let y = -2; y <= 2; y++)
          if (y >= 0 ? HEAD[y][x] !== "." : x >= 2 && x <= 9)
            set(g, hx + x, hy + y, x >= 9 ? K.accentShade : K.accent)
      for (let x = 1; x <= 10; x++) set(g, hx + x, hy - 2, K.accent)
      if (!back)
        for (let x = 6; x <= 13; x++) set(g, hx + x, hy + 3, K.accentShade)
      // Tufts sticking out under the cap.
      set(g, hx - 1, hy + 3, K.hair)
      set(g, hx, hy + 4, K.hair)
      break
    }
    case "long-bun":
      // Bun at the back of the crown, long hair over the shoulders.
      for (let y = -4; y <= -1; y++)
        for (let x = back ? 4 : 1; x <= (back ? 8 : 5); x++)
          if (!(
            (y === -4 || y === -1) &&
            (x === (back ? 4 : 1) || x === (back ? 8 : 5))
          ))
            set(g, hx + x, hy + y, x >= 7 ? K.hairShade : K.hair)
      for (let y = 6; y <= 13; y++) {
        set(g, hx - 1, hy + y, K.hair)
        set(g, hx, hy + y, K.hair)
        if (back)
          for (let x = 1; x <= 10; x++)
            set(g, hx + x, hy + y, x >= 8 ? K.hairShade : K.hair)
      }
      break
    case "silver-bun": {
      // A small round bun at the back of the crown.
      const bx = back ? 4 : 0
      for (let y = -3; y <= 0; y++)
        for (let x = bx; x <= bx + 4; x++)
          if (!((y === -3 || y === 0) && (x === bx || x === bx + 4)))
            set(
              g,
              hx + x,
              hy + y,
              x === bx + 4
                ? K.hairShade
                : y === -3 && x === bx + 1
                  ? K.hairHi
                  : K.hair,
            )
      // A darker ring where the bun meets the head.
      if (!back) set(g, hx + 4, hy - 1, K.hairShade)
      break
    }
    case "pigtails":
      for (const side of [-3, 12]) {
        for (let y = 4; y <= 9; y++)
          for (let x = 0; x < 3; x++)
            if (!((y === 4 || y === 9) && x !== 1))
              set(g, hx + side + x, hy + y, side > 0 ? K.hairShade : K.hair)
        // Hair ties.
        set(g, hx + side + 1, hy + 4, K.accent)
      }
      break
    case "short":
      // A small quiff at the front.
      for (const x of back ? [5, 6] : [7, 8])
        set(g, hx + x, hy - 2, color(x, -2))
      break
    case "short-grey":
      // Tidy sides: a little volume over the ears instead of on top.
      set(g, hx - 1, hy + 2, K.hair)
      set(g, hx + 12, hy + 2, K.hairShade)
      break
    default:
      break
  }
}

function drawTorso(c: Ctx) {
  const { g, tx, ty, look, back } = c
  const shirtRows = 5
  for (let y = 0; y < shirtRows + 2; y++)
    for (let x = 0; x < TORSO_W; x++) {
      if (y === 0 && (x === 0 || x === TORSO_W - 1)) continue
      const hips = y >= shirtRows
      const shade = x >= TORSO_W - 2
      let index: number = hips
        ? shade
          ? K.pantsShade
          : K.pants
        : shade
          ? K.shirtShade
          : K.shirt
      if (!hips && (look.outfit === "blazer" || look.outfit === "vest-tie")) {
        // The outer layer covers the sides (front) or everything (back).
        const center = x >= 4 && x <= 5
        if (back || !center) index = shade ? K.outerShade : K.outer
      }
      set(g, tx + x, ty + y, index)
    }
}

/** Shoulder anchors and arm pixels relative to the torso. */
function drawArm(c: Ctx, side: "back" | "front") {
  const { g, tx, ty, look } = c
  const pose = c.pose.arms[side]
  const sleeve =
    look.outfit === "blazer"
      ? K.outer
      : look.outfit === "vest-tie"
        ? K.shirt
        : K.shirt
  const sleeveShade = look.outfit === "blazer" ? K.outerShade : K.shirtShade
  const left = side === "back"
  // x of the arm's two columns (outside the torso, one pixel gap).
  const ax = left ? tx - 3 : tx + TORSO_W + 1
  const col = (x: number, y0: number, len: number, hand = 2) => {
    for (let y = 0; y < len; y++) {
      const isHand = y >= len - hand
      set(g, x, ty + y0 + y, isHand ? K.skin : left ? sleeve : sleeveShade)
      set(g, x + 1, ty + y0 + y, isHand ? K.skinShade : sleeveShade)
    }
  }
  switch (pose) {
    case "down":
      col(ax, 0, 6)
      break
    case "fwd":
      col(ax + (left ? 0 : 1), 0, 6)
      break
    case "back":
      col(ax - (left ? 1 : 0), -1, 6)
      break
    case "hang":
      col(ax, 1, 6)
      break
    case "lap":
      col(ax + (left ? 1 : -1), 1, 4)
      break
    case "type-a":
    case "type-b": {
      // Forearms reach toward the keyboard (to the lower right for SE).
      const lift = pose === "type-a" ? 0 : 1
      col(ax, 0, 3, 0)
      for (let x = 0; x < 4; x++) {
        set(
          g,
          ax + x + (left ? 4 : 1),
          ty + 3 + lift,
          x === 3 ? K.skin : sleeve,
        )
        set(
          g,
          ax + x + (left ? 4 : 1),
          ty + 4 + lift,
          x === 3 ? K.skinShade : sleeveShade,
        )
      }
      break
    }
    case "up":
      for (let y = -6; y < 1; y++) {
        const isHand = y <= -5
        const x = ax + (left ? -2 : 2) + (y < -3 ? (left ? -1 : 1) : 0)
        set(g, x, ty + y, isHand ? K.skin : sleeve)
        set(g, x + 1, ty + y, isHand ? K.skinShade : sleeveShade)
      }
      break
    case "hold": {
      // Upper arm down, forearm in toward the folder (hands drawn with it).
      col(ax, 0, 3, 0)
      break
    }
    case "cup-low":
      col(ax, 0, 4)
      if (c.back) drawCup(c)
      break
    case "cup-mid":
      col(ax, -1, 3)
      if (c.back) drawCup(c)
      break
    case "cup-high": {
      // Elbow out, mug up at the mouth.
      for (let y = -3; y < 1; y++) {
        const isHand = y <= -3
        set(g, ax, ty + y, isHand ? K.skin : sleeve)
        set(g, ax + 1, ty + y, isHand ? K.skinShade : sleeveShade)
      }
      // From behind, the head hides the mug; in front it's drawn over the face.
      if (c.back) drawCup(c)
      break
    }
    case "shade": {
      // Forearm up across the brow, hand flat over the eyes.
      for (let y = -6; y < 1; y++) {
        const isHand = y <= -6
        const x = ax + (y < -3 ? -1 : 0) + (y < -5 ? -1 : 0)
        set(g, x, ty + y, isHand ? K.skin : sleeve)
        set(g, x + 1, ty + y, isHand ? K.skinShade : sleeveShade)
      }
      break
    }
    case "wave-a":
    case "wave-b": {
      const sway = pose === "wave-a" ? 0 : 1
      for (let y = -6; y < 1; y++) {
        const isHand = y <= -5
        const x = ax + (y < -3 ? sway : 0)
        set(g, x, ty + y, isHand ? K.skin : sleeve)
        set(g, x + 1, ty + y, isHand ? K.skinShade : sleeveShade)
      }
      break
    }
  }
}

/** The mug in the front (screen-right) hand, for the drink poses. */
function drawCup(c: Ctx) {
  const pose = c.pose.arms.front
  const ax = c.tx + TORSO_W + 1
  if (pose === "cup-low") cup(c.g, ax, c.ty + 1)
  else if (pose === "cup-mid") cup(c.g, ax - 1, c.ty - 2)
  else if (pose === "cup-high") cup(c.g, ax - 3, c.ty - 4)
}

/** A coffee mug, 3×3 with a handle, its top-left at (x, y). */
function cup(g: Grid, x: number, y: number) {
  for (let yy = 0; yy < 3; yy++)
    for (let xx = 0; xx < 3; xx++)
      set(g, x + xx, y + yy, yy === 0 ? K.coffee : K.white)
  set(g, x + 3, y + 1, K.white)
}

/**
 * The handoff folder. Toward the viewer (SE) it's held in front of the
 * body with both hands on it; from behind (NE) only its edges show past
 * the torso, and the body hides the rest.
 */
function drawFolder(c: Ctx) {
  const { g, tx, ty, back } = c
  if (back) {
    // From behind: wide edges past both sides of the torso, outlined.
    for (let y = 1; y <= 6; y++)
      for (const [x, inner] of [
        [tx - 3, false],
        [tx - 2, true],
        [tx - 1, true],
        [tx + TORSO_W, true],
        [tx + TORSO_W + 1, true],
        [tx + TORSO_W + 2, false],
      ] as const)
        set(
          g,
          x,
          ty + y,
          !inner || y === 1 || y === 6
            ? K.outline
            : y === 2
              ? K.folderHi
              : K.folder,
        )
    return
  }
  // In front: 14 × 7 with its own dark edge (the silhouette outline adds a
  // second pixel, so it reads at 1×), a bright highlight and a shaded base.
  const w = TORSO_W + 4
  const h = 7
  const x0 = tx - 2
  const y0 = ty + 1
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const edge = x === 0 || y === 0 || x === w - 1 || y === h - 1
      set(
        g,
        x0 + x,
        y0 + y,
        edge
          ? K.outline
          : y === 1
            ? K.folderHi
            : y === h - 2 || x === w - 2
              ? K.folderShade
              : K.folder,
      )
    }
  // The tab, and a sheet of paper peeking out of the top.
  for (let x = 1; x <= 4; x++) set(g, x0 + x, y0 - 1, K.outline)
  for (let x = 2; x <= 3; x++) set(g, x0 + x, y0 - 1, K.folderHi)
  for (let x = 6; x <= 10; x++) set(g, x0 + x, y0 - 1, K.white)
  // Hands on both sides.
  for (const x of [x0 - 1, x0 + w]) {
    set(g, x, y0 + 2, K.skin)
    set(g, x, y0 + 3, K.skinShade)
  }
}

function drawLegs(c: Ctx) {
  const { g, tx, ty, pose, back } = c
  const top = ty + 7
  if (pose.seated) {
    if (back) return // facing away: the lap is hidden behind the body
    // Thighs forward toward the facing side, shins down, feet on the floor.
    for (let x = 2; x <= 10; x++) {
      set(g, tx + x, top, K.pants)
      set(g, tx + x, top + 1, x >= 9 ? K.pantsShade : K.pants)
    }
    for (let y = 2; y <= 3; y++) {
      set(g, tx + 9, top + y, K.pants)
      set(g, tx + 10, top + y, K.pantsShade)
    }
    for (let x = 9; x <= 11; x++) set(g, tx + x, top + 4, K.shoes)
    return
  }
  const legs: [number, number][] = [
    [tx + 1, 0],
    [tx + 6, 1],
  ]
  legs.forEach(([x0], i) => {
    const [dx, dy] = pose.legs[i]
    for (let y = 0; y < 3; y++)
      for (let x = 0; x < 3; x++)
        set(g, x0 + dx + x, top + y + dy, x === 2 ? K.pantsShade : K.pants)
    // Shoes, a pixel longer toward the facing side.
    for (let x = 0; x < 4; x++)
      set(g, x0 + dx + (back ? -1 : 0) + x, top + 3 + dy, K.shoes)
    for (let x = 0; x < 3; x++) set(g, x0 + dx + x, top + 4 + dy, K.shoes)
  })
}

function drawBackExtras(c: Ctx) {
  const { g, tx, ty, look, back } = c
  if (look.extra === "backpack") {
    if (back) fillRect(g, tx + 1, ty, 8, 6, K.accent)
    else fillRect(g, tx - 3, ty, 3, 5, K.accent)
  }
  if (look.extra === "messenger-bag") {
    const x = back ? tx + TORSO_W - 1 : tx - 4
    fillRect(g, x, ty + 3, 4, 4, K.accent)
  }
}

function drawFace(c: Ctx, face: Face) {
  const { g, hx, hy } = c
  const eyes: [number, number][] = [
    [hx + 4, hy + 5],
    [hx + 8, hy + 5],
  ]
  for (const [x, y] of eyes) {
    switch (face.eyes) {
      case "round":
        set(g, x, y, K.eyeHi)
        set(g, x + 1, y, K.eye)
        set(g, x, y + 1, K.eye)
        set(g, x + 1, y + 1, K.eye)
        break
      case "pill":
        set(g, x, y, K.eye)
        set(g, x, y + 1, K.eye)
        set(g, x + 1, y, K.eyeHi)
        break
      case "half":
        set(g, x, y, K.skinShade)
        set(g, x + 1, y, K.skinShade)
        set(g, x, y + 1, K.eye)
        set(g, x + 1, y + 1, K.eye)
        break
      case "narrow":
        set(g, x, y + 1, K.eye)
        set(g, x + 1, y + 1, K.eye)
        break
      case "happy":
        set(g, x, y + 1, K.eye)
        set(g, x + 1, y, K.eye)
        set(g, x + 2, y + 1, K.eye)
        break
      case "sad":
        set(g, x, y, K.eye)
        set(g, x + 1, y + 1, K.eye)
        set(g, x, y + 1, K.eye)
        break
      case "closed":
        set(g, x, y + 1, K.eye)
        set(g, x + 1, y + 1, K.eye)
        break
      case "worried":
        set(g, x, y, K.eye)
        set(g, x + 1, y, K.eye)
        set(g, x, y + 1, K.eye)
        set(g, x + 1, y + 1, K.eyeHi)
        set(g, x - 1, y - 1, K.skinShade)
        break
    }
  }
  // Blush.
  set(g, hx + 3, hy + 7, K.blush)
  set(g, hx + 10, hy + 7, K.blush)
  // Mouth.
  const mx = hx + 6
  const my = hy + 8
  switch (face.mouth) {
    case "smile":
      set(g, mx, my, K.mouth)
      set(g, mx + 1, my, K.mouth)
      set(g, mx - 1, my - 1, K.mouth)
      break
    case "grin":
      set(g, mx - 1, my - 1, K.mouth)
      set(g, mx, my, K.mouth)
      set(g, mx + 1, my, K.mouth)
      set(g, mx + 2, my - 1, K.mouth)
      break
    case "flat":
      set(g, mx, my, K.mouth)
      set(g, mx + 1, my, K.mouth)
      break
    case "frown":
      set(g, mx - 1, my, K.mouth)
      set(g, mx, my - 1, K.mouth)
      set(g, mx + 1, my - 1, K.mouth)
      set(g, mx + 2, my, K.mouth)
      break
    case "o":
      set(g, mx, my, K.mouth)
      set(g, mx + 1, my, K.mouth)
      set(g, mx, my - 1, K.mouth)
      set(g, mx + 1, my - 1, K.mouth)
      break
  }
}

function drawFrontDetails(c: Ctx) {
  const { g, tx, ty, hx, hy, look, back } = c
  // Collars.
  if (!back && look.outfit !== "shirt") {
    for (const x of [3, 4, 5, 6]) set(g, tx + x, ty, K.collar)
    set(g, tx + 3, ty + 1, K.collarShade)
    set(g, tx + 6, ty + 1, K.collarShade)
  }
  if (!back && look.outfit === "shirt") {
    // A little V of skin at the neck.
    set(g, tx + 4, ty, K.skinShade)
    set(g, tx + 5, ty, K.skinShade)
  }
  if (back && look.outfit !== "shirt")
    for (const x of [3, 4, 5, 6]) set(g, tx + x, ty, K.collar)
  if (!back && look.outfit === "vest-tie")
    for (let y = 1; y <= 4; y++) set(g, tx + 5, ty + y, K.tie)
  if (!back && look.outfit === "blazer") {
    set(g, tx + 3, ty + 1, K.outerShade)
    set(g, tx + 6, ty + 1, K.outerShade)
  }
  // Accessories.
  if (look.extra === "backpack" && !back) {
    for (let y = 0; y <= 3; y++) {
      set(g, tx + 1, ty + y, K.accentShade)
      set(g, tx + 8, ty + y, K.accentShade)
    }
  }
  if (look.extra === "messenger-bag" && !back)
    for (let i = 0; i <= 5; i++) set(g, tx + 8 - i, ty + i, K.accentShade)
  if (look.extra === "lanyard") {
    if (back) for (const x of [3, 4, 5, 6]) set(g, tx + x, ty, K.lanyard)
    else {
      set(g, tx + 3, ty + 1, K.lanyard)
      set(g, tx + 4, ty + 2, K.lanyard)
      set(g, tx + 6, ty + 1, K.lanyard)
      set(g, tx + 5, ty + 2, K.lanyard)
      set(g, tx + 4, ty + 3, K.white)
      set(g, tx + 5, ty + 3, K.white)
      set(g, tx + 4, ty + 4, K.lanyard)
      set(g, tx + 5, ty + 4, K.white)
    }
  }
  if (look.extra === "watch") {
    const ax = tx + TORSO_W + 1
    set(g, ax, ty + 3, K.accent)
    set(g, ax + 1, ty + 3, K.accentShade)
  }
  if (look.extra === "headphones") {
    for (let x = 1; x <= 10; x++) set(g, hx + x, hy - 1, K.accentShade)
    for (let y = 3; y <= 6; y++) {
      set(g, hx - 1, hy + y, K.accent)
      set(g, hx, hy + y, K.accentShade)
      set(g, hx + 11, hy + y, K.accentShade)
      set(g, hx + 12, hy + y, K.accent)
    }
    set(g, hx - 1, hy + 4, K.shirt)
    set(g, hx + 12, hy + 4, K.shirt)
  }
  if (look.glasses && !back) {
    // Thin frames: rims beside and under each eye, and a bridge.
    for (const ex of [hx + 3, hx + 7]) {
      set(g, ex, hy + 5, K.glasses)
      set(g, ex, hy + 6, K.glasses)
      set(g, ex + 3, hy + 5, K.glasses)
      set(g, ex + 3, hy + 6, K.glasses)
      set(g, ex + 1, hy + 7, K.glasses)
      set(g, ex + 2, hy + 7, K.glasses)
    }
    set(g, hx + 7, hy + 5, K.glasses)
  }
}

function drawProp(c: Ctx) {
  const { g, tx, ty, look, back } = c
  if (!c.pose.prop) return
  // Held in the screen-right hand.
  const x = tx + TORSO_W + (back ? 0 : 1)
  const y = ty + 5
  switch (look.prop) {
    case "magnifier":
      for (const [px, py] of [
        [1, 0],
        [2, 0],
        [0, 1],
        [3, 1],
        [0, 2],
        [3, 2],
        [1, 3],
        [2, 3],
      ])
        set(g, x + px, y - 3 + py, K.propShade)
      set(g, x + 1, y - 2, K.propHi)
      set(g, x + 2, y - 2, K.prop)
      set(g, x + 1, y - 1, K.prop)
      set(g, x + 2, y - 1, K.prop)
      set(g, x, y + 1, K.propShade)
      break
    case "notebook":
    case "planner":
      fillRect(g, x, y - 2, 3, 4, K.prop)
      for (let yy = -2; yy < 2; yy++) set(g, x + 2, y + yy, K.propShade)
      set(g, x + 1, y - 1, K.propHi)
      break
    case "camera":
      fillRect(g, x, y - 1, 4, 3, K.prop)
      set(g, x + 1, y, K.propHi)
      set(g, x + 2, y, K.propShade)
      set(g, x + 3, y - 2, K.prop)
      break
    case "clipboard":
      fillRect(g, x, y - 2, 3, 4, K.prop)
      fillRect(g, x, y - 1, 3, 3, K.propHi)
      set(g, x + 1, y - 2, K.propShade)
      break
    case "parcel":
      fillRect(g, x, y - 2, 4, 3, K.prop)
      for (let xx = 0; xx < 4; xx++) set(g, x + xx, y - 2, K.propHi)
      set(g, x + 2, y - 1, K.propShade)
      set(g, x + 2, y, K.propShade)
      break
    case "tablet":
      fillRect(g, x, y - 2, 3, 4, K.prop)
      set(g, x + 1, y - 1, K.propHi)
      set(g, x + 1, y, K.propHi)
      break
  }
}

function drawShadow(g: Grid, seated: boolean) {
  const cx = ANCHOR.x - 0.5
  const cy = ANCHOR.y + (seated ? 1 : 0)
  for (let y = -1; y <= 1; y++)
    for (let x = -7; x <= 7; x++)
      if ((x / 7.5) ** 2 + (y / 1.6) ** 2 <= 1) set(g, cx + x, cy + y, K.shadow)
}

/** Composes one frame. SW and NW are mirrors of SE and NE. */
export function characterFrame(
  look: CharacterLook,
  options: { dir: Dir; anim: Anim; frame: number; face: Face },
): Grid {
  const { dir, anim, frame, face } = options
  if (dir === "SW" || dir === "NW")
    return mirror(
      characterFrame(look, { ...options, dir: dir === "SW" ? "SE" : "NE" }),
    )
  const pose = poseFor(anim, frame)
  const back = dir === "NE"
  const body = createGrid(FRAME_W, FRAME_H)
  const tx = 9
  const ty = 19 + pose.dy
  const c: Ctx = {
    g: body,
    look,
    back,
    pose,
    hx: 8,
    hy: 8 + pose.dy + pose.headDy,
    tx,
    ty,
  }
  drawBackExtras(c)
  if (pose.folder && back) drawFolder(c)
  if (back) drawArm(c, "front")
  else drawArm(c, "back")
  drawLegs(c)
  drawTorso(c)
  if (back) drawArm(c, "back")
  else drawArm(c, "front")
  if (pose.folder && !back) drawFolder(c)
  drawHead(c)
  drawHair(c)
  drawProp(c)
  if (!back) drawCup(c)
  // The window gaze: a flat hand across the brow, over the face.
  if (!back && pose.arms.front === "shade")
    for (let x = 6; x <= 12; x++) {
      set(body, c.hx + x, c.hy + 4, K.skin)
      if (x >= 9) set(body, c.hx + x, c.hy + 3, K.skinShade)
    }
  outline(body, K.outline)
  if (!back) drawFace(c, face)
  drawFrontDetails(c)

  // Shadow underneath, then the outlined body on top.
  const out = createGrid(FRAME_W, FRAME_H)
  drawShadow(out, pose.seated)
  for (let i = 0; i < body.px.length; i++)
    if (body.px[i]) out.px[i] = body.px[i]
  return out
}

/** The four facings from a direction of travel (dx, dz) on the floor. */
export function dirFromVector(dx: number, dz: number): Dir {
  if (Math.abs(dx) >= Math.abs(dz)) return dx >= 0 ? "SE" : "NW"
  return dz >= 0 ? "SW" : "NE"
}

/** Facing for a heading (radians, 0 faces +z). */
export const dirFromHeading = (heading: number): Dir =>
  dirFromVector(Math.sin(heading), Math.cos(heading))

/**
 * Office art (DV-002C): the static floor layer and every piece of furniture,
 * wall and plaque as an indexed grid with a screen rectangle and a depth.
 * All drawn in code from the shared layout (office-layout.ts) and room
 * config, so it can live in a public repository. Pure: no DOM.
 */
import {
  getOfficeEmployee,
  OFFICE_BOUNDS,
  officeEmployees,
  ROOMS,
  roomAt,
  WALLED_ROOMS,
  type OfficeEmployeeId,
  type RoomId,
} from "@/config/office"
import { FURNITURE, type Furniture } from "@/lib/office-layout"
import { estimateNameplate, nameplateRect, overlaps } from "@/lib/office-labels"
import { HANDOFF_STOPS, NAV_NODES, WALLS } from "@/lib/office-navigation"

import { createGrid, outline, type Grid } from "../office-sprites/raster"

import { drawText, textWidth } from "./font"
import { depthOf, footprintRect, project, WORLD, type Rect } from "./iso"
import { Painter, type Faces } from "./painter"
import { C, GLOW, type ColorName } from "./palette"

export type ArtItem = {
  id: string
  /** Painter's-algorithm depth (larger is nearer the viewer). */
  depth: number
  /** Where the grid sits in world pixels at 1×. */
  rect: Rect
  grid: Grid
}

const faces = (a: ColorName, b: ColorName, c: ColorName): Faces => [
  C[a],
  C[b],
  C[c],
]
const WOOD = faces("woodT", "woodL", "woodR")
const DESK = faces("deskT", "deskL", "deskR")
const METAL = faces("metalT", "metalL", "metalR")
const DARK = faces("darkT", "darkL", "darkR")
const WHITE = faces("whiteT", "whiteL", "whiteR")
const POT = faces("potT", "potL", "potR")
const BOX = faces("boxT", "boxL", "boxR")
const CHAIR = faces("chairT", "chairL", "chairR")
const SOFA = faces("sofaT", "sofaL", "sofaR")

/** Glass wall height (cut-away): low enough that nobody is ever hidden. */
export const WALL_HEIGHT = 1.1

// ── Floor ─────────────────────────────────────────────────────────────────────

function floorColor(room: RoomId | null, i: number, j: number): number {
  const alt = (i + j) % 2 === 0
  if (room === null || room === "operations") return alt ? C.hall : C.hall2
  const def = ROOMS[room]
  switch (def.floor) {
    case "private":
      return alt
        ? C[`floor-${room as OfficeEmployeeId}`]
        : C[`floor2-${room as OfficeEmployeeId}`]
    case "carpet":
      return (i * 7 + j * 3) % 5 === 0 ? C.carpet2 : C.carpet
    case "pantry":
      return alt ? C.pantry : C.pantry2
    case "wood":
      return j % 2 === 0 ? C.wood : C.wood2
    case "reception":
      return alt ? C.recep : C.recep2
    default:
      return alt ? C.hall : C.hall2
  }
}

/** The floor layer: diorama base, tiles per room and rugs. Drawn once. */
export function buildFloor(): Grid {
  const p = new Painter({ x: 0, y: 0, w: WORLD.width, h: WORLD.height })
  const { x0, x1, z0, z1 } = OFFICE_BOUNDS
  // Floating base with visible thickness on the two front edges.
  p.box(
    x0,
    z0,
    x1 - x0,
    z1 - z0,
    -0.55,
    0.55,
    faces("baseTop", "baseL", "baseR"),
  )
  for (let i = x0; i < x1; i++)
    for (let j = z0; j < z1; j++) {
      const room = roomAt(i + 0.5, j + 0.5)
      p.flat(i, j, 1, 1, floorColor(room, i, j), 0)
      // Grout on hallway tiles, seams on wood.
      if (room === "operations") {
        p.line([i, 0, j], [i + 1, 0, j], C.grout)
      } else if (room && ROOMS[room].floor === "wood" && (i + j) % 3 === 0) {
        p.line([i, 0, j + 0.5], [i + 1, 0, j + 0.5], C.woodSeam)
      }
    }
  // A light edge along the front of the base.
  p.line([x1, 0, z0], [x1, 0, z1], C.baseTop)
  p.line([x0, 0, z1], [x1, 0, z1], C.baseTop)
  for (const f of FURNITURE.filter((f) => f.kind === "rug")) drawRug(p, f)
  return p.g
}

function drawRug(p: Painter, f: Furniture) {
  const owner = f.variant as OfficeEmployeeId | "meeting" | "lounge"
  const [fill, border]: [number, number] =
    owner === "meeting"
      ? [C.carpet2, C.plaqueEdge]
      : owner === "lounge"
        ? [C.sofaT, C.sofaL]
        : [C[`rug-${owner}`], C[`rugD-${owner}`]]
  p.flat(f.x, f.z, f.w, f.d, border, 0.005)
  p.flat(f.x + 0.12, f.z + 0.12, f.w - 0.24, f.d - 0.24, fill, 0.006)
}

// ── Furniture ─────────────────────────────────────────────────────────────────

/** How tall each kind is (units), for its screen rectangle. */
const HEIGHT: Partial<Record<Furniture["kind"], number>> = {
  bookshelf: 1.9,
  pinboard: 1.7,
  "green-screen": 2.0,
  "tripod-camera": 1.6,
  softbox: 1.8,
  "checklist-board": 1.6,
  "wall-calendar": 1.6,
  "wall-clock": 1.9,
  "satellite-dish": 1.6,
  "parcel-shelves": 1.6,
  "chart-wall": 1.7,
  fridge: 1.9,
  arcade: 2.0,
  window: 2.3,
  "meeting-screen": 1.8,
  "floor-lamp": 1.8,
  "gaming-desk": 1.5,
  "gaming-chair": 1.4,
  "water-cooler": 1.4,
  plant: 1.3,
  "kitchen-island": 1.5,
  "conference-table": 1.4,
}

const center = (f: Furniture) => [f.x + f.w / 2, f.z + f.d / 2] as const

function chair(
  p: Painter,
  cx: number,
  cz: number,
  facing: Furniture["facing"],
  colors: Faces,
  backHeight = 1.0,
  stripe?: number,
) {
  // Pole and base.
  p.box(cx - 0.05, cz - 0.05, 0.1, 0.1, 0, 0.35, METAL)
  p.box(cx - 0.25, cz - 0.25, 0.5, 0.5, 0.35, 0.12, colors)
  const t = 0.1
  // Backrest on the side opposite the facing.
  if (facing === "+x")
    p.box(cx - 0.3, cz - 0.25, t, 0.5, 0.42, backHeight - 0.42, colors)
  if (facing === "-x")
    p.box(cx + 0.2, cz - 0.25, t, 0.5, 0.42, backHeight - 0.42, colors)
  if (facing === "+z")
    p.box(cx - 0.25, cz - 0.3, 0.5, t, 0.42, backHeight - 0.42, colors)
  if (facing === "-z")
    p.box(cx - 0.25, cz + 0.2, 0.5, t, 0.42, backHeight - 0.42, colors)
  if (stripe !== undefined) {
    if (facing === "-z")
      p.plateZ(cx - 0.05, cz + 0.3, 0.1, 0.5, backHeight - 0.6, stripe)
    else if (facing === "+x")
      p.plateX(cx - 0.2, cz - 0.05, 0.1, 0.5, backHeight - 0.6, stripe)
  }
}

function plant(p: Painter, f: Furniture) {
  const [cx, cz] = center(f)
  p.box(cx - 0.2, cz - 0.2, 0.4, 0.4, 0, 0.38, POT)
  p.blob(cx, 0.75, cz, 7, 6, C.leafD)
  p.blob(cx - 0.1, 0.9, cz + 0.05, 5, 5, C.leaf)
  p.blob(cx + 0.15, 1.0, cz - 0.1, 4, 4, C.leaf)
  p.px(cx - 0.1, 1.0, cz, -1, -1, C.leafL)
  p.px(cx + 0.15, 1.1, cz - 0.1, 0, -1, C.leafL)
}

function drawFurniture(p: Painter, f: Furniture) {
  const [cx, cz] = center(f)
  const { x, z, w, d } = f
  switch (f.kind) {
    case "desk": {
      // Top, a modesty panel on the viewer side, keyboard and a few props.
      p.box(x + 0.05, z + 0.1, 0.08, d - 0.2, 0, 0.68, DESK)
      p.box(x + w - 0.13, z + 0.1, 0.08, d - 0.2, 0, 0.68, DESK)
      p.box(x, z, w, d, 0.68, 0.07, DESK)
      p.box(x + 0.12, cz - 0.3, 0.22, 0.6, 0.75, 0.03, DARK)
      switch (f.variant) {
        case "writing":
          p.box(
            x + 0.15,
            z + 0.2,
            0.35,
            0.3,
            0.75,
            0.14,
            faces("paper", "paperD", "paperD"),
          )
          p.box(x + 0.6, z + d - 0.45, 0.2, 0.2, 0.75, 0.35, METAL)
          p.blob(x + 0.68, 1.15, z + d - 0.35, 2, 2, C.amber)
          break
        case "research":
        case "review":
          p.box(
            x + 0.15,
            z + d - 0.5,
            0.35,
            0.3,
            0.75,
            0.06,
            faces("paper", "paperD", "paperD"),
          )
          break
        case "schedule":
          p.box(
            x + 0.15,
            z + d - 0.5,
            0.3,
            0.3,
            0.75,
            0.08,
            faces("glowViolet", "glowViolet", "glowViolet"),
          )
          break
        case "publish":
          p.box(x + 0.15, z + d - 0.5, 0.3, 0.3, 0.75, 0.2, BOX)
          break
        case "analytics":
          p.box(x + 0.15, z + d - 0.5, 0.3, 0.25, 0.75, 0.04, DARK)
          break
      }
      break
    }
    case "office-chair":
      chair(
        p,
        cx,
        cz,
        f.facing,
        CHAIR,
        1.05,
        C[GLOW[f.owner as OfficeEmployeeId]],
      )
      break
    case "meeting-chair":
      chair(p, cx, cz, f.facing, faces("carpet", "carpet2", "chairL"), 0.95)
      break
    case "gaming-chair":
      chair(
        p,
        cx,
        cz,
        f.facing,
        DARK,
        1.3,
        C[
          (["glowTeal", "glowOrange", "glowPurple"] as const)[Number(f.variant)]
        ],
      )
      break
    case "plant":
      plant(p, f)
      break
    case "bookshelf":
    case "parcel-shelves": {
      p.box(x, z, w, d, 0, 1.75, WOOD)
      const books: ColorName[] = [
        "glowTeal",
        "glowCoral",
        "glowGold",
        "glowBlue",
        "glowPurple",
        "glowOrange",
      ]
      for (const shelf of [0.25, 0.85, 1.4]) {
        p.plateZ(x + 0.05, z + d + 0.001, w - 0.1, shelf + 0.4, 0.02, C.woodR)
        if (f.kind === "bookshelf") {
          for (let i = 0; i < 9; i++) {
            const bx = x + 0.1 + i * ((w - 0.2) / 9)
            p.plateZ(
              bx,
              z + d + 0.002,
              0.12,
              shelf,
              0.32 + (i % 3) * 0.04,
              C[books[((i + shelf * 10) % books.length) | 0]],
            )
          }
        } else {
          for (let i = 0; i < 3; i++)
            p.box(x + 0.15 + i * 0.6, z + 0.15, 0.45, d - 0.25, shelf, 0.3, BOX)
        }
      }
      break
    }
    case "globe":
      p.box(cx - 0.15, cz - 0.15, 0.3, 0.3, 0, 0.08, WOOD)
      p.line([cx, 0.08, cz], [cx, 0.7, cz], C.woodR)
      p.blob(cx, 0.85, cz, 6, 6, C.glowBlue)
      p.blob(cx - 0.05, 0.92, cz, 2, 3, C.leaf)
      p.px(cx, 0.85, cz, -3, -3, C.paper)
      break
    case "pinboard":
    case "checklist-board":
    case "wall-calendar":
    case "chart-wall": {
      const zf = z + d
      const back: number =
        f.kind === "pinboard"
          ? C.boxT
          : f.kind === "chart-wall"
            ? C.darkT
            : C.paper
      p.plateZ(x, zf, w, 0.55, 1.05, C.frameShade)
      p.plateZ(x + 0.06, zf + 0.001, w - 0.12, 0.6, 0.95, back)
      if (f.kind === "pinboard") {
        const notes: ColorName[] = [
          "glowGold",
          "glowCoral",
          "glowTeal",
          "paper",
          "glowBlue",
        ]
        notes.forEach((n, i) =>
          p.plateZ(
            x + 0.15 + i * 0.24,
            zf + 0.002,
            0.18,
            0.8 + (i % 2) * 0.35,
            0.22,
            C[n],
          ),
        )
      } else if (f.kind === "checklist-board") {
        for (let i = 0; i < 4; i++) {
          p.plateZ(
            x + 0.15,
            zf + 0.002,
            0.12,
            1.3 - i * 0.18,
            0.08,
            i < 3 ? C.green : C.paperD,
          )
          p.plateZ(
            x + 0.35,
            zf + 0.002,
            w - 0.55,
            1.32 - i * 0.18,
            0.04,
            C.paperD,
          )
        }
      } else if (f.kind === "wall-calendar") {
        p.plateZ(x + 0.06, zf + 0.002, w - 0.12, 1.35, 0.2, C.red)
        for (let r = 0; r < 4; r++)
          for (let c = 0; c < 6; c++)
            p.plateZ(
              x + 0.12 + c * 0.23,
              zf + 0.003,
              0.15,
              1.2 - r * 0.17,
              0.1,
              (r * 6 + c) % 7 === 3 ? C.glowViolet : C.paperD,
            )
      } else {
        const bars: ColorName[] = [
          "glowGold",
          "glowTeal",
          "glowCoral",
          "glowBlue",
          "glowGold",
          "glowViolet",
        ]
        bars.forEach((b, i) =>
          p.plateZ(
            x + 0.18 + i * 0.32,
            zf + 0.002,
            0.2,
            0.7,
            0.2 + ((i * 37) % 5) * 0.15,
            C[b],
          ),
        )
      }
      break
    }
    case "wall-clock":
      p.blob(cx, 1.45, z + d, 6, 6, C.frameShade)
      p.blob(cx, 1.45, z + d, 5, 5, C.paper)
      p.px(cx, 1.45, z + d, 0, -1, C.text)
      p.px(cx, 1.45, z + d, 0, -2, C.text)
      p.px(cx, 1.45, z + d, 1, 0, C.text)
      p.px(cx, 1.45, z + d, 2, 0, C.text)
      break
    case "armchair":
      p.box(x, z, w, d, 0, 0.42, SOFA)
      if (f.facing === "+x") p.box(x, z, 0.18, d, 0.42, 0.45, SOFA)
      else p.box(x + w - 0.18, z, 0.18, d, 0.42, 0.45, SOFA)
      p.box(x, z, w, 0.14, 0.42, 0.18, SOFA)
      p.box(x, z + d - 0.14, w, 0.14, 0.42, 0.18, SOFA)
      break
    case "floor-lamp":
      p.box(cx - 0.12, cz - 0.12, 0.24, 0.24, 0, 0.05, METAL)
      p.line([cx, 0.05, cz], [cx, 1.4, cz], C.metalR)
      p.box(
        cx - 0.18,
        cz - 0.18,
        0.36,
        0.36,
        1.35,
        0.25,
        faces("amber", "glowGold", "glowGold"),
      )
      break
    case "green-screen":
      p.plateZ(x, z + d, w, 0.1, 1.8, C.metalR)
      p.plateZ(x + 0.08, z + d + 0.001, w - 0.16, 0.15, 1.65, C.greenScreen)
      p.plateZ(x + 0.08, z + d + 0.002, w - 0.16, 0.15, 0.25, C.greenScreenD)
      break
    case "tripod-camera":
      p.line([cx, 1.1, cz], [cx - 0.25, 0, cz - 0.15], C.darkL)
      p.line([cx, 1.1, cz], [cx + 0.2, 0, cz - 0.2], C.darkL)
      p.line([cx, 1.1, cz], [cx, 0, cz + 0.25], C.darkL)
      p.box(cx - 0.18, cz - 0.12, 0.36, 0.24, 1.1, 0.25, DARK)
      p.box(cx + 0.18, cz - 0.06, 0.1, 0.12, 1.15, 0.12, METAL)
      p.dot(cx - 0.05, 1.3, cz + 0.12, C.red)
      break
    case "softbox":
      p.line([cx, 0, cz], [cx, 1.2, cz], C.metalR)
      p.box(cx - 0.3, cz - 0.3, 0.6, 0.5, 1.2, 0.45, WHITE)
      p.plateZ(cx - 0.25, cz + 0.21, 0.5, 1.25, 0.35, C.paper)
      break
    case "light-table":
      p.box(x + 0.05, z + 0.05, w - 0.1, d - 0.1, 0, 0.7, METAL)
      p.box(x, z, w, d, 0.7, 0.08, faces("paper", "metalL", "metalR"))
      p.flat(x + 0.2, z + 0.2, 0.4, 0.5, C.glowBlue, 0.79)
      p.flat(x + 0.65, z + 0.3, 0.35, 0.4, C.paperD, 0.79)
      break
    case "satellite-dish":
      p.box(cx - 0.2, cz - 0.2, 0.4, 0.4, 0, 0.2, METAL)
      p.line([cx, 0.2, cz], [cx, 0.8, cz], C.metalR)
      p.blob(cx - 0.05, 1.05, cz, 9, 7, C.whiteR)
      p.blob(cx - 0.1, 1.08, cz + 0.02, 7, 5, C.whiteT)
      p.line([cx - 0.1, 1.08, cz], [cx + 0.25, 1.4, cz - 0.1], C.metalR)
      p.dot(cx + 0.25, 1.4, cz - 0.1, C.glowCoral)
      break
    case "broadcast-console":
      p.box(x, z, w, d, 0, 0.75, DARK)
      for (let i = 0; i < 5; i++)
        p.dot(
          x + 0.2 + (i % 2) * 0.3,
          0.76,
          z + 0.2 + i * 0.22,
          C[
            (["glowCoral", "green", "amber", "glowBlue", "glowCoral"] as const)[
              i
            ]
          ],
        )
      p.box(x + 0.5, z + 0.3, 0.2, d - 0.6, 0.75, 0.35, DARK)
      break
    case "filing-cabinet":
      p.box(x, z, w, d, 0, 1.05, METAL)
      for (const y of [0.3, 0.65, 0.95])
        p.plateZ(x + 0.1, z + d + 0.001, w - 0.2, y, 0.03, C.metalR)
      break
    case "beanbag":
      p.blob(cx, 0.25, cz, 12, 7, C.glowGold)
      p.blob(cx - 0.1, 0.35, cz - 0.05, 8, 4, C.amber)
      break
    case "conference-table":
      p.box(cx - 0.15, cz - 0.15, 0.3, 0.3, 0, 0.65, METAL)
      p.box(x, z, w, d, 0.65, 0.08, WOOD)
      p.plateZ(x + 0.3, z + d + 0.001, w - 0.6, 0.68, 0.02, C.glowPurple)
      p.blob(cx, 1.1, cz, 5, 5, C.glowPurple)
      p.blob(cx - 0.05, 1.15, cz, 2, 2, C.paper)
      break
    case "meeting-screen":
      p.plateX(x + w, z, d, 0.7, 0.95, C.darkL)
      p.plateX(x + w + 0.001, z + 0.08, d - 0.16, 0.78, 0.8, C.glowBlue)
      p.plateX(x + w + 0.002, z + 0.25, 0.5, 1.15, 0.12, C.paper)
      p.plateX(x + w + 0.002, z + 0.25, 0.9, 0.95, 0.08, C.paper)
      break
    case "kitchen-island":
      p.box(x, z, w, d, 0, 0.88, WOOD)
      p.box(x - 0.05, z - 0.05, w + 0.1, d + 0.1, 0.88, 0.06, WHITE)
      // Microwave and coffee machine.
      p.box(x + 0.2, z + 0.1, 0.6, 0.45, 0.94, 0.32, WHITE)
      p.plateZ(x + 0.28, z + 0.551, 0.35, 0.99, 0.22, C.darkL)
      p.box(x + 1.2, z + 0.1, 0.4, 0.4, 0.94, 0.5, DARK)
      p.dot(x + 1.3, 1.32, z + 0.5, C.red)
      p.box(
        x + 1.3,
        z + 0.55,
        0.12,
        0.12,
        0.94,
        0.1,
        faces("paper", "paperD", "paperD"),
      )
      break
    case "fridge":
      p.box(x, z, w, d, 0, 1.85, WHITE)
      p.plateZ(x + 0.05, z + d + 0.001, w - 0.1, 1.15, 0.02, C.whiteR)
      p.line([x + w - 0.15, 1.3, z + d], [x + w - 0.15, 1.6, z + d], C.metalR)
      p.line([x + w - 0.15, 0.5, z + d], [x + w - 0.15, 0.9, z + d], C.metalR)
      p.plateZ(x + 0.15, z + d + 0.002, 0.2, 1.5, 0.12, C.glowCoral)
      break
    case "high-table":
      p.box(cx - 0.05, cz - 0.05, 0.1, 0.1, 0, 0.98, METAL)
      p.box(x, z, w, d, 0.98, 0.06, WOOD)
      p.box(
        cx + 0.05,
        cz - 0.1,
        0.1,
        0.1,
        1.04,
        0.1,
        faces("paper", "paperD", "paperD"),
      )
      break
    case "stools":
      for (const sz of [z + 0.2, z + d - 0.2]) {
        p.box(cx - 0.04, sz - 0.04, 0.08, 0.08, 0, 0.6, METAL)
        p.box(
          cx - 0.17,
          sz - 0.17,
          0.34,
          0.34,
          0.6,
          0.07,
          faces("glowCoral", "red", "red"),
        )
      }
      break
    case "gaming-desk": {
      p.box(x, z, w, d, 0, 0.7, DARK)
      const glow =
        C[
          (["glowTeal", "glowOrange", "glowPurple"] as const)[Number(f.variant)]
        ]
      p.box(cx - 0.05, z + 0.15, 0.1, 0.1, 0.7, 0.2, METAL)
      p.plateZ(x + 0.08, z + 0.3, w - 0.16, 0.88, 0.55, C.darkL)
      p.plateZ(x + 0.13, z + 0.301, w - 0.26, 0.92, 0.46, glow)
      p.plateZ(x + 0.25, z + 0.302, 0.2, 1.1, 0.12, C.paper)
      p.box(
        cx + 0.05,
        z + d - 0.25,
        0.25,
        0.12,
        0.7,
        0.04,
        faces("amber", "amber", "amber"),
      )
      break
    }
    case "sofa":
      p.box(x, z, w, d, 0, 0.36, SOFA)
      p.box(x + 0.2, z + 0.12, w - 0.2, d - 0.24, 0.36, 0.08, SOFA)
      p.box(x, z, 0.22, d, 0.36, 0.5, SOFA)
      p.box(x, z, w, 0.14, 0.36, 0.25, SOFA)
      p.box(x, z + d - 0.14, w, 0.14, 0.36, 0.25, SOFA)
      p.box(
        x + 0.25,
        z + 0.3,
        0.15,
        0.35,
        0.44,
        0.22,
        faces("glowGold", "amber", "amber"),
      )
      break
    case "coffee-table":
      p.box(x + 0.05, z + 0.05, w - 0.1, d - 0.1, 0, 0.3, WOOD)
      p.box(x, z, w, d, 0.3, 0.06, WOOD)
      p.box(
        cx - 0.06,
        cz - 0.06,
        0.12,
        0.12,
        0.36,
        0.1,
        faces("paper", "paperD", "paperD"),
      )
      break
    case "arcade":
      p.box(x, z, w, d, 0, 1.85, faces("glowPurple", "darkL", "darkR"))
      p.plateZ(x + 0.1, z + d + 0.001, w - 0.2, 0.3, 1.3, C.glowPurple)
      p.plateZ(x + 0.15, z + d + 0.002, w - 0.3, 1.55, 0.2, C.glowGold)
      p.plateX(x + w + 0.001, z + 0.15, d - 0.3, 1.6, 0.15, C.glowCoral)
      break
    case "reception-desk":
      p.box(x, z, w, d, 0, 1.0, WHITE)
      p.box(
        x - 0.05,
        z - 0.05,
        w + 0.1,
        d + 0.1,
        1.0,
        0.05,
        faces("glowBlue", "glowBlue", "glowBlue"),
      )
      p.plateX(x + w + 0.001, z + 0.3, d - 0.6, 0.35, 0.3, C.glowBlue)
      // The approval inbox tray (its count badge is drawn live).
      p.box(x + 0.15, cz - 0.3, 0.5, 0.6, 1.05, 0.12, METAL)
      p.box(
        x + 0.2,
        cz - 0.25,
        0.4,
        0.5,
        1.1,
        0.06,
        faces("paper", "paperD", "paperD"),
      )
      break
    case "water-cooler":
      p.box(cx - 0.22, cz - 0.22, 0.44, 0.44, 0, 0.85, WHITE)
      p.dot(cx + 0.15, 0.6, cz + 0.22, C.glowBlue)
      p.blob(cx, 1.08, cz, 5, 7, C.waterD)
      p.blob(cx - 0.03, 1.12, cz, 3, 5, C.water)
      break
    case "printer":
      p.box(x, z, w, d, 0, 0.6, faces("metalT", "metalL", "metalR"))
      p.box(x + 0.1, z + 0.1, w - 0.2, d - 0.2, 0.6, 0.18, WHITE)
      p.box(
        x + 0.25,
        z + 0.15,
        w - 0.5,
        d - 0.3,
        0.78,
        0.04,
        faces("paper", "paperD", "paperD"),
      )
      p.dot(x + w - 0.1, 0.45, z + d, C.green)
      break
    case "window": {
      // A tall window frame on the back edge, sky behind the glass.
      const wx = x + w
      p.plateX(wx, z, d, 0.1, 2.1, C.frame)
      p.plateX(wx + 0.001, z + 0.1, d - 0.2, 0.25, 1.8, C.sky)
      p.plateX(wx + 0.002, z + 0.1, d - 0.2, 0.25, 0.7, C.sky2)
      p.plateX(wx + 0.003, z + d / 2 - 0.04, 0.08, 0.25, 1.8, C.frame)
      p.plateX(wx + 0.003, z + 0.1, d - 0.2, 1.15, 0.06, C.frame)
      p.dot(wx, 1.7, z + 0.35, C.star)
      p.dot(wx, 1.5, z + 1.05, C.star)
      break
    }
    case "rug":
      break
  }
}

/** Seats: the sitter sits in front of seats facing the viewer, behind others. */
function furnitureDepth(f: Furniture) {
  const [cx, cz] = center(f)
  if (f.seats && f.facing) {
    const toward = f.facing === "+x" || f.facing === "+z"
    // Chairs facing the viewer are behind their sitter; facing away, in front.
    const seatDepth =
      f.kind === "sofa" ? depthOf(f.x + 0.4, f.z + 0.45) : depthOf(cx, cz)
    return seatDepth + (toward ? -0.2 : 0.2)
  }
  if (f.kind === "desk") return depthOf(cx, cz)
  return depthOf(cx, cz)
}

function furnitureItem(f: Furniture): ArtItem {
  const rect = footprintRect(
    f.x - 0.3,
    f.z - 0.3,
    f.w + 0.6,
    f.d + 0.6,
    HEIGHT[f.kind] ?? 1.2,
  )
  const p = new Painter(rect)
  drawFurniture(p, f)
  outline(p.g, C.outline)
  return { id: f.id, depth: furnitureDepth(f), rect, grid: p.g }
}

// ── Walls and plaques ─────────────────────────────────────────────────────────

/** Glass walls, split into roughly one-tile pieces so depth sorting works. */
function wallItems(): ArtItem[] {
  const items: ArtItem[] = []
  WALLS.forEach((wall, wi) => {
    const [ax, az] = wall.from
    const [bx, bz] = wall.to
    const alongX = az === bz
    const length = alongX ? bx - ax : bz - az
    const pieces = Math.max(1, Math.round(length))
    for (let k = 0; k < pieces; k++) {
      const t0 = (k / pieces) * length
      const t1 = ((k + 1) / pieces) * length
      const x0 = alongX ? ax + t0 : ax
      const z0 = alongX ? az : az + t0
      const w = alongX ? t1 - t0 : 0
      const d = alongX ? 0 : t1 - t0
      const rect = footprintRect(
        x0 - 0.1,
        z0 - 0.1,
        w + 0.2,
        d + 0.2,
        WALL_HEIGHT + 0.2,
      )
      const p = new Painter(rect)
      const h = WALL_HEIGHT
      if (alongX) {
        p.plateZ(x0, z0, w, 0.05, h - 0.1, C.glass)
        p.plateZ(x0, z0, w, h - 0.35, 0.06, C.glassHi)
        p.box(
          x0,
          z0 - 0.04,
          w,
          0.08,
          h - 0.05,
          0.07,
          faces("frame", "frameShade", "frameShade"),
        )
        p.box(
          x0,
          z0 - 0.04,
          w,
          0.08,
          0,
          0.06,
          faces("frameShade", "frameShade", "frameShade"),
        )
      } else {
        p.plateX(x0, z0, d, 0.05, h - 0.1, C.glass)
        p.plateX(x0, z0, d, h - 0.35, 0.06, C.glassHi)
        p.box(
          x0 - 0.04,
          z0,
          0.08,
          d,
          h - 0.05,
          0.07,
          faces("frame", "frameShade", "frameShade"),
        )
        p.box(
          x0 - 0.04,
          z0,
          0.08,
          d,
          0,
          0.06,
          faces("frameShade", "frameShade", "frameShade"),
        )
      }
      // Posts at the ends of each wall run.
      if (k === 0)
        p.box(
          ax - 0.05,
          az - 0.05,
          0.1,
          0.1,
          0,
          h + 0.05,
          faces("frame", "frameShade", "frameShade"),
        )
      if (k === pieces - 1)
        p.box(
          bx - 0.05,
          bz - 0.05,
          0.1,
          0.1,
          0,
          h + 0.05,
          faces("frame", "frameShade", "frameShade"),
        )
      const mid = [x0 + w / 2, z0 + d / 2]
      items.push({
        id: `wall:${wi}:${k}`,
        depth: depthOf(mid[0], mid[1], 0.05),
        rect,
        grid: p.g,
      })
    }
  })
  return items
}

/** Plaque text for a room door. */
export function plaqueText(room: RoomId) {
  const def = ROOMS[room]
  return def.kind === "private"
    ? getOfficeEmployee(room as OfficeEmployeeId).plaque
    : def.name.toUpperCase().replace("GAMING & REST LOUNGE", "LOUNGE")
}

/** Door position (floor point at the middle of the doorway) of a walled room. */
export function doorPoint(room: RoomId): [number, number] {
  const def = ROOMS[room]
  const door = def.door!
  const mid = (door.from + door.to) / 2
  const { x0, x1, z0, z1 } = def.bounds
  switch (door.wall) {
    case "north":
      return [mid, z0]
    case "south":
      return [mid, z1]
    case "west":
      return [x0, mid]
    case "east":
      return [x1, mid]
  }
}

/** Height of a plaque above the floor: just over the glass wall cap. */
const PLAQUE_Y = WALL_HEIGHT + 0.55
const PLAQUE_H = 11

/**
 * Where people stand or sit and stay a while (desks, seats, spots, doors,
 * handoff stops): a plaque must never sit under their nameplates.
 */
export const RESTING_NODES = NAV_NODES.filter(
  (n) =>
    n.spot !== undefined ||
    n.id.startsWith("door:") ||
    HANDOFF_STOPS.includes(n.id),
)

/** The widest nameplate (the longest name), for placement checks. */
const WIDEST = estimateNameplate(
  officeEmployees.reduce((a, e) => (e.name.length > a.length ? e.name : a), ""),
)

/** Resting nameplates at zoom 1 (the largest they get relative to the art). */
export const restingNameplates = () =>
  RESTING_NODES.map((n) => {
    const [x, y] = project(n.x, 0, n.z)
    return { node: n.id, rect: nameplateRect(x, y, WIDEST) }
  })

function plaqueRectAt(text: string, x: number, z: number, y = PLAQUE_Y) {
  const [sx, sy] = project(x, y, z)
  const w = textWidth(text) + 6
  return {
    x: Math.round(sx - w / 2),
    y: Math.round(sy - PLAQUE_H),
    w,
    h: PLAQUE_H,
  }
}

/**
 * Plaques hang on the back of their room (the north and west walls, which
 * are the far side in this view), at the point nearest a back wall's middle
 * where no resting nameplate and no other plaque overlaps them. Deterministic.
 */
type Anchor = [x: number, z: number, y: number]

function plaqueAnchors(): Map<RoomId, Anchor> {
  const plates = restingNameplates().map((p) => p.rect)
  const chosen = new Map<RoomId, Anchor>()
  const taken: ReturnType<typeof plaqueRectAt>[] = []
  for (const room of WALLED_ROOMS) {
    const text = plaqueText(room.id)
    const { x0, x1, z0, z1 } = room.bounds
    const along = (from: number, to: number) => {
      const mid = (from + to) / 2
      const steps: number[] = []
      for (let d = 0; d <= (to - from) / 2 - 0.5; d += 0.25)
        steps.push(...(d === 0 ? [mid] : [mid - d, mid + d]))
      return steps
    }
    // Above the back walls first; failing that, on the floor just inside them.
    const candidates: Anchor[] = [PLAQUE_Y, 0.15].flatMap((y) => {
      const inset = y === PLAQUE_Y ? 0 : 0.45
      return [
        ...along(x0, x1).map((x): Anchor => [x, z0 + inset, y]),
        ...along(z0, z1).map((z): Anchor => [x0 + inset, z, y]),
      ]
    })
    const clear = candidates.find(([x, z, y]) => {
      const rect = plaqueRectAt(text, x, z, y)
      return (
        !plates.some((p) => overlaps(rect, p)) &&
        !taken.some((t) => overlaps(rect, t))
      )
    })
    const at = clear ?? candidates[0]
    chosen.set(room.id, at)
    taken.push(plaqueRectAt(text, ...at))
  }
  return chosen
}

let anchors: Map<RoomId, Anchor> | null = null
/** Where each room's plaque hangs: floor point (x, z) and height y. */
export function plaqueAnchor(room: RoomId): Anchor {
  anchors ??= plaqueAnchors()
  return anchors.get(room)!
}

/**
 * Screen-aligned name plaques on the back wall of each walled room. Drawn
 * per frame (not in the static layer), so the renderer can hide one that a
 * walking colleague's nameplate passes over.
 */
export function buildPlaques(): ArtItem[] {
  return WALLED_ROOMS.map((room) => {
    const text = plaqueText(room.id)
    const [ax, az, ay] = plaqueAnchor(room.id)
    const rect = plaqueRectAt(text, ax, az, ay)
    const { w, h } = rect
    const g = createGrid(w, h)
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const edge = x === 0 || y === 0 || x === w - 1 || y === h - 1
        g.px[y * w + x] = edge ? C.plaqueEdge : C.plaque
      }
    drawText(g, text, 3, 3, C.text)
    return {
      id: `plaque:${room.id}`,
      depth: depthOf(ax, az, 0.6),
      rect,
      grid: g,
    }
  })
}

/** Every static piece of art in the office (plaques: buildPlaques). */
export function buildItems(): ArtItem[] {
  return [
    ...FURNITURE.filter((f) => f.kind !== "rug").map(furnitureItem),
    ...wallItems(),
  ]
}

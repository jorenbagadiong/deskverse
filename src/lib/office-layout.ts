/**
 * Furniture layout of Deskverse HQ: one list that both the navigation
 * (obstacles, tests/navigation.test.ts) and the canvas art read, so walking
 * paths and drawn furniture can never drift apart.
 *
 * Every piece has a rectangular floor footprint from (x, z) to (x + w, z + d)
 * in tile units. `solid` pieces block walking; a seat (chair, sofa cushion)
 * lists the seat nodes allowed to step into it.
 */
import {
  isBackRow,
  OFFICE_EMPLOYEE_IDS,
  privateRoomBounds,
  type OfficeEmployeeId,
  type RoomId,
} from "@/config/office"

export type Facing = "+x" | "-x" | "+z" | "-z"

export type FurnitureKind =
  // Private offices
  | "desk"
  | "office-chair"
  | "rug"
  | "plant"
  | "bookshelf"
  | "globe"
  | "pinboard"
  | "armchair"
  | "floor-lamp"
  | "green-screen"
  | "tripod-camera"
  | "softbox"
  | "light-table"
  | "checklist-board"
  | "wall-calendar"
  | "wall-clock"
  | "satellite-dish"
  | "parcel-shelves"
  | "broadcast-console"
  | "chart-wall"
  | "filing-cabinet"
  | "beanbag"
  // Shared rooms and hallways
  | "conference-table"
  | "meeting-chair"
  | "meeting-screen"
  | "kitchen-island"
  | "fridge"
  | "high-table"
  | "stools"
  | "gaming-desk"
  | "gaming-chair"
  | "sofa"
  | "coffee-table"
  | "arcade"
  | "reception-desk"
  | "water-cooler"
  | "printer"
  | "window"

export type Furniture = {
  id: string
  kind: FurnitureKind
  room: RoomId
  x: number
  z: number
  w: number
  d: number
  /** Which way the front faces (chairs, screens, shelves). */
  facing?: Facing
  solid: boolean
  /** Seat nodes that may step into this piece (sitting down). */
  seats?: readonly string[]
  /** Kind-specific detail, e.g. the desk's workstation or a color key. */
  variant?: string
  /** Owner of a private-office piece. */
  owner?: OfficeEmployeeId
}

const piece = (
  id: string,
  kind: FurnitureKind,
  room: RoomId,
  x: number,
  z: number,
  w: number,
  d: number,
  extra: Partial<Furniture> = {},
): Furniture => ({ id, kind, room, x, z, w, d, solid: true, ...extra })

// ── Private offices ───────────────────────────────────────────────────────────

/** Seat and paths inside a private office, in local coordinates. */
export const PRIVATE_SEAT = { x: 2.0, z: 2.5 } as const

/** Themed props per employee, local to the office's (x0, z0). */
const THEMED: Record<
  OfficeEmployeeId,
  Omit<Furniture, "id" | "room" | "solid" | "owner">[]
> = {
  scout: [
    { kind: "bookshelf", x: 0.3, z: 0.05, w: 1.6, d: 0.55, facing: "+z" },
    { kind: "globe", x: 5.55, z: 0.65, w: 0.7, d: 0.7 },
    { kind: "pinboard", x: 3.9, z: 0.02, w: 1.4, d: 0.15, facing: "+z" },
  ],
  quill: [
    { kind: "bookshelf", x: 0.3, z: 0.05, w: 1.6, d: 0.55, facing: "+z" },
    { kind: "armchair", x: 5.6, z: 0.8, w: 0.8, d: 0.8, facing: "+x" },
    { kind: "floor-lamp", x: 6.5, z: 0.2, w: 0.35, d: 0.35 },
  ],
  pixel: [
    { kind: "green-screen", x: 4.2, z: 0.02, w: 2.4, d: 0.2, facing: "+z" },
    { kind: "tripod-camera", x: 4.75, z: 1.3, w: 0.5, d: 0.5 },
    { kind: "softbox", x: 6.1, z: 2.2, w: 0.6, d: 0.6 },
  ],
  vera: [
    { kind: "light-table", x: 5.6, z: 0.6, w: 1.2, d: 1.2 },
    {
      kind: "checklist-board",
      x: 0.4,
      z: 0.02,
      w: 1.4,
      d: 0.15,
      facing: "+z",
    },
  ],
  tempo: [
    { kind: "wall-calendar", x: 0.5, z: 0.02, w: 1.6, d: 0.15, facing: "+z" },
    { kind: "wall-clock", x: 2.6, z: 0.02, w: 0.5, d: 0.12, facing: "+z" },
  ],
  relay: [
    { kind: "parcel-shelves", x: 0.3, z: 0.05, w: 2.0, d: 0.6, facing: "+z" },
    { kind: "satellite-dish", x: 5.8, z: 0.6, w: 0.9, d: 0.9 },
    {
      kind: "broadcast-console",
      x: 6.1,
      z: 2.2,
      w: 0.8,
      d: 1.4,
      facing: "-x",
    },
  ],
  ledger: [
    { kind: "chart-wall", x: 0.4, z: 0.02, w: 2.2, d: 0.15, facing: "+z" },
    { kind: "filing-cabinet", x: 5.9, z: 0.05, w: 0.8, d: 0.6, facing: "+z" },
    // Ledger naps here when off duty (DV-002C Phase 3): a seat like a chair.
    { kind: "beanbag", x: 5.6, z: 3.3, w: 0.9, d: 0.9, seats: ["nap:ledger"] },
  ],
}

const WORKSTATION: Record<OfficeEmployeeId, string> = {
  scout: "research",
  quill: "writing",
  pixel: "video",
  vera: "review",
  tempo: "schedule",
  relay: "publish",
  ledger: "analytics",
}

function privateOffice(id: OfficeEmployeeId): Furniture[] {
  const { x0, z0 } = privateRoomBounds(id)
  const at = (f: Omit<Furniture, "id" | "room" | "solid">, i: number) =>
    piece(`${id}:${f.kind}:${i}`, f.kind, id, x0 + f.x, z0 + f.z, f.w, f.d, {
      ...f,
      x: x0 + f.x,
      z: z0 + f.z,
      owner: id,
      solid: f.kind !== "rug",
    })
  return [
    at({ kind: "rug", x: 0.9, z: 1.0, w: 3.6, d: 3.0, variant: id }, 0),
    at(
      {
        kind: "desk",
        x: 2.6,
        z: 1.5,
        w: 1.0,
        d: 2.0,
        facing: "-x",
        variant: WORKSTATION[id],
      },
      0,
    ),
    at(
      {
        kind: "office-chair",
        x: PRIVATE_SEAT.x - 0.35,
        z: PRIVATE_SEAT.z - 0.35,
        w: 0.7,
        d: 0.7,
        facing: "+x",
        seats: [`desk:${id}`],
        variant: id,
      },
      0,
    ),
    // Front-left corner plant (front wall for the back row, back for the front row).
    at(
      {
        kind: "plant",
        x: 0.35,
        z: isBackRow(id) ? 4.05 : 3.95,
        w: 0.6,
        d: 0.6,
      },
      0,
    ),
    ...THEMED[id].map((f, i) => at(f, i)),
  ]
}

// ── Shared rooms ──────────────────────────────────────────────────────────────

/** Meeting Room: conference table, eight chairs facing it. */
export const MEETING_TABLE = { x: 2.1, z: 9.4, w: 3.0, d: 1.2 } as const
export const MEETING_CHAIRS: { x: number; z: number; facing: Facing }[] = [
  ...[2.6, 3.6, 4.6].map((x) => ({ x, z: 8.8, facing: "+z" as const })),
  ...[2.6, 3.6, 4.6].map((x) => ({ x, z: 11.2, facing: "-z" as const })),
  { x: 1.4, z: 10.0, facing: "+x" },
  { x: 5.8, z: 10.0, facing: "-x" },
]

/** Gaming stations along the lounge's back wall. */
export const GAMING_X = [17.2, 18.6, 20.0] as const

const shared: Furniture[] = [
  // Meeting Room
  piece("meeting:rug", "rug", "meeting", 1.0, 8.2, 5.2, 3.6, {
    solid: false,
    variant: "meeting",
  }),
  piece(
    "meeting:table",
    "conference-table",
    "meeting",
    MEETING_TABLE.x,
    MEETING_TABLE.z,
    MEETING_TABLE.w,
    MEETING_TABLE.d,
  ),
  ...MEETING_CHAIRS.map((c, i) =>
    piece(
      `meeting:chair:${i + 1}`,
      "meeting-chair",
      "meeting",
      c.x - 0.25,
      c.z - 0.25,
      0.5,
      0.5,
      { facing: c.facing, seats: [`meeting:${i + 1}`] },
    ),
  ),
  piece("meeting:screen", "meeting-screen", "meeting", 0.02, 9.2, 0.18, 1.6, {
    facing: "+x",
  }),
  piece("meeting:plant", "plant", "meeting", 7.2, 12.2, 0.6, 0.6),

  // Pantry
  piece("pantry:island", "kitchen-island", "pantry", 10.5, 9.2, 2.0, 1.0),
  piece("pantry:fridge", "fridge", "pantry", 12.6, 7.05, 0.9, 0.75, {
    facing: "+z",
  }),
  piece("pantry:high-table", "high-table", "pantry", 12.25, 11.5, 0.7, 0.7),
  piece("pantry:stools", "stools", "pantry", 12.95, 11.4, 0.55, 0.9),
  piece("pantry:plant", "plant", "pantry", 8.1, 12.2, 0.6, 0.6),

  // Gaming & Rest Lounge
  piece("lounge:rug", "rug", "lounge", 15.2, 9.9, 3.0, 2.1, {
    solid: false,
    variant: "lounge",
  }),
  ...GAMING_X.map((x, i) =>
    piece(
      `lounge:gaming-desk:${i + 1}`,
      "gaming-desk",
      "lounge",
      x - 0.5,
      7.1,
      1.0,
      0.6,
      {
        facing: "+z",
        variant: String(i),
      },
    ),
  ),
  ...GAMING_X.map((x, i) =>
    piece(
      `lounge:gaming-chair:${i + 1}`,
      "gaming-chair",
      "lounge",
      x - 0.25,
      8.15,
      0.5,
      0.5,
      { facing: "-z", seats: [`gaming:${i + 1}`], variant: String(i) },
    ),
  ),
  piece("lounge:sofa", "sofa", "lounge", 14.1, 10.0, 0.7, 1.8, {
    facing: "+x",
    seats: ["lounge:1", "lounge:2"],
  }),
  piece("lounge:armchair", "armchair", "lounge", 17.25, 10.55, 0.7, 0.7, {
    facing: "-x",
    seats: ["lounge:3"],
  }),
  piece("lounge:coffee-table", "coffee-table", "lounge", 16.0, 10.6, 0.6, 0.6),
  piece("lounge:arcade", "arcade", "lounge", 20.1, 11.6, 0.8, 1.0, {
    facing: "-x",
  }),
  piece("lounge:lamp", "floor-lamp", "lounge", 14.2, 12.3, 0.4, 0.4),
  piece("lounge:plant", "plant", "lounge", 20.3, 9.6, 0.6, 0.6),

  // Reception
  piece("reception:desk", "reception-desk", "reception", 24.6, 10.2, 0.8, 2.6, {
    facing: "-x",
  }),
  piece("reception:plant", "plant", "reception", 27.1, 8.8, 0.6, 0.6),
  piece("reception:plant-2", "plant", "reception", 27.1, 13.6, 0.6, 0.6),

  // Hallways
  piece("hall:cooler-1", "water-cooler", "operations", 26.9, 7.2, 0.6, 0.6, {
    facing: "-x",
  }),
  piece("hall:cooler-2", "water-cooler", "operations", 26.8, 16.7, 0.6, 0.6, {
    facing: "-x",
  }),
  piece("hall:printer", "printer", "operations", 22.6, 19.0, 1.0, 0.6, {
    facing: "-z",
  }),
  piece("hall:window-1", "window", "operations", -0.08, 5.3, 0.12, 1.4, {
    facing: "+x",
    solid: false,
  }),
  piece("hall:window-2", "window", "operations", -0.08, 13.3, 0.12, 1.4, {
    facing: "+x",
    solid: false,
  }),
  piece("hall:plant-1", "plant", "operations", 27.2, 19.2, 0.6, 0.6),
  piece("hall:plant-2", "plant", "operations", 21.3, 19.2, 0.6, 0.6),
  piece("hall:plant-3", "plant", "operations", 27.3, 15.1, 0.5, 0.5),
]

export const FURNITURE: Furniture[] = [
  ...OFFICE_EMPLOYEE_IDS.flatMap(privateOffice),
  ...shared,
]

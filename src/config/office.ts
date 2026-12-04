import type { EmployeeStatus } from "@/config/employee-status"
import { employees, type Employee } from "@/config/employees"

/**
 * Typed registry of Deskverse HQ (DV-002C): the seven employees, their
 * chibi looks and simulated task copy, and the single-floor map of private
 * and shared rooms. The canvas office, employee list, detail panel, status
 * card and floor plan all render from these arrays.
 *
 * World units are floor tiles. +x runs to the screen's lower right and +z to
 * its lower left (2:1 isometric), so the back edges of the floor are z = 0
 * and x = 0 and the front edges are x = OFFICE_BOUNDS.x1 and z = .z1.
 */

export type OfficeEmployeeId =
  "scout" | "quill" | "pixel" | "vera" | "tempo" | "relay" | "ledger"

/** Shared spaces. "operations" is the hallway ring that links every room. */
export type SharedRoomId =
  "operations" | "meeting" | "pantry" | "lounge" | "reception"

/** Every employee has a private, glass-walled office named after them. */
export type RoomId = SharedRoomId | OfficeEmployeeId

export type RoomBounds = { x0: number; x1: number; z0: number; z1: number }

export type WallSide = "north" | "south" | "west" | "east"

/** One door per walled room: a gap in one wall, between `from` and `to`. */
export type Door = { wall: WallSide; from: number; to: number }

export type FloorKind =
  "hallway" | "private" | "carpet" | "pantry" | "wood" | "reception"

export type RoomDefinition = {
  id: RoomId
  name: string
  /** Short label for compact controls. */
  short: string
  description: string
  kind: "private" | "shared" | "hallway"
  bounds: RoomBounds
  /** Walled rooms have exactly one door facing the hallway. */
  door: Door | null
  floor: FloorKind
}

/** The whole floor (the diorama base). */
export const OFFICE_BOUNDS: RoomBounds = { x0: 0, x1: 28, z0: 0, z1: 20 }

export const PRIVATE_ROOM = { width: 7, depth: 5 } as const

/** Private offices: four along the back (pipeline start), three in front. */
const TOP_ROW = ["scout", "quill", "pixel", "vera"] as const
const BOTTOM_ROW = ["ledger", "relay", "tempo"] as const

export function privateRoomBounds(id: OfficeEmployeeId): RoomBounds {
  const top = TOP_ROW.indexOf(id as (typeof TOP_ROW)[number])
  if (top >= 0)
    return {
      x0: top * PRIVATE_ROOM.width,
      x1: (top + 1) * PRIVATE_ROOM.width,
      z0: 0,
      z1: PRIVATE_ROOM.depth,
    }
  const bottom = BOTTOM_ROW.indexOf(id as (typeof BOTTOM_ROW)[number])
  return {
    x0: bottom * PRIVATE_ROOM.width,
    x1: (bottom + 1) * PRIVATE_ROOM.width,
    z0: OFFICE_BOUNDS.z1 - PRIVATE_ROOM.depth,
    z1: OFFICE_BOUNDS.z1,
  }
}

/** Back-row offices open to the south, front-row offices to the north. */
export const isBackRow = (id: OfficeEmployeeId) =>
  (TOP_ROW as readonly string[]).includes(id)

/** Door position inside a private office's door wall (local x from x0). */
export const PRIVATE_DOOR = { from: 4, to: 5.4 } as const

export type WorkstationKind =
  | "research"
  | "writing"
  | "video"
  | "review"
  | "schedule"
  | "publish"
  | "analytics"

/**
 * Composable chibi office-worker design: every employee shares one sprite
 * rig; these fields pick layers and palettes (src/lib/office-sprites).
 */
export type CharacterLook = {
  hair:
    | "messy-cap"
    | "long-bun"
    | "messy"
    | "silver-bun"
    | "short"
    | "pigtails"
    | "short-grey"
  outfit: "shirt" | "collar-top" | "blazer" | "vest-tie"
  glasses: boolean
  /** Small extra that keeps the silhouette readable when faces are tiny. */
  extra:
    "backpack" | "headphones" | "lanyard" | "watch" | "messenger-bag" | null
  prop:
    | "magnifier"
    | "notebook"
    | "camera"
    | "clipboard"
    | "planner"
    | "parcel"
    | "tablet"
  /** Resting eye shape: the core of each personality. */
  eyes: "round" | "pill" | "half" | "narrow"
  mouth: "smile" | "flat" | "grin"
}

export type OfficeEmployeeDefinition = {
  id: OfficeEmployeeId
  agentTitle: string
  summary: string
  personality: string
  /** Bright identity color; equals the dark-theme `--identity-*` token. */
  glow: string
  workstation: WorkstationKind
  look: CharacterLook
  /** Plaque by the office door, e.g. "SCOUT · RESEARCH". */
  plaque: string
  initialStatus: EmployeeStatus
  /** Simulated task description shown for each state. */
  tasks: Record<EmployeeStatus, string>
}

export type OfficeEmployee = OfficeEmployeeDefinition &
  Pick<Employee, "name" | "role" | "colorToken">

const definitions: OfficeEmployeeDefinition[] = [
  {
    id: "scout",
    agentTitle: "Research Agent",
    summary: "Finds sources, trends and facts for upcoming content.",
    personality: "Curious explorer",
    glow: "#2dd4bf",
    workstation: "research",
    look: {
      hair: "messy-cap",
      outfit: "shirt",
      glasses: false,
      extra: "backpack",
      prop: "magnifier",
      eyes: "round",
      mouth: "smile",
    },
    plaque: "SCOUT · RESEARCH",
    initialStatus: "working",
    tasks: {
      idle: "Waiting for a research request.",
      working: "Scanning sources for this week's trend brief.",
      waiting: "Trend brief ready. Needs your approval.",
      completed: "Delivered the trend brief to Quill.",
      failed: "Couldn't reach the sample source library.",
    },
  },
  {
    id: "quill",
    agentTitle: "Scriptwriter",
    summary: "Turns research into clear, engaging video scripts.",
    personality: "Focused storyteller",
    glow: "#c084fc",
    workstation: "writing",
    look: {
      hair: "long-bun",
      outfit: "collar-top",
      glasses: true,
      extra: null,
      prop: "notebook",
      eyes: "half",
      mouth: "flat",
    },
    plaque: "QUILL · WRITING",
    initialStatus: "idle",
    tasks: {
      idle: "Waiting for a research brief.",
      working: "Drafting the script for the product teaser.",
      waiting: "Script draft ready. Needs your approval.",
      completed: "Script approved and handed to Pixel.",
      failed: "Brief is missing the target audience.",
    },
  },
  {
    id: "pixel",
    agentTitle: "Video Creator",
    summary: "Turns approved scripts into short videos.",
    personality: "Expressive creative",
    glow: "#fb923c",
    workstation: "video",
    look: {
      hair: "messy",
      outfit: "shirt",
      glasses: false,
      extra: "headphones",
      prop: "camera",
      eyes: "pill",
      mouth: "grin",
    },
    plaque: "PIXEL · VIDEO",
    initialStatus: "waiting",
    tasks: {
      idle: "Waiting for an approved script.",
      working: "Rendering the 30-second product teaser.",
      waiting: "Teaser cut ready. Needs your approval.",
      completed: "Exported the teaser for publishing.",
      failed: "Render stopped: sample footage missing.",
    },
  },
  {
    id: "vera",
    agentTitle: "Quality Reviewer",
    summary: "Checks every deliverable before it ships.",
    personality: "Observant inspector",
    glow: "#60a5fa",
    workstation: "review",
    look: {
      hair: "silver-bun",
      outfit: "blazer",
      glasses: true,
      extra: "lanyard",
      prop: "clipboard",
      eyes: "narrow",
      mouth: "flat",
    },
    plaque: "VERA · QUALITY",
    initialStatus: "idle",
    tasks: {
      idle: "Waiting for the next deliverable.",
      working: "Reviewing the teaser against the brand checklist.",
      waiting: "Review notes ready. Needs your sign-off.",
      completed: "Teaser passed quality review.",
      failed: "Found a contrast issue in the captions.",
    },
  },
  {
    id: "tempo",
    agentTitle: "Scheduler",
    summary: "Plans when each piece of content goes out.",
    personality: "Calm organizer",
    glow: "#a78bfa",
    workstation: "schedule",
    look: {
      hair: "short",
      outfit: "collar-top",
      glasses: false,
      extra: "watch",
      prop: "planner",
      eyes: "half",
      mouth: "smile",
    },
    plaque: "TEMPO · SCHEDULE",
    initialStatus: "idle",
    tasks: {
      idle: "Calendar is up to date.",
      working: "Arranging next week's posting schedule.",
      waiting: "Proposed schedule needs your approval.",
      completed: "Schedule confirmed for next week.",
      failed: "Two posts overlap in the same time slot.",
    },
  },
  {
    id: "relay",
    agentTitle: "Publisher",
    summary: "Delivers finished content to the right channels.",
    personality: "Energetic messenger",
    glow: "#fb7185",
    workstation: "publish",
    look: {
      hair: "pigtails",
      outfit: "shirt",
      glasses: false,
      extra: "messenger-bag",
      prop: "parcel",
      eyes: "round",
      mouth: "grin",
    },
    plaque: "RELAY · PUBLISH",
    initialStatus: "working",
    tasks: {
      idle: "Outbox is empty.",
      working: "Sending the teaser to the sample channels.",
      waiting: "Ready to publish. Needs your go-ahead.",
      completed: "Teaser published to all sample channels.",
      failed: "Upload rejected: missing thumbnail.",
    },
  },
  {
    id: "ledger",
    agentTitle: "Analytics Agent",
    summary: "Measures how content performs and spots trends.",
    personality: "Analytical thinker",
    glow: "#fbbf24",
    workstation: "analytics",
    look: {
      hair: "short-grey",
      outfit: "vest-tie",
      glasses: true,
      extra: null,
      prop: "tablet",
      eyes: "pill",
      mouth: "flat",
    },
    plaque: "LEDGER · ANALYTICS",
    initialStatus: "completed",
    tasks: {
      idle: "Dashboards are current.",
      working: "Comparing last week's engagement by channel.",
      waiting: "Weekly report ready. Needs your review.",
      completed: "Compiled last week's engagement report.",
      failed: "Analytics export came back empty.",
    },
  },
]

export const officeEmployees: OfficeEmployee[] = definitions.map(
  (definition) => {
    const base = employees.find((e) => e.id === definition.id)
    if (!base)
      throw new Error(
        `Office employee "${definition.id}" is missing from the roster`,
      )
    return {
      ...definition,
      name: base.name,
      role: base.role,
      colorToken: base.colorToken,
    }
  },
)

export function getOfficeEmployee(id: OfficeEmployeeId): OfficeEmployee {
  const employee = officeEmployees.find((e) => e.id === id)
  if (!employee) throw new Error(`Unknown office employee "${id}"`)
  return employee
}

export const OFFICE_EMPLOYEE_IDS = officeEmployees.map((e) => e.id)

// ── Rooms ─────────────────────────────────────────────────────────────────────

const privateRoom = (e: OfficeEmployeeDefinition): RoomDefinition => {
  const bounds = privateRoomBounds(e.id)
  const back = isBackRow(e.id)
  return {
    id: e.id,
    name: `${e.id[0].toUpperCase()}${e.id.slice(1)}'s office`,
    short: `${e.id[0].toUpperCase()}${e.id.slice(1)}`,
    description: e.plaque,
    kind: "private",
    bounds,
    door: {
      wall: back ? "south" : "north",
      from: bounds.x0 + PRIVATE_DOOR.from,
      to: bounds.x0 + PRIVATE_DOOR.to,
    },
    floor: "private",
  }
}

const sharedRooms: RoomDefinition[] = [
  {
    id: "operations",
    name: "Operations",
    short: "Operations",
    description: "The hallway that links every room: the handoff route",
    kind: "hallway",
    // Framed by the room view: the hallway ring west of reception, with the
    // shared rooms inside it. (roomAt() counts any hallway tile as here.)
    bounds: { x0: 0, x1: 23, z0: 5, z1: 15 },
    door: null,
    floor: "hallway",
  },
  {
    id: "meeting",
    name: "Meeting Room",
    short: "Meeting",
    description: "Conference table with eight seats and a screen",
    kind: "shared",
    bounds: { x0: 0, x1: 8, z0: 7, z1: 13 },
    door: { wall: "north", from: 5.6, to: 7 },
    floor: "carpet",
  },
  {
    id: "pantry",
    name: "Pantry",
    short: "Pantry",
    description: "Coffee island, fridge and a high table",
    kind: "shared",
    bounds: { x0: 8, x1: 14, z0: 7, z1: 13 },
    door: { wall: "north", from: 9, to: 10.4 },
    floor: "pantry",
  },
  {
    id: "lounge",
    name: "Gaming & Rest Lounge",
    short: "Lounge",
    description: "Three gaming stations, a sofa, a lounge chair and an arcade",
    kind: "shared",
    bounds: { x0: 14, x1: 21, z0: 7, z1: 13 },
    door: { wall: "north", from: 14.6, to: 16 },
    floor: "wood",
  },
  {
    id: "reception",
    name: "Reception",
    short: "Reception",
    description: "Front desk with the approval inbox",
    kind: "shared",
    bounds: { x0: 23, x1: 28, z0: 8.5, z1: 14.5 },
    door: { wall: "west", from: 10.8, to: 12.2 },
    floor: "reception",
  },
]

export const ROOMS: Record<RoomId, RoomDefinition> = Object.fromEntries(
  [...sharedRooms, ...definitions.map(privateRoom)].map((r) => [r.id, r]),
) as Record<RoomId, RoomDefinition>

/** Rooms in switcher order: shared spaces, then the private offices. */
export const ROOM_IDS: readonly RoomId[] = [
  "operations",
  "pantry",
  "lounge",
  "meeting",
  "reception",
  ...definitions.map((d) => d.id),
]

/** Rooms with glass walls (everything except the hallway). */
export const WALLED_ROOMS = ROOM_IDS.map((id) => ROOMS[id]).filter(
  (r) => r.kind !== "hallway",
)

const inside = (b: RoomBounds, x: number, z: number) =>
  x >= b.x0 && x <= b.x1 && z >= b.z0 && z <= b.z1

/** The room that contains a floor point; the hallway counts as Operations. */
export function roomAt(x: number, z: number): RoomId | null {
  for (const room of WALLED_ROOMS) if (inside(room.bounds, x, z)) return room.id
  return inside(OFFICE_BOUNDS, x, z) ? "operations" : null
}

/** Camera views: the whole office or one room. */
export type ViewMode = "office" | RoomId

/**
 * Walkable navigation for Deskverse HQ (DV-002C): one floor of private
 * offices and shared rooms around a hallway ring, as a hand-placed waypoint
 * graph plus the wall and furniture footprints it routes around.
 *
 * Pure data and functions (no DOM), so routes are deterministic and
 * unit-tested (tests/navigation.test.ts). The canvas only samples
 * `positionAt(route, distance)` each frame.
 *
 * Coordinates are floor tiles: x ∈ [0, 28], z ∈ [0, 20], y = 0 (Vec3 keeps a
 * y so positions stay 3-component). Furniture comes from office-layout.ts and
 * rooms, walls and doors from config/office.ts.
 *
 *   z 0  ┌ SCOUT ┬ QUILL ┬ PIXEL ┬ VERA  ┐
 *   z 5  └──d────┴──d────┴──d────┴──d────┘
 *        ═══════════ hallway z = 6 ══════════╗
 *   z 7  ┌MEETING┐┌PANTRY┐┌LOUNGE┐ hallway ┌──────┐
 *        │8 seats││3 spts││3+3   │ x = 22  d RECEP│
 *   z 13 └───────┘└──────┘└──────┘         └──────┘
 *        ═══════════ hallway z = 14 ═════╝
 *   z 15 ┌──d────┬──d────┬──d────┐
 *   z 20 └LEDGER ┴ RELAY ┴ TEMPO ┘   coolers, printer, windows
 */
import {
  isBackRow,
  OFFICE_BOUNDS,
  OFFICE_EMPLOYEE_IDS,
  privateRoomBounds,
  roomAt,
  WALLED_ROOMS,
  type OfficeEmployeeId,
  type RoomId,
  type WallSide,
} from "@/config/office"

import {
  FURNITURE,
  GAMING_X,
  MEETING_CHAIRS,
  PRIVATE_SEAT,
  type Facing,
} from "./office-layout"

export type Vec3 = readonly [number, number, number]

export type SpotKind =
  | "desk"
  | "pantry"
  | "lounge"
  | "gaming"
  | "meeting"
  | "window"
  | "cooler"
  | "visit"
  | "inbox"
  /** Ledger's beanbag (a nap when off duty). */
  | "nap"

export type NavNode = {
  id: string
  x: number
  y: number
  z: number
  /** Facing when standing or sitting here (radians; 0 faces +z). */
  heading?: number
  /** Desks, counter spots and seats: the last step may enter that furniture. */
  spot?: SpotKind
}

/**
 * Where someone can be sent. Besides the spots: "door", their own office
 * door (Live mode: waiting for the owner when the inbox is full), and
 * "handoff", the hallway outside the next office (or the reception desk)
 * where finished work is carried (Live mode).
 */
export type DestinationKind = SpotKind | "door" | "handoff"

/** Collision radius used to check that every corridor clears the furniture. */
export const WALKER_RADIUS = 0.25
/** Tiles per second. */
export const WALK_SPEED = 1.8

/** Heading (radians, 0 faces +z) for a facing. */
export const HEADING: Record<Facing, number> = {
  "+z": 0,
  "+x": Math.PI / 2,
  "-z": Math.PI,
  "-x": -Math.PI / 2,
}

const n = (
  id: string,
  x: number,
  z: number,
  extra: Partial<NavNode> = {},
): NavNode => ({ id, x, y: 0, z, ...extra })

/** A seat node just in front of a chair's center, facing like the seat. */
const seat = (
  id: string,
  spot: SpotKind,
  x: number,
  z: number,
  facing: Facing,
  inset = 0.08,
): NavNode => {
  const heading = HEADING[facing]
  return n(id, x + Math.sin(heading) * inset, z + Math.cos(heading) * inset, {
    heading,
    spot,
  })
}

// ── Hallways ──────────────────────────────────────────────────────────────────
/** Hallway centerlines. */
export const HALL = { north: 6, south: 14, east: 22 } as const

const doorX = (id: OfficeEmployeeId) => privateRoomBounds(id).x0 + 4.7
const hallNode = (id: OfficeEmployeeId) => `hall:door-${id}`

// ── Private offices ───────────────────────────────────────────────────────────
function privateNodes(id: OfficeEmployeeId): NavNode[] {
  const { x0, z0 } = privateRoomBounds(id)
  const back = isBackRow(id)
  const aisleZ = z0 + (back ? 4.0 : 1.0)
  return [
    n(`desk:${id}`, x0 + PRIVATE_SEAT.x, z0 + PRIVATE_SEAT.z, {
      heading: HEADING["+x"],
      spot: "desk",
    }),
    n(`aisle:${id}`, x0 + PRIVATE_SEAT.x, aisleZ),
    n(`door:${id}`, doorX(id), aisleZ),
    // A colleague dropping by stands here, facing the desk.
    n(`visit:${id}`, doorX(id), z0 + (back ? 2.6 : 2.6), {
      heading: HEADING["-x"],
      spot: "visit",
    }),
    n(hallNode(id), doorX(id), back ? HALL.north : HALL.south),
  ]
}

const privateEdges = (id: OfficeEmployeeId): [string, string][] => [
  [`desk:${id}`, `aisle:${id}`],
  [`aisle:${id}`, `door:${id}`],
  [`door:${id}`, `visit:${id}`],
  [`door:${id}`, hallNode(id)],
]

// ── Spots ─────────────────────────────────────────────────────────────────────
export const PANTRY_SPOTS = ["pantry:1", "pantry:2", "pantry:3"] as const
export const LOUNGE_SPOTS = ["lounge:1", "lounge:2", "lounge:3"] as const
export const GAMING_SPOTS = ["gaming:1", "gaming:2", "gaming:3"] as const
export const MEETING_SPOTS = MEETING_CHAIRS.map((_, i) => `meeting:${i + 1}`)
export const WINDOW_SPOTS = ["window:1", "window:2"] as const
export const COOLER_SPOTS = ["cooler:1", "cooler:2"] as const
export const INBOX_SPOTS = ["inbox:1", "inbox:2"] as const
export const VISIT_SPOTS = OFFICE_EMPLOYEE_IDS.map((id) => `visit:${id}`)
/** Handoff stops: outside each office door, and the reception desk. */
export const RECEPTION_HANDOFF = "reception:hub"
export const handoffStop = (to: OfficeEmployeeId | "inbox") =>
  to === "inbox" ? RECEPTION_HANDOFF : hallNode(to)
export const HANDOFF_STOPS = [
  ...OFFICE_EMPLOYEE_IDS.map((id) => hallNode(id)),
  RECEPTION_HANDOFF,
]
/** Waiting for the owner at your own door (Live mode, inbox full). */
export const doorNode = (id: OfficeEmployeeId) => `door:${id}`

/** Meeting Room path around the table. */
const MEET = { north: 8.0, south: 12.1, west: 0.6, east: 6.5 } as const
const meetingApproach = (i: number): [number, number] => {
  const c = MEETING_CHAIRS[i]
  if (c.facing === "+z") return [c.x, MEET.north]
  if (c.facing === "-z") return [c.x, MEET.south]
  return [c.facing === "+x" ? MEET.west : MEET.east, c.z]
}

/** Lounge seats: two sofa cushions and the armchair. */
const SOFA_X = 14.45
const LOUNGE_APPROACH_X = 15.45

export const NAV_NODES: NavNode[] = [
  ...OFFICE_EMPLOYEE_IDS.flatMap(privateNodes),

  // North hallway (back-row doors, middle-room doors, the east hallway)
  n("hall:north-west", 1.0, HALL.north),
  n("hall:meeting", 6.3, HALL.north),
  n("hall:pantry", 9.7, HALL.north),
  n("hall:lounge", 15.3, HALL.north),
  n("hall:north-east-corner", HALL.east, HALL.north),
  n("hall:north-east", 27.0, HALL.north),
  // East hallway down past reception
  n("hall:reception", HALL.east, 11.5),
  n("hall:south-east-corner", HALL.east, HALL.south),
  // South hallway (front-row doors)
  n("hall:south-west", 1.0, HALL.south),
  // Open corners: water coolers, printer, windows
  n("hall:corner-1", HALL.east, 17.0),
  n("hall:corner-2", 25.0, 17.0),
  n("window:1", 0.55, HALL.north, { heading: HEADING["-x"], spot: "window" }),
  n("window:2", 0.55, HALL.south, { heading: HEADING["-x"], spot: "window" }),
  n("cooler:1", 26.3, 7.5, { heading: HEADING["+x"], spot: "cooler" }),
  n("cooler:2", 26.2, 17.0, { heading: HEADING["+x"], spot: "cooler" }),

  // Meeting Room
  n("meet:door", MEET.east, MEET.north),
  n("meet:north-west", MEET.west, MEET.north),
  n("meet:south-west", MEET.west, MEET.south),
  n("meet:south-east", MEET.east, MEET.south),
  ...MEETING_CHAIRS.map((_, i) => {
    const [x, z] = meetingApproach(i)
    return n(`meet:approach-${i + 1}`, x, z)
  }),
  ...MEETING_CHAIRS.map((c, i) =>
    seat(`meeting:${i + 1}`, "meeting", c.x, c.z, c.facing),
  ),

  // Pantry
  n("pantry:hub", 9.7, 8.3),
  n("pantry:aisle", 9.7, 10.75),
  n("pantry:1", 11.0, 10.75, { heading: HEADING["-z"], spot: "pantry" }),
  n("pantry:2", 12.0, 10.75, { heading: HEADING["-z"], spot: "pantry" }),
  n("pantry:3", 11.9, 11.85, { heading: HEADING["+x"], spot: "pantry" }),

  // Gaming & Rest Lounge
  n("lounge:hub", 15.3, 9.2),
  ...GAMING_X.map((x, i) => n(`lounge:game-aisle-${i + 1}`, x, 9.2)),
  ...GAMING_X.map((x, i) => seat(`gaming:${i + 1}`, "gaming", x, 8.4, "-z")),
  n("lounge:approach-1", LOUNGE_APPROACH_X, 10.45),
  n("lounge:approach-2", LOUNGE_APPROACH_X, 11.35),
  n("lounge:approach-3", 17.6, 12.1),
  seat("lounge:1", "lounge", SOFA_X, 10.45, "+x"),
  seat("lounge:2", "lounge", SOFA_X, 11.35, "+x"),
  seat("lounge:3", "lounge", 17.6, 10.9, "-x"),

  // Ledger's beanbag: a nap spot, reached from the visitor spot.
  n("nap:ledger", 5.95, 18.65, { heading: HEADING["-x"], spot: "nap" }),

  // Reception
  n("reception:hub", 23.8, 11.5),
  n("inbox:1", 24.0, 9.6, { heading: HEADING["+x"], spot: "inbox" }),
  n("inbox:2", 24.0, 13.4, { heading: HEADING["+x"], spot: "inbox" }),
]

const chain = (ids: string[]): [string, string][] =>
  ids.slice(1).map((id, i) => [ids[i], id])

/** Undirected corridors. Every edge is checked against OBSTACLES in tests. */
export const NAV_EDGES: [string, string][] = [
  ...OFFICE_EMPLOYEE_IDS.flatMap(privateEdges),
  // North hallway, west → east
  ...chain([
    "hall:north-west",
    hallNode("scout"),
    "hall:meeting",
    "hall:pantry",
    hallNode("quill"),
    "hall:lounge",
    hallNode("pixel"),
    "hall:north-east-corner",
    hallNode("vera"),
    "hall:north-east",
  ]),
  ["hall:north-west", "window:1"],
  [hallNode("vera"), "cooler:1"],
  // East hallway, north → south
  ...chain([
    "hall:north-east-corner",
    "hall:reception",
    "hall:south-east-corner",
  ]),
  // South hallway, west → east
  ...chain([
    "hall:south-west",
    hallNode("ledger"),
    hallNode("relay"),
    hallNode("tempo"),
    "hall:south-east-corner",
  ]),
  ["hall:south-west", "window:2"],
  // Open south-east corner
  ...chain([
    "hall:south-east-corner",
    "hall:corner-1",
    "hall:corner-2",
    "cooler:2",
  ]),
  // Meeting Room: in through the door, round the table
  ["hall:meeting", "meet:door"],
  ...chain([
    "meet:door",
    "meet:approach-3",
    "meet:approach-2",
    "meet:approach-1",
    "meet:north-west",
    "meet:approach-7",
    "meet:south-west",
    "meet:approach-4",
    "meet:approach-5",
    "meet:approach-6",
    "meet:south-east",
    "meet:approach-8",
    "meet:door",
  ]),
  ...MEETING_CHAIRS.map(
    (_, i) =>
      [`meet:approach-${i + 1}`, `meeting:${i + 1}`] as [string, string],
  ),
  // Pantry
  ["hall:pantry", "pantry:hub"],
  ["pantry:hub", "pantry:aisle"],
  ["pantry:aisle", "pantry:1"],
  ["pantry:1", "pantry:2"],
  ["pantry:aisle", "pantry:3"],
  // Lounge
  ["hall:lounge", "lounge:hub"],
  ...chain([
    "lounge:hub",
    "lounge:game-aisle-1",
    "lounge:game-aisle-2",
    "lounge:game-aisle-3",
  ]),
  ...GAMING_X.map(
    (_, i) =>
      [`lounge:game-aisle-${i + 1}`, `gaming:${i + 1}`] as [string, string],
  ),
  ["lounge:hub", "lounge:approach-1"],
  ["lounge:approach-1", "lounge:approach-2"],
  ["lounge:approach-2", "lounge:approach-3"],
  ["lounge:approach-1", "lounge:1"],
  ["lounge:approach-2", "lounge:2"],
  ["lounge:approach-3", "lounge:3"],
  // Reception
  ["hall:reception", "reception:hub"],
  ["reception:hub", "inbox:1"],
  ["reception:hub", "inbox:2"],
  ["visit:ledger", "nap:ledger"],
]

// ── Obstacles ─────────────────────────────────────────────────────────────────

export type Obstacle = {
  name: string
  /** Seat nodes allowed to step into this piece (sitting down). */
  seats?: readonly string[]
} & (
  | { kind: "rect"; x0: number; x1: number; z0: number; z1: number }
  | { kind: "circle"; x: number; z: number; r: number }
)

const WALL_HALF = 0.05

/** A wall segment of a room, from [x0, z0] to [x1, z1]. */
export type WallSegment = {
  room: RoomId
  side: WallSide
  from: [number, number]
  to: [number, number]
}

/** Glass walls of every walled room, split around its door. */
export function wallSegments(): WallSegment[] {
  const segments: WallSegment[] = []
  for (const room of WALLED_ROOMS) {
    const { x0, x1, z0, z1 } = room.bounds
    const sides = [
      { side: "north" as const, from: [x0, z0], to: [x1, z0], axis: "x" },
      { side: "south" as const, from: [x0, z1], to: [x1, z1], axis: "x" },
      { side: "west" as const, from: [x0, z0], to: [x0, z1], axis: "z" },
      { side: "east" as const, from: [x1, z0], to: [x1, z1], axis: "z" },
    ] as const
    for (const { side, from, to, axis } of sides) {
      const door = room.door?.wall === side ? room.door : null
      const pieces: [number, number][] = door
        ? [
            [axis === "x" ? from[0] : from[1], door.from],
            [door.to, axis === "x" ? to[0] : to[1]],
          ]
        : [[axis === "x" ? from[0] : from[1], axis === "x" ? to[0] : to[1]]]
      for (const [a, b] of pieces) {
        if (b - a < 1e-6) continue
        segments.push({
          room: room.id,
          side,
          from: axis === "x" ? [a, from[1]] : [from[0], a],
          to: axis === "x" ? [b, from[1]] : [from[0], b],
        })
      }
    }
  }
  return segments
}

export const WALLS = wallSegments()

export const OBSTACLES: Obstacle[] = [
  ...WALLS.map((w, i): Obstacle => ({
    name: `wall:${w.room}:${w.side}:${i}`,
    kind: "rect",
    x0: Math.min(w.from[0], w.to[0]) - WALL_HALF,
    x1: Math.max(w.from[0], w.to[0]) + WALL_HALF,
    z0: Math.min(w.from[1], w.to[1]) - WALL_HALF,
    z1: Math.max(w.from[1], w.to[1]) + WALL_HALF,
  })),
  ...FURNITURE.filter((f) => f.solid).map((f): Obstacle => ({
    name: f.id,
    kind: "rect",
    x0: f.x,
    x1: f.x + f.w,
    z0: f.z,
    z1: f.z + f.d,
    seats: f.seats,
  })),
]

/** Walkable bounds: the floor, minus a small margin at its edges. */
export const WALKABLE_BOUNDS = {
  x0: OFFICE_BOUNDS.x0 + 0.1,
  x1: OFFICE_BOUNDS.x1 - 0.1,
  z0: OFFICE_BOUNDS.z0 + 0.1,
  z1: OFFICE_BOUNDS.z1 - 0.1,
}

// ── Graph ─────────────────────────────────────────────────────────────────────

const nodeIndex = new Map(NAV_NODES.map((node) => [node.id, node]))
const adjacency = new Map<string, string[]>()
for (const [a, b] of NAV_EDGES) {
  adjacency.set(a, [...(adjacency.get(a) ?? []), b])
  adjacency.set(b, [...(adjacency.get(b) ?? []), a])
}

export function getNode(id: string): NavNode {
  const node = nodeIndex.get(id)
  if (!node) throw new Error(`Unknown nav node "${id}"`)
  return node
}

export const point = (node: NavNode): Vec3 => [node.x, node.y, node.z]
export const distance = (a: Vec3, b: Vec3) =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
const nodeDistance = (a: string, b: string) =>
  distance(point(getNode(a)), point(getNode(b)))

/** Shortest node path (Dijkstra). Returns null when unreachable. */
export function shortestPath(from: string, to: string): string[] | null {
  if (!nodeIndex.has(from) || !nodeIndex.has(to)) return null
  const dist = new Map<string, number>([[from, 0]])
  const prev = new Map<string, string>()
  const open = new Set([from])
  while (open.size) {
    let current = ""
    let best = Infinity
    for (const id of open) {
      const d = dist.get(id) ?? Infinity
      if (d < best) {
        best = d
        current = id
      }
    }
    if (current === to) break
    open.delete(current)
    for (const next of adjacency.get(current) ?? []) {
      const d = best + nodeDistance(current, next)
      if (d < (dist.get(next) ?? Infinity)) {
        dist.set(next, d)
        prev.set(next, current)
        open.add(next)
      }
    }
  }
  if (!dist.has(to)) return null
  const path = [to]
  while (path[0] !== from) path.unshift(prev.get(path[0])!)
  return path
}

export const pathLength = (path: string[]) =>
  path.slice(1).reduce((sum, id, i) => sum + nodeDistance(path[i], id), 0)

// ── Routes ────────────────────────────────────────────────────────────────────

export type RoutePoint = {
  x: number
  y: number
  z: number
  /** Graph node at this point, if any. */
  node?: string
  /** For a free start point (an interrupted walk): the corridor it lies on. */
  edge?: readonly [string, string]
}

export type Route = { points: RoutePoint[]; lengths: number[]; total: number }

/** Where someone is when a new route is planned. */
export type NavStart =
  | { kind: "node"; node: string }
  | { kind: "point"; point: Vec3; edge: readonly [string, string] }

export function makeRoute(points: RoutePoint[]): Route {
  const lengths = [0]
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]
    const b = points[i]
    lengths.push(lengths[i - 1] + distance([a.x, a.y, a.z], [b.x, b.y, b.z]))
  }
  return { points, lengths, total: lengths[lengths.length - 1] }
}

const toPoint = (id: string): RoutePoint => {
  const node = getNode(id)
  return { x: node.x, y: node.y, z: node.z, node: id }
}

/** Plans a walking route from a node or an interrupted mid-corridor point. */
export function planRoute(start: NavStart, to: string): Route | null {
  if (start.kind === "node") {
    const path = shortestPath(start.node, to)
    return path ? makeRoute(path.map(toPoint)) : null
  }
  // Mid-corridor: continue via whichever end of the corridor is shorter.
  let best: Route | null = null
  for (const end of start.edge) {
    const path = shortestPath(end, to)
    if (!path) continue
    const startPoint: RoutePoint = {
      x: start.point[0],
      y: start.point[1],
      z: start.point[2],
      edge: start.edge,
    }
    const route = makeRoute([startPoint, ...path.map(toPoint)])
    if (!best || route.total < best.total) best = route
  }
  return best
}

export type RouteSample = {
  position: Vec3
  /** Direction of travel (radians; 0 faces +z). */
  heading: number
  /** Index of the segment being walked (between points i and i+1). */
  segment: number
  done: boolean
}

/** Deterministic position after walking `d` units along the route. */
export function positionAt(route: Route, d: number): RouteSample {
  const { points, lengths, total } = route
  if (points.length === 1) {
    const p = points[0]
    return {
      position: [p.x, p.y, p.z],
      heading: 0,
      segment: 0,
      done: true,
    }
  }
  const clamped = Math.max(0, Math.min(d, total))
  let i = 0
  while (i < points.length - 2 && lengths[i + 1] < clamped) i++
  const a = points[i]
  const b = points[i + 1]
  const span = lengths[i + 1] - lengths[i] || 1
  const k = (clamped - lengths[i]) / span
  const dx = b.x - a.x
  const dz = b.z - a.z
  return {
    position: [a.x + dx * k, a.y + (b.y - a.y) * k, a.z + dz * k],
    heading: dx === 0 && dz === 0 ? 0 : Math.atan2(dx, dz),
    segment: i,
    done: clamped >= total,
  }
}

/** Corridor (pair of nodes) that a route segment lies on, for interruptions. */
export function segmentEdge(
  route: Route,
  segment: number,
): readonly [string, string] | null {
  const a = route.points[segment]
  const b = route.points[segment + 1]
  if (!a || !b) return null
  if (a.node && b.node) return [a.node, b.node]
  if (a.edge) return a.edge
  return null
}

/** Walking time for a route (one floor, one speed). */
export const routeDuration = (route: Route) => route.total / WALK_SPEED

export const deskNode = (id: OfficeEmployeeId) => `desk:${id}`

/** Free spots of a kind, in preference order (visits start with the next office). */
export function spotsFor(
  kind: DestinationKind,
  id: OfficeEmployeeId,
): readonly string[] {
  switch (kind) {
    case "desk":
      return [deskNode(id)]
    case "pantry":
      return PANTRY_SPOTS
    case "lounge":
      return LOUNGE_SPOTS
    case "gaming":
      return GAMING_SPOTS
    case "meeting":
      return MEETING_SPOTS
    case "window":
      return WINDOW_SPOTS
    case "cooler":
      return COOLER_SPOTS
    case "inbox":
      return INBOX_SPOTS
    case "door":
      return [doorNode(id)]
    case "handoff":
      return HANDOFF_STOPS
    case "nap":
      return id === "ledger" ? ["nap:ledger"] : []
    case "visit": {
      // Never your own office; start with the next colleague in pipeline order.
      const i = OFFICE_EMPLOYEE_IDS.indexOf(id)
      return [...VISIT_SPOTS.slice(i + 1), ...VISIT_SPOTS.slice(0, i)]
    }
  }
}

export const DESTINATION_LABEL: Record<DestinationKind, string> = {
  desk: "workstation",
  pantry: "pantry",
  lounge: "lounge",
  gaming: "gaming stations",
  meeting: "meeting room",
  window: "window",
  cooler: "water cooler",
  visit: "a colleague's office",
  inbox: "reception inbox",
  door: "office door",
  handoff: "next office",
  nap: "beanbag",
}

/** The room a navigation node is in. */
export function roomOfNode(id: string): RoomId | null {
  const node = getNode(id)
  return roomAt(node.x, node.z)
}

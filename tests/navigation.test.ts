import { describe, expect, it } from "vitest"

import {
  OFFICE_EMPLOYEE_IDS,
  officeEmployees,
  ROOMS,
  roomAt,
  WALLED_ROOMS,
  type RoomId,
} from "@/config/office"
import { FURNITURE } from "@/lib/office-layout"
import {
  COOLER_SPOTS,
  GAMING_SPOTS,
  getNode,
  INBOX_SPOTS,
  LOUNGE_SPOTS,
  MEETING_SPOTS,
  NAV_EDGES,
  NAV_NODES,
  OBSTACLES,
  PANTRY_SPOTS,
  planRoute,
  positionAt,
  roomOfNode,
  routeDuration,
  segmentEdge,
  shortestPath,
  spotsFor,
  VISIT_SPOTS,
  WALKABLE_BOUNDS,
  WALKER_RADIUS,
  WINDOW_SPOTS,
  type DestinationKind,
  type NavNode,
  type Obstacle,
} from "@/lib/office-navigation"

/** Distance from point p to segment ab (2D, x/z). */
function segPointDistance(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  px: number,
  pz: number,
) {
  const dx = bx - ax
  const dz = bz - az
  const len2 = dx * dx + dz * dz
  const t =
    len2 === 0
      ? 0
      : Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / len2))
  return Math.hypot(ax + dx * t - px, az + dz * t - pz)
}

/** Clearance between segment ab and an obstacle (negative = overlap). */
function clearance(a: NavNode, b: NavNode, o: Obstacle) {
  if (o.kind === "circle")
    return segPointDistance(a.x, a.z, b.x, b.z, o.x, o.z) - o.r
  // Rect: sample the segment densely and take the min distance to the rect.
  let min = Infinity
  for (let i = 0; i <= 200; i++) {
    const t = i / 200
    const x = a.x + (b.x - a.x) * t
    const z = a.z + (b.z - a.z) * t
    const dx = Math.max(o.x0 - x, 0, x - o.x1)
    const dz = Math.max(o.z0 - z, 0, z - o.z1)
    const inside = x > o.x0 && x < o.x1 && z > o.z0 && z < o.z1
    min = Math.min(
      min,
      inside
        ? -Math.min(x - o.x0, o.x1 - x, z - o.z0, o.z1 - z)
        : Math.hypot(dx, dz),
    )
  }
  return min
}

const DESKS = officeEmployees.map((e) => `desk:${e.id}`)
const ALL_SPOTS = [
  ...DESKS,
  ...PANTRY_SPOTS,
  ...LOUNGE_SPOTS,
  ...GAMING_SPOTS,
  ...MEETING_SPOTS,
  ...WINDOW_SPOTS,
  ...COOLER_SPOTS,
  ...INBOX_SPOTS,
  ...VISIT_SPOTS,
]

describe("office navigation graph", () => {
  it("has unique node ids and only references existing nodes", () => {
    const ids = NAV_NODES.map((n) => n.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const [a, b] of NAV_EDGES) {
      expect(() => getNode(a)).not.toThrow()
      expect(() => getNode(b)).not.toThrow()
    }
  })

  it("puts every node on the floor, inside the walkable bounds", () => {
    for (const node of NAV_NODES) {
      expect(node.y, node.id).toBe(0)
      expect(node.x, node.id).toBeGreaterThanOrEqual(WALKABLE_BOUNDS.x0)
      expect(node.x, node.id).toBeLessThanOrEqual(WALKABLE_BOUNDS.x1)
      expect(node.z, node.id).toBeGreaterThanOrEqual(WALKABLE_BOUNDS.z0)
      expect(node.z, node.id).toBeLessThanOrEqual(WALKABLE_BOUNDS.z1)
    }
  })

  it("keeps the capacities: 3 pantry spots, sofa 2 + chair 1, 3 gaming stations, 8 meeting seats", () => {
    expect(PANTRY_SPOTS).toHaveLength(3)
    expect(LOUNGE_SPOTS).toHaveLength(3)
    expect(FURNITURE.find((f) => f.kind === "sofa")?.seats).toEqual([
      "lounge:1",
      "lounge:2",
    ])
    expect(GAMING_SPOTS).toHaveLength(3)
    expect(MEETING_SPOTS).toHaveLength(8)
  })

  it("puts each desk in its owner's private office and every spot in its room", () => {
    for (const id of OFFICE_EMPLOYEE_IDS)
      expect(roomOfNode(`desk:${id}`), id).toBe(id)
    const expected: [readonly string[], RoomId][] = [
      [PANTRY_SPOTS, "pantry"],
      [LOUNGE_SPOTS, "lounge"],
      [GAMING_SPOTS, "lounge"],
      [MEETING_SPOTS, "meeting"],
      [INBOX_SPOTS, "reception"],
      [WINDOW_SPOTS, "operations"],
      [COOLER_SPOTS, "operations"],
    ]
    for (const [ids, room] of expected)
      for (const id of ids) expect(roomOfNode(id), id).toBe(room)
    for (const id of OFFICE_EMPLOYEE_IDS)
      expect(roomOfNode(`visit:${id}`)).toBe(id)
  })

  it("every corridor clears all furniture and glass walls by the walker radius", () => {
    const problems: string[] = []
    for (const [ia, ib] of NAV_EDGES) {
      const a = getNode(ia)
      const b = getNode(ib)
      for (const o of OBSTACLES) {
        // Sitting down: the last step onto a seat may enter that seat.
        if (o.seats?.includes(ia) || o.seats?.includes(ib)) continue
        const c = clearance(a, b, o)
        if (c < WALKER_RADIUS - 1e-6)
          problems.push(
            `${ia} → ${ib} hits ${o.name} (clearance ${c.toFixed(2)})`,
          )
      }
    }
    expect(problems).toEqual([])
  })

  it("never puts a node inside furniture or a wall", () => {
    const problems: string[] = []
    for (const node of NAV_NODES)
      for (const o of OBSTACLES) {
        if (o.seats?.includes(node.id)) continue
        if (clearance(node, node, o) <= 0)
          problems.push(`${node.id} in ${o.name}`)
      }
    expect(problems).toEqual([])
  })

  it("connects every desk and room spot to every other", () => {
    for (const from of ALL_SPOTS)
      for (const to of ALL_SPOTS)
        expect(shortestPath(from, to), `${from} → ${to}`).not.toBeNull()
  })

  it("reports unknown destinations as unreachable", () => {
    expect(shortestPath("desk:scout", "nowhere")).toBeNull()
    expect(
      planRoute({ kind: "node", node: "desk:scout" }, "nowhere"),
    ).toBeNull()
  })

  it("maps every destination kind to spots in the right room", () => {
    const rooms: Partial<Record<DestinationKind, RoomId>> = {
      pantry: "pantry",
      lounge: "lounge",
      gaming: "lounge",
      meeting: "meeting",
      inbox: "reception",
    }
    for (const [kind, room] of Object.entries(rooms))
      for (const id of spotsFor(kind as DestinationKind, "quill"))
        expect(roomOfNode(id)).toBe(room)
    expect(spotsFor("desk", "quill")).toEqual(["desk:quill"])
    // Visits go to colleagues, never to your own office.
    expect(spotsFor("visit", "quill")).not.toContain("visit:quill")
    expect(spotsFor("visit", "quill")[0]).toBe("visit:pixel")
  })
})

describe("routes", () => {
  it("enters every walled room through its door, never through a glass wall", () => {
    for (const room of WALLED_ROOMS) {
      const target =
        room.kind === "private"
          ? `desk:${room.id}`
          : {
              meeting: "meeting:1",
              pantry: "pantry:1",
              lounge: "lounge:1",
              reception: "inbox:1",
            }[room.id as "meeting" | "pantry" | "lounge" | "reception"]
      const start = room.id === "scout" ? "desk:tempo" : "desk:scout"
      const route = planRoute({ kind: "node", node: start }, target)!
      expect(route, room.id).not.toBeNull()
      // Walk the route in small steps: entering the room happens only at the door.
      const inRoom = (x: number, z: number) => roomAt(x, z) === room.id
      let entries = 0
      for (let d = 0; d < route.total; d += 0.02) {
        const [ax, , az] = positionAt(route, d).position
        const [bx, , bz] = positionAt(route, d + 0.02).position
        if (!inRoom(ax, az) && inRoom(bx, bz)) {
          entries++
          const door = room.door!
          const along = door.wall === "north" || door.wall === "south" ? bx : bz
          expect(along, `${room.id} entry`).toBeGreaterThan(
            door.from + WALKER_RADIUS,
          )
          expect(along, `${room.id} entry`).toBeLessThan(
            door.to - WALKER_RADIUS,
          )
        }
      }
      expect(entries, room.id).toBe(1)
    }
  })

  it("keeps every sampled point of every route inside the floor", () => {
    for (const from of DESKS)
      for (const to of [
        ...PANTRY_SPOTS,
        ...GAMING_SPOTS,
        "meeting:7",
        "cooler:2",
      ]) {
        const route = planRoute({ kind: "node", node: from }, to)!
        for (let d = 0; d <= route.total; d += 0.1) {
          const [x, y, z] = positionAt(route, d).position
          expect(y).toBe(0)
          expect(x).toBeGreaterThanOrEqual(WALKABLE_BOUNDS.x0)
          expect(x).toBeLessThanOrEqual(WALKABLE_BOUNDS.x1)
          expect(z).toBeGreaterThanOrEqual(WALKABLE_BOUNDS.z0)
          expect(z).toBeLessThanOrEqual(WALKABLE_BOUNDS.z1)
        }
      }
  })

  it("walks between rooms continuously (no jumps, no teleporting)", () => {
    const route = planRoute({ kind: "node", node: "pantry:2" }, "gaming:3")!
    for (let d = 0; d <= route.total; d += 0.05) {
      const a = positionAt(route, d).position
      const b = positionAt(route, d + 0.05).position
      expect(Math.hypot(b[0] - a[0], b[2] - a[2])).toBeLessThan(0.051)
    }
    expect(routeDuration(route)).toBeGreaterThan(2)
  })

  it("samples positions deterministically and faces the direction of travel", () => {
    const route = planRoute({ kind: "node", node: "desk:pixel" }, "pantry:2")!
    expect(positionAt(route, 1.234)).toEqual(positionAt(route, 1.234))
    const start = positionAt(route, 0)
    expect(start.position).toEqual([
      route.points[0].x,
      route.points[0].y,
      route.points[0].z,
    ])
    // First step: out of the back-row office towards its door (+z): heading 0.
    expect(Math.abs(start.heading)).toBeLessThan(1e-6)
    const end = positionAt(route, route.total + 5)
    expect(end.done).toBe(true)
    expect(end.position).toEqual([
      route.points.at(-1)!.x,
      route.points.at(-1)!.y,
      route.points.at(-1)!.z,
    ])
  })

  it("resumes an interrupted walk from the middle of a corridor", () => {
    const route = planRoute({ kind: "node", node: "desk:quill" }, "meeting:4")!
    const mid = positionAt(route, route.total / 2)
    const edge = segmentEdge(route, mid.segment)!
    expect(edge).toHaveLength(2)
    const back = planRoute(
      { kind: "point", point: mid.position, edge },
      "desk:quill",
    )!
    expect(back.points[0].x).toBeCloseTo(mid.position[0])
    expect(back.points.at(-1)?.node).toBe("desk:quill")
    expect(back.total).toBeLessThan(route.total)
  })

  it("takes longer to reach a farther room", () => {
    const near = planRoute({ kind: "node", node: "desk:quill" }, "pantry:1")!
    const far = planRoute({ kind: "node", node: "desk:quill" }, "cooler:2")!
    expect(routeDuration(near)).toBeGreaterThan(2)
    expect(routeDuration(far)).toBeGreaterThan(routeDuration(near))
  })

  it("has a room for every room id", () => {
    for (const id of Object.keys(ROOMS)) expect(ROOMS[id as RoomId].id).toBe(id)
  })
})

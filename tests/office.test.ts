import { readFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"

import { MAP_ROWS } from "@/components/office/office-map"
import { EMPLOYEE_STATUSES } from "@/config/employee-status"
import { employees } from "@/config/employees"
import {
  getOfficeEmployee,
  OFFICE_BOUNDS,
  OFFICE_EMPLOYEE_IDS,
  officeEmployees,
  ROOM_IDS,
  ROOMS,
  WALLED_ROOMS,
  type RoomId,
} from "@/config/office"
import { C, worldPalette } from "@/lib/office-art/palette"
import {
  characterPalette,
  identityColor,
  K,
} from "@/lib/office-sprites/palette"
import {
  MAX_ACTIVITY,
  createInitialOfficeState,
  officeReducer,
  simulatedActions,
} from "@/lib/office-simulation"

const css = readFileSync(path.join(__dirname, "../src/app/globals.css"), "utf8")
const block = (selector: RegExp) => css.match(selector)?.[1] ?? ""
const darkBlock = block(/\n\.dark\s*\{([\s\S]*?)\n\}/)
const lightBlock = block(/:root,\s*\.light\s*\{([\s\S]*?)\n\}/)
const token = (b: string, name: string) =>
  b.match(new RegExp(`${name}:\\s*(#[0-9a-f]{6})`, "i"))?.[1]?.toLowerCase()

describe("office employee registry", () => {
  it("has all seven employees, in roster order", () => {
    expect(officeEmployees.map((e) => e.id)).toEqual([
      "scout",
      "quill",
      "pixel",
      "vera",
      "tempo",
      "relay",
      "ledger",
    ])
  })

  it("takes names, roles and identity tokens from the shared roster", () => {
    for (const e of officeEmployees) {
      const base = employees.find((r) => r.id === e.id)
      expect(e.name).toBe(base?.name)
      expect(e.role).toBe(base?.role)
      expect(e.colorToken).toBe(`--identity-${e.id}`)
    }
  })

  it("matches the DV-002 identity colors to the dark-theme tokens", () => {
    for (const e of officeEmployees)
      expect(e.glow).toBe(token(darkBlock, e.colorToken))
    expect(getOfficeEmployee("scout").glow).toBe(token(darkBlock, "--primary")) // teal
    expect(getOfficeEmployee("tempo").glow).toBe(
      token(darkBlock, "--secondary"),
    ) // violet
  })

  it("gives every employee a distinct silhouette, not just a different color", () => {
    // Hair alone tells all seven apart when faces are tiny; props too.
    expect(new Set(officeEmployees.map((e) => e.look.hair)).size).toBe(7)
    expect(new Set(officeEmployees.map((e) => e.look.prop)).size).toBe(7)
    expect(new Set(officeEmployees.map((e) => e.glow)).size).toBe(7)
  })

  it("dresses each employee in their identity color", () => {
    for (const e of officeEmployees) expect(identityColor(e.id)).toBe(e.glow)
  })

  it("has a door plaque per employee, e.g. SCOUT · RESEARCH", () => {
    expect(getOfficeEmployee("scout").plaque).toBe("SCOUT · RESEARCH")
    for (const e of officeEmployees)
      expect(e.plaque.startsWith(e.name.toUpperCase())).toBe(true)
  })

  it("gives every employee a workstation matching their job", () => {
    const kinds = Object.fromEntries(
      officeEmployees.map((e) => [e.id, e.workstation]),
    )
    expect(kinds).toEqual({
      scout: "research",
      quill: "writing",
      pixel: "video",
      vera: "review",
      tempo: "schedule",
      relay: "publish",
      ledger: "analytics",
    })
  })

  it("describes a simulated task for every status", () => {
    for (const e of officeEmployees)
      for (const s of EMPLOYEE_STATUSES)
        expect(e.tasks[s].length).toBeGreaterThan(0)
  })
})

describe("office layout", () => {
  const area = (id: RoomId) => {
    const b = ROOMS[id].bounds
    return (b.x1 - b.x0) * (b.z1 - b.z0)
  }

  it("gives every employee a private office plus five shared spaces", () => {
    expect(ROOM_IDS).toHaveLength(12)
    for (const id of OFFICE_EMPLOYEE_IDS) expect(ROOMS[id].kind).toBe("private")
    for (const id of [
      "operations",
      "meeting",
      "pantry",
      "lounge",
      "reception",
    ] as const)
      expect(ROOMS[id].kind).not.toBe("private")
  })

  it("keeps every room on the floor, with no two walled rooms overlapping", () => {
    for (const room of WALLED_ROOMS) {
      const b = room.bounds
      expect(b.x0).toBeGreaterThanOrEqual(OFFICE_BOUNDS.x0)
      expect(b.x1).toBeLessThanOrEqual(OFFICE_BOUNDS.x1)
      expect(b.z0).toBeGreaterThanOrEqual(OFFICE_BOUNDS.z0)
      expect(b.z1).toBeLessThanOrEqual(OFFICE_BOUNDS.z1)
      for (const other of WALLED_ROOMS) {
        if (other === room) continue
        const o = other.bounds
        const overlap =
          Math.min(b.x1, o.x1) - Math.max(b.x0, o.x0) > 1e-6 &&
          Math.min(b.z1, o.z1) - Math.max(b.z0, o.z0) > 1e-6
        expect(overlap, `${room.id} / ${other.id}`).toBe(false)
      }
    }
  })

  it("gives every walled room exactly one door, inside its wall", () => {
    for (const room of WALLED_ROOMS) {
      const door = room.door!
      expect(door, room.id).not.toBeNull()
      const b = room.bounds
      const [lo, hi] =
        door.wall === "north" || door.wall === "south"
          ? [b.x0, b.x1]
          : [b.z0, b.z1]
      expect(door.from).toBeGreaterThan(lo)
      expect(door.to).toBeLessThan(hi)
      expect(door.to - door.from).toBeGreaterThanOrEqual(1.2)
    }
  })

  it("lays the private offices out in pipeline order", () => {
    // Back row west → east: Scout, Quill, Pixel, Vera; front row: Ledger, Relay, Tempo.
    const back = ["scout", "quill", "pixel", "vera"] as const
    const front = ["ledger", "relay", "tempo"] as const
    back.forEach((id, i) => {
      expect(ROOMS[id].bounds.z0).toBe(0)
      if (i)
        expect(ROOMS[id].bounds.x0).toBeGreaterThan(
          ROOMS[back[i - 1]].bounds.x0,
        )
    })
    front.forEach((id, i) => {
      expect(ROOMS[id].bounds.z1).toBe(OFFICE_BOUNDS.z1)
      if (i)
        expect(ROOMS[id].bounds.x0).toBeGreaterThan(
          ROOMS[front[i - 1]].bounds.x0,
        )
    })
    // Reception sits between Vera (back) and Tempo (front) on the east side.
    expect(ROOMS.reception.bounds.x0).toBeGreaterThanOrEqual(
      ROOMS.tempo.bounds.x1,
    )
  })

  it("makes the shared lounge the largest shared room and offices equal", () => {
    const sizes = OFFICE_EMPLOYEE_IDS.map(area)
    expect(new Set(sizes).size).toBe(1)
    expect(area("lounge")).toBeGreaterThanOrEqual(area("pantry"))
  })
})

describe("floor plan data", () => {
  it("shows every walled room exactly once, back to front", () => {
    const shown = MAP_ROWS.flat()
    expect(new Set(shown).size).toBe(shown.length)
    expect([...shown].sort()).toEqual(WALLED_ROOMS.map((r) => r.id).sort())
    expect(MAP_ROWS[0]).toEqual(["scout", "quill", "pixel", "vera"])
  })
})

describe("pixel art palettes", () => {
  it("defines every world color in both themes", () => {
    const light = worldPalette("light")
    const dark = worldPalette("dark")
    expect(light.length).toBe(dark.length)
    for (const index of Object.values(C)) {
      expect(light[index], String(index)).toBeDefined()
      expect(dark[index], String(index)).toBeDefined()
    }
    // Glass is see-through in both themes: nobody is hidden behind a wall.
    expect(light[C.glass][3]).toBeLessThan(255)
    expect(dark[C.glass][3]).toBeLessThan(255)
  })

  it("gives every character palette every key, with a soft (not black) outline", () => {
    for (const id of OFFICE_EMPLOYEE_IDS) {
      const palette = characterPalette(id)
      for (const index of Object.values(K)) expect(palette[index]).toBeDefined()
      expect(palette[K.outline].slice(0, 3)).not.toEqual([0, 0, 0])
    }
  })

  it("defines every identity token in both themes", () => {
    for (const e of officeEmployees) {
      expect(token(darkBlock, e.colorToken)).toMatch(/^#[0-9a-f]{6}$/)
      expect(token(lightBlock, e.colorToken)).toMatch(/^#[0-9a-f]{6}$/)
    }
  })
})

describe("simulated actions", () => {
  it("offers at least one action from every state, each leading to a different state", () => {
    for (const s of EMPLOYEE_STATUSES) {
      expect(simulatedActions[s].length).toBeGreaterThan(0)
      for (const action of simulatedActions[s]) {
        expect(EMPLOYEE_STATUSES).toContain(action.next)
        expect(action.next).not.toBe(s)
      }
    }
  })

  it("can reach every state from idle", () => {
    const seen = new Set<string>(["idle"])
    const queue = ["idle"] as (typeof EMPLOYEE_STATUSES)[number][]
    while (queue.length) {
      const s = queue.shift()!
      for (const a of simulatedActions[s]) {
        if (!seen.has(a.next)) {
          seen.add(a.next)
          queue.push(a.next)
        }
      }
    }
    expect([...seen].sort()).toEqual([...EMPLOYEE_STATUSES].sort())
  })
})

describe("office reducer", () => {
  it("starts on the entire office with nothing selected and registry statuses", () => {
    const state = createInitialOfficeState()
    expect(state.selectedId).toBeNull()
    expect(state.view).toBe("office")
    expect(state.statuses).toEqual(
      Object.fromEntries(officeEmployees.map((e) => [e.id, e.initialStatus])),
    )
    expect(state.activity).toEqual([])
  })

  it("selecting an employee keeps the whole office in view", () => {
    let state = officeReducer(createInitialOfficeState(), {
      type: "select",
      id: "pixel",
    })
    expect(state).toMatchObject({ selectedId: "pixel", view: "office" })
    state = officeReducer(state, { type: "select", id: "ledger" })
    expect(state).toMatchObject({ selectedId: "ledger", view: "office" })
  })

  it("every one of the seven employees can be selected", () => {
    for (const e of officeEmployees) {
      const state = officeReducer(createInitialOfficeState(), {
        type: "select",
        id: e.id,
      })
      expect(state.selectedId).toBe(e.id)
    }
  })

  it("selecting someone outside the framed room returns to the entire office", () => {
    let state = officeReducer(createInitialOfficeState(), {
      type: "setView",
      view: "relay",
    })
    state = officeReducer(state, { type: "select", id: "relay" })
    expect(state).toMatchObject({ selectedId: "relay", view: "relay" })
    state = officeReducer(state, { type: "setView", view: "pantry" })
    state = officeReducer(state, { type: "select", id: "relay" })
    expect(state).toMatchObject({ selectedId: "relay", view: "office" })
  })

  it("deselecting keeps the current view", () => {
    let state = officeReducer(createInitialOfficeState(), {
      type: "setView",
      view: "relay",
    })
    state = officeReducer(state, { type: "select", id: "relay" })
    state = officeReducer(state, { type: "select", id: null })
    expect(state).toMatchObject({ selectedId: null, view: "relay" })
  })

  it("room views keep a selection inside the room and drop one elsewhere", () => {
    let state = officeReducer(createInitialOfficeState(), {
      type: "select",
      id: "scout",
    })
    state = officeReducer(state, { type: "setView", view: "scout" })
    expect(state).toMatchObject({ selectedId: "scout", view: "scout" })
    state = officeReducer(state, { type: "setView", view: "office" })
    expect(state).toMatchObject({ selectedId: "scout", view: "office" })
    state = officeReducer(state, { type: "setView", view: "meeting" })
    expect(state).toMatchObject({ selectedId: null, view: "meeting" })
  })

  it("changes status and records simulated activity", () => {
    const state = officeReducer(createInitialOfficeState(), {
      type: "setStatus",
      id: "tempo",
      status: "failed",
    })
    expect(state.statuses.tempo).toBe("failed")
    expect(state.activity[0]).toMatchObject({
      employeeId: "tempo",
      status: "failed",
    })
    expect(state.activity[0].message).toContain("Tempo is now failed")
  })

  it("supports all five simulated states for every employee", () => {
    for (const e of officeEmployees) {
      let state = createInitialOfficeState()
      for (const status of EMPLOYEE_STATUSES) {
        state = officeReducer(state, { type: "setStatus", id: e.id, status })
        expect(state.statuses[e.id]).toBe(status)
      }
    }
  })

  it("ignores no-op status changes", () => {
    const initial = createInitialOfficeState()
    expect(
      officeReducer(initial, {
        type: "setStatus",
        id: "scout",
        status: "working",
      }),
    ).toBe(initial)
  })

  it("keeps only the latest activity entries, newest first, with unique ids", () => {
    let state = createInitialOfficeState()
    for (const status of [
      "completed",
      "idle",
      "working",
      "failed",
      "idle",
      "working",
    ] as const) {
      state = officeReducer(state, { type: "setStatus", id: "scout", status })
    }
    expect(state.activity).toHaveLength(MAX_ACTIVITY)
    expect(state.activity[0].status).toBe("working")
    expect(new Set(state.activity.map((a) => a.id)).size).toBe(MAX_ACTIVITY)
  })
})

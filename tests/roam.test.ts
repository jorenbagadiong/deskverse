import { describe, expect, it } from "vitest"

import { OFFICE_EMPLOYEE_IDS, type OfficeEmployeeId } from "@/config/office"
import { activityOf } from "@/lib/office-movement"
import { getNode, type DestinationKind } from "@/lib/office-navigation"
import {
  chooseRoamReason,
  nextRandom,
  ROAM_DESTINATIONS,
  ROAM_REASONS,
} from "@/lib/office-roam"
import {
  BREAK_TICKS,
  createInitialOfficeState,
  officeReducer,
  type OfficeState,
} from "@/lib/office-simulation"

const ALL = new Set(ROAM_REASONS.map((r) => r.destination))

const tick = (state: OfficeState, times = 1) => {
  for (let i = 0; i < times; i++)
    state = officeReducer(state, { type: "ambientTick", instant: true })
  return state
}

const spotOf = (state: OfficeState, id: OfficeEmployeeId) => {
  const m = state.movement[id]
  return m.kind === "at" ? getNode(m.node).spot : undefined
}

describe("seeded random source", () => {
  it("is deterministic and stays in [0, 1)", () => {
    let a = { value: 0, seed: 42 }
    let b = { value: 0, seed: 42 }
    for (let i = 0; i < 500; i++) {
      a = nextRandom(a.seed)
      b = nextRandom(b.seed)
      expect(a).toEqual(b)
      expect(a.value).toBeGreaterThanOrEqual(0)
      expect(a.value).toBeLessThan(1)
    }
  })

  it("spreads values across the range", () => {
    let r = { value: 0, seed: 7 }
    const buckets = new Array(10).fill(0)
    for (let i = 0; i < 5000; i++) {
      r = nextRandom(r.seed)
      buckets[Math.floor(r.value * 10)]++
    }
    for (const n of buckets) expect(n).toBeGreaterThan(350)
  })
})

describe("choosing a reason to get up", () => {
  it("follows the weights over the range of rolls", () => {
    // A multiple of the total weight, so every share is a whole number.
    const total = ROAM_REASONS.reduce((sum, r) => sum + r.weight, 0)
    const rolls = total * 100
    const counts = new Map<string, number>()
    for (let i = 0; i < rolls; i++) {
      const choice = chooseRoamReason(i / rolls, ALL)!
      counts.set(choice.reason, (counts.get(choice.reason) ?? 0) + 1)
    }
    for (const r of ROAM_REASONS)
      expect(counts.get(r.reason)).toBe(100 * r.weight)
  })

  it("skips reasons with no free spot and the one just done", () => {
    const onlyPantryAndWindow = new Set<DestinationKind>(["pantry", "window"])
    for (let i = 0; i < 20; i++) {
      const c = chooseRoamReason(i / 20, onlyPantryAndWindow, "pantry")!
      expect(c.destination).toBe("window")
    }
    expect(chooseRoamReason(0.5, new Set())).toBeNull()
  })

  it("covers coffee, the lounge, games, chats, the window, the water cooler and Ledger's nap", () => {
    expect(ROAM_REASONS.map((r) => r.reason).sort()).toEqual(
      ["chat", "coffee", "gaming", "lounge", "nap", "water", "window"].sort(),
    )
  })
})

describe("free roam in the reducer", () => {
  it("gets one idle colleague up per tick, never someone working or waiting", () => {
    let state = createInitialOfficeState({ wander: true, seed: 1 })
    state = tick(state)
    const away = OFFICE_EMPLOYEE_IDS.filter(
      (id) => activityOf(state.movement[id]) !== "at-desk",
    )
    expect(away).toHaveLength(1)
    // Scout and Relay start working, Pixel waiting: none of them may leave.
    expect(["scout", "relay", "pixel"]).not.toContain(away[0])
    expect(ROAM_DESTINATIONS.has(spotOf(state, away[0])!)).toBe(true)
  })

  it("is deterministic for a seed", () => {
    const a = tick(createInitialOfficeState({ wander: true, seed: 99 }), 12)
    const b = tick(createInitialOfficeState({ wander: true, seed: 99 }), 12)
    expect(a.movement).toEqual(b.movement)
    expect(a.activity).toEqual(b.activity)
  })

  it("keeps working employees at their desks: at desk means busy", () => {
    let state = createInitialOfficeState({ wander: true, seed: 3 })
    for (let i = 0; i < 40; i++) {
      state = tick(state)
      expect(activityOf(state.movement.scout)).toBe("at-desk")
      expect(activityOf(state.movement.relay)).toBe("at-desk")
    }
  })

  it("moves people on after a while: home, or to another reason", () => {
    let state = createInitialOfficeState({ wander: true, seed: 5 })
    state = tick(state)
    const [id] = OFFICE_EMPLOYEE_IDS.filter(
      (e) => activityOf(state.movement[e]) !== "at-desk",
    )
    const first = state.movement[id]
    state = tick(state, BREAK_TICKS + OFFICE_EMPLOYEE_IDS.length)
    expect(state.movement[id]).not.toEqual(first)
  })

  it("never puts two people on one spot", () => {
    let state = createInitialOfficeState({ wander: true, seed: 11 })
    for (let i = 0; i < 60; i++) {
      state = tick(state)
      const spots = OFFICE_EMPLOYEE_IDS.map((id) => state.movement[id])
        .filter((m) => m.kind === "at")
        .map((m) => (m.kind === "at" ? m.node : ""))
      expect(new Set(spots).size).toBe(spots.length)
    }
  })

  it("sends someone with a new task straight back to their desk", () => {
    let state = createInitialOfficeState({ wander: true, seed: 1 })
    state = tick(state)
    const [id] = OFFICE_EMPLOYEE_IDS.filter(
      (e) => activityOf(state.movement[e]) !== "at-desk",
    )
    state = officeReducer(state, {
      type: "setStatus",
      id,
      status: "working",
      instant: true,
    })
    expect(activityOf(state.movement[id])).toBe("at-desk")
  })

  it("visits a colleague's office, never their own", () => {
    let state = createInitialOfficeState({ wander: true, seed: 2 })
    let visits = 0
    for (let i = 0; i < 80; i++) {
      state = tick(state)
      for (const id of OFFICE_EMPLOYEE_IDS) {
        const m = state.movement[id]
        if (m.kind === "at" && m.node.startsWith("visit:")) {
          visits++
          expect(m.node).not.toBe(`visit:${id}`)
        }
      }
    }
    expect(visits).toBeGreaterThan(0)
  })
})

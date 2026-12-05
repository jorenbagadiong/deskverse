import { describe, expect, it } from "vitest"

import { getOfficeEmployee, officeEmployees, roomAt } from "@/config/office"
import { createLiveStore, entryFor, liveLocation } from "@/lib/office-live"
import {
  animFor,
  CELEBRATE_SECONDS,
  characterLook,
  shortestAngle,
  stepMovement,
  STRIDE,
  type Progress,
} from "@/lib/office-motion"
import { activityOf } from "@/lib/office-movement"
import {
  createInitialOfficeState,
  officeReducer,
} from "@/lib/office-simulation"

const look = getOfficeEmployee("quill").look

describe("stepping walks", () => {
  it("moves a walker along the route and reports the arrival once", () => {
    let state = createInitialOfficeState()
    state = officeReducer(state, {
      type: "goTo",
      id: "quill",
      destination: "pantry",
    })
    const store = createLiveStore(state.movement)
    const progress: Progress = new Map()
    const m = state.movement.quill
    if (m.kind !== "walking") throw new Error("expected a walk")
    const arrivals: string[] = []
    let last = { x: store.get("quill")!.x, z: store.get("quill")!.z }
    let steps = 0
    for (; steps < 2000; steps++) {
      const { arrivals: a, busy } = stepMovement(
        state.movement,
        store,
        progress,
        1 / 60,
        false,
      )
      arrivals.push(...a.map(([id]) => id))
      const p = store.get("quill")!
      // Never more than one frame's worth of walking at a time: no teleporting.
      expect(Math.hypot(p.x - last.x, p.z - last.z)).toBeLessThan(0.05)
      last = { x: p.x, z: p.z }
      if (!busy) break
    }
    expect(arrivals).toEqual(["quill"])
    expect(store.get("quill")!.node).toBe(m.target)
    expect(store.get("quill")!.stride).toBeCloseTo(m.route.total, 1)
    // Still reported once on later frames.
    expect(
      stepMovement(state.movement, store, progress, 1 / 60, false).arrivals,
    ).toEqual([])
  })

  it("arrives at once under reduced motion", () => {
    let state = createInitialOfficeState()
    state = officeReducer(state, {
      type: "goTo",
      id: "vera",
      destination: "meeting",
    })
    const store = createLiveStore(state.movement)
    const { arrivals } = stepMovement(state.movement, store, new Map(), 0, true)
    expect(arrivals.map(([id]) => id)).toEqual(["vera"])
  })

  it("turns the short way round", () => {
    expect(shortestAngle(0.1, Math.PI * 2 - 0.1)).toBeCloseTo(-0.2)
    expect(shortestAngle(-3, 3)).toBeCloseTo(6 - Math.PI * 2)
  })
})

describe("choosing the animation", () => {
  it("shows status at the desk: typing, waving, celebrating, slumping", () => {
    expect(animFor("working", "at-desk", 10)).toBe("type")
    expect(animFor("waiting", "at-desk", 10)).toBe("wave")
    expect(animFor("failed", "at-desk", 10)).toBe("slump")
    expect(animFor("completed", "at-desk", 0.5)).toBe("celebrate")
    expect(animFor("completed", "at-desk", CELEBRATE_SECONDS + 1)).toBe("sit")
    expect(animFor("idle", "at-desk", 10)).toBe("sit")
  })

  it("walks while walking, sleeps on the sofa, sits at games and meetings", () => {
    expect(animFor("idle", "walking", 0)).toBe("walk")
    expect(animFor("idle", "resting", 0)).toBe("sleep")
    expect(animFor("idle", "gaming", 0)).toBe("sit")
    expect(animFor("idle", "meeting", 0)).toBe("sit")
    // DV-002C Phase 2: coffee at the pantry is the drink animation.
    expect(animFor("idle", "coffee-break", 0)).toBe("drink")
  })

  it("drives the walk cycle by distance, not time", () => {
    const at = (stride: number, time: number) =>
      characterLook({
        look,
        status: "idle",
        activity: "walking",
        heading: Math.PI / 2,
        stride,
        time,
        sinceStatus: 100,
        phase: 0,
        reducedMotion: false,
      }).frame
    expect(at(0, 0)).toBe(at(0, 5))
    expect(at(STRIDE / 2, 0)).toBe(4)
    expect(at(STRIDE, 0)).toBe(0)
  })

  it("holds still under reduced motion, keeping the readable pose and bubble", () => {
    const view = (time: number) =>
      characterLook({
        look,
        status: "working",
        activity: "at-desk",
        heading: Math.PI / 2,
        stride: 0,
        time,
        sinceStatus: 100,
        phase: 0.3,
        reducedMotion: true,
      })
    expect(view(0)).toEqual(view(12.3))
    expect(view(0)).toMatchObject({
      anim: "type",
      bubble: "working",
      looping: false,
    })
  })

  it("never uses color alone: every status but idle gets a bubble glyph", () => {
    const bubble = (status: Parameters<typeof animFor>[0]) =>
      characterLook({
        look,
        status,
        activity: "at-desk",
        heading: 0,
        stride: 0,
        time: 0,
        sinceStatus: 100,
        phase: 0,
        reducedMotion: false,
      }).bubble
    expect(bubble("idle")).toBeNull()
    expect(bubble("working")).toBe("working")
    expect(bubble("waiting")).toBe("waiting")
    expect(bubble("completed")).toBe("completed")
    expect(bubble("failed")).toBe("failed")
  })
})

describe("live positions", () => {
  it("starts every employee at the desk in their own office", () => {
    const store = createLiveStore(createInitialOfficeState().movement)
    for (const e of officeEmployees) {
      const entry = store.get(e.id)!
      expect(entry.y).toBe(0)
      expect(roomAt(entry.x, entry.z)).toBe(e.id)
      expect(entry.moving).toBe(false)
    }
  })

  it("resolves a stop command to the walker's live point", () => {
    let state = createInitialOfficeState()
    state = officeReducer(state, {
      type: "goTo",
      id: "quill",
      destination: "pantry",
    })
    const store = createLiveStore(state.movement)
    const m = state.movement.quill
    if (m.kind !== "walking") throw new Error("expected a walk")
    const mid = m.route.points[1]
    store.set("quill", {
      ...entryFor(m),
      x: mid.x,
      z: mid.z,
      node: mid.node ?? null,
    })
    state = officeReducer(state, {
      type: "stop",
      id: "quill",
      at: liveLocation(store, "quill")!,
    })
    expect(activityOf(state.movement.quill)).not.toBe("walking")
    expect(state.statuses.quill).toBe("idle")
  })
})

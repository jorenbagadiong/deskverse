import { describe, expect, it } from "vitest"

import { getOfficeEmployee, OFFICE_EMPLOYEE_IDS } from "@/config/office"
import {
  buildOfficeLiveState,
  emptyRows,
  type LiveEmployee,
  type OfficeLiveState,
} from "@/lib/office-live-state"
import { claimedNode, movementOptions } from "@/lib/office-movement"
import { handoffStop, INBOX_SPOTS } from "@/lib/office-navigation"
import {
  BREAK_TICKS,
  createInitialOfficeState,
  officeReducer,
  type OfficeAction,
  type OfficeState,
} from "@/lib/office-simulation"
import { statusCardModel } from "@/lib/office-status-card"

/**
 * The reducer's Live actions (DV-002C Phase 2): live updates feed the same
 * state as Demo, with the same movement rules, plus handoff walks and
 * waiting for the owner.
 */

const NOW = "2026-12-05T12:00:00.000Z"

/** An all-idle live state, with some employees overridden. */
function live(
  employees: Partial<Record<string, Partial<LiveEmployee>>> = {},
  extra: Partial<OfficeLiveState> = {},
): OfficeLiveState {
  const base = buildOfficeLiveState({
    ...emptyRows(NOW),
    tables: {
      tickets: true,
      orchestrator: true,
      workers: true,
      approvals: true,
      tempo: false,
      relay: false,
    },
    workerOnline: true,
  })
  for (const [id, patch] of Object.entries(employees))
    base.employees[id as keyof typeof base.employees] = {
      ...base.employees[id as keyof typeof base.employees],
      ...patch,
    }
  return { ...base, ...extra }
}

const run = (state: OfficeState, ...actions: OfficeAction[]) =>
  actions.reduce(officeReducer, state)

const liveState = () => createInitialOfficeState({ mode: "live" })

/** Finishes every walk in progress (what the canvas reports). */
function arriveAll(state: OfficeState) {
  let next = state
  for (const id of OFFICE_EMPLOYEE_IDS) {
    const m = next.movement[id]
    if (m.kind === "walking")
      next = officeReducer(next, { type: "arrive", id, routeId: m.routeId })
  }
  return next
}

const at = (state: OfficeState, id: (typeof OFFICE_EMPLOYEE_IDS)[number]) =>
  claimedNode(state.movement[id])

describe("Live mode in the reducer", () => {
  it("starts with everyone idle, and simulated actions do nothing", () => {
    const state = liveState()
    expect(state.mode).toBe("live")
    expect(Object.values(state.statuses)).toEqual(
      OFFICE_EMPLOYEE_IDS.map(() => "idle"),
    )
    expect(
      officeReducer(state, {
        type: "setStatus",
        id: "scout",
        status: "working",
      }),
    ).toBe(state)
    // A Demo office ignores live updates.
    const demo = createInitialOfficeState()
    expect(officeReducer(demo, { type: "liveUpdate", state: live() })).toBe(
      demo,
    )
  })

  it("the first update is a baseline: statuses set, nothing logged", () => {
    const state = run(liveState(), {
      type: "liveUpdate",
      state: live({ scout: { status: "working", rightNow: "Researching" } }),
    })
    expect(state.statuses.scout).toBe("working")
    expect(state.activity.filter((a) => a.kind === "status")).toEqual([])
  })

  it("later changes log one activity entry each", () => {
    const state = run(
      liveState(),
      { type: "liveUpdate", state: live() },
      {
        type: "liveUpdate",
        state: live({ quill: { status: "working", rightNow: "Writing" } }),
      },
      {
        type: "liveUpdate",
        state: live({ quill: { status: "working", rightNow: "Writing" } }),
      },
    )
    const entries = state.activity.filter((a) => a.kind === "status")
    expect(entries.map((e) => e.message)).toEqual([
      "Quill is now working: Writing",
    ])
  })

  it("feeds the status card, tooltip and panel from the same live entry", () => {
    const entry: Partial<LiveEmployee> = {
      status: "working",
      rightNow: "Researching AFT-0007 · Kettle",
      ticket: { reference: "AFT-0007", title: "Kettle", href: "/tickets/x" },
      progress: { count: 1, total: 3, label: "Products done in this run" },
      recent: [{ id: 1, message: "Started work" }],
    }
    const state = run(liveState(), {
      type: "liveUpdate",
      state: live({ scout: entry }),
    })
    expect(statusCardModel(state, "scout")).toMatchObject({
      mode: "live",
      status: "working",
      ...entry,
    })
    expect(statusCardModel(liveState(), "scout").rightNow).toBe(
      "Connecting to the live office…",
    )
  })

  it("needs you: walks to the inbox, and back once it's resolved", () => {
    const waiting = {
      status: "waiting",
      needsYou: "Pick a report.",
      destination: "inbox",
    } as const
    let state = run(liveState(), { type: "liveUpdate", state: live() })
    state = officeReducer(state, {
      type: "liveUpdate",
      state: live({ quill: waiting }),
    })
    expect(state.movement.quill).toMatchObject({
      kind: "walking",
      destination: "inbox",
    })
    state = arriveAll(state)
    expect(INBOX_SPOTS).toContain(at(state, "quill"))
    expect(statusCardModel(state, "quill").activity).toBe("at-inbox")
    // Resolved by the owner: back to the desk.
    state = officeReducer(state, { type: "liveUpdate", state: live() })
    expect(state.movement.quill).toMatchObject({
      kind: "walking",
      destination: "desk",
    })
    expect(at(arriveAll(state), "quill")).toBe("desk:quill")
  })

  it("inbox overflow: the third waits at their own door", () => {
    const waiting = {
      status: "waiting",
      needsYou: "Input",
      destination: "inbox",
    } as const
    let state = run(liveState(), { type: "liveUpdate", state: live() })
    state = arriveAll(
      officeReducer(state, {
        type: "liveUpdate",
        state: live({ scout: waiting, quill: waiting, pixel: waiting }),
      }),
    )
    expect(INBOX_SPOTS).toContain(at(state, "scout"))
    expect(INBOX_SPOTS).toContain(at(state, "quill"))
    expect(at(state, "pixel")).toBe("door:pixel")
    expect(statusCardModel(state, "pixel").activity).toBe("at-door")
    // The server's own overflow choice is honoured too.
    state = arriveAll(
      officeReducer(state, {
        type: "liveUpdate",
        state: live({
          scout: waiting,
          quill: waiting,
          pixel: { ...waiting, destination: "door" },
        }),
      }),
    )
    expect(at(state, "pixel")).toBe("door:pixel")
  })

  it("blocked stays at the desk with the reason", () => {
    const state = run(
      liveState(),
      { type: "liveUpdate", state: live() },
      {
        type: "liveUpdate",
        state: live({
          pixel: {
            status: "waiting",
            needsYou: "Earlier step failed",
            destination: "desk",
          },
        }),
      },
    )
    expect(at(state, "pixel")).toBe("desk:pixel")
    expect(state.movement.pixel.kind).toBe("at")
  })

  it("a completion is celebrated, carried to the next office, then brought back", () => {
    let state = run(liveState(), {
      type: "liveUpdate",
      state: live({ scout: { eventKey: "2026-12-05T11:00:00.000Z|t1" } }),
    })
    state = officeReducer(state, {
      type: "liveUpdate",
      state: live({
        scout: {
          status: "completed",
          eventKey: "2026-12-05T11:59:00.000Z|t2",
          ticket: {
            reference: "AFT-0007",
            title: "Kettle",
            href: "/tickets/x",
          },
        },
      }),
    })
    const h = state.handoffs.scout!
    expect(h).toMatchObject({
      phase: "celebrating",
      stop: handoffStop("quill"),
    })
    expect(state.activity[0].message).toBe(
      "Scout finished AFT-0007 and is taking it to Quill.",
    )
    // After the celebration: off with the folder.
    state = officeReducer(state, {
      type: "handoffDepart",
      id: "scout",
      handoff: h.id,
    })
    expect(state.movement.scout).toMatchObject({
      kind: "walking",
      destination: "handoff",
      target: "hall:door-quill",
    })
    expect(state.handoffs.scout?.phase).toBe("out")
    state = arriveAll(state)
    expect(state.handoffs.scout?.phase).toBe("at-door")
    expect(statusCardModel(state, "scout").activity).toBe("handing-off")
    state = officeReducer(state, {
      type: "handoffReturn",
      id: "scout",
      handoff: h.id,
    })
    expect(state.handoffs.scout).toBeUndefined()
    expect(at(arriveAll(state), "scout")).toBe("desk:scout")
    // Stale timers are ignored.
    expect(
      officeReducer(state, {
        type: "handoffReturn",
        id: "scout",
        handoff: h.id,
      }),
    ).toBe(state)
  })

  it("Vera carries new videos to the reception desk", () => {
    let state = run(liveState(), { type: "liveUpdate", state: live() })
    state = officeReducer(state, {
      type: "liveUpdate",
      state: live({ vera: { eventKey: "2026-12-05T11:59:00.000Z|d1" } }),
    })
    expect(state.handoffs.vera?.stop).toBe("reception:hub")
    expect(state.activity[0].message).toBe(
      "Vera finished a video and is taking it to the reception inbox.",
    )
  })

  it("no handoff replay from the first response after a reload", () => {
    const state = run(liveState(), {
      type: "liveUpdate",
      state: live({
        scout: { status: "completed", eventKey: "2026-12-05T11:59:00.000Z|t2" },
      }),
    })
    expect(state.handoffs).toEqual({})
  })

  it("reduced motion: positions snap and handoffs are recorded without a walk", () => {
    let state = run(liveState(), {
      type: "liveUpdate",
      state: live(),
      instant: true,
    })
    state = officeReducer(state, {
      type: "liveUpdate",
      instant: true,
      state: live({
        scout: { status: "completed", eventKey: "2026-12-05T11:59:00.000Z|t2" },
        quill: { status: "waiting", needsYou: "Input", destination: "inbox" },
      }),
    })
    expect(state.handoffs).toEqual({})
    expect(state.activity.map((a) => a.message)).toContain(
      "Scout handed new work over to Quill.",
    )
    expect(state.movement.quill.kind).toBe("at")
    expect(INBOX_SPOTS).toContain(at(state, "quill"))
  })

  it("working colleagues never leave the desk for a handoff", () => {
    let state = run(liveState(), { type: "liveUpdate", state: live() })
    state = officeReducer(state, {
      type: "liveUpdate",
      state: live({
        scout: { status: "working", eventKey: "2026-12-05T11:59:00.000Z|t2" },
      }),
    })
    expect(state.handoffs.scout).toBeUndefined()
    expect(at(state, "scout")).toBe("desk:scout")
  })

  it("movement buttons: idle colleagues may take breaks, others may not", () => {
    let state = run(
      liveState(),
      { type: "liveUpdate", state: live() },
      {
        type: "liveUpdate",
        state: live({
          pixel: { status: "failed" },
          scout: { status: "working" },
        }),
      },
    )
    const pantry = (id: "quill" | "pixel" | "scout") =>
      movementOptions(id, state.statuses[id], state.movement, "live").find(
        (o) => o.kind === "pantry",
      )!
    expect(pantry("quill").enabled).toBe(true)
    expect(pantry("pixel")).toMatchObject({
      enabled: false,
      reason: "Live: only idle colleagues take breaks",
    })
    expect(pantry("scout").reason).toBe(
      "Busy with a task: finish or pause it first",
    )
    state = officeReducer(state, {
      type: "goTo",
      id: "pixel",
      destination: "pantry",
    })
    expect(at(state, "pixel")).toBe("desk:pixel")
    state = officeReducer(state, {
      type: "goTo",
      id: "quill",
      destination: "pantry",
    })
    expect(state.movement.quill).toMatchObject({
      kind: "walking",
      destination: "pantry",
    })
  })

  it("free roam: only idle colleagues roam; the pipeline stays in while the worker is offline", () => {
    let state = run(createInitialOfficeState({ mode: "live", wander: true }), {
      type: "liveUpdate",
      state: live(
        {
          scout: { status: "working" },
          quill: { status: "completed" },
          pixel: { status: "failed" },
        },
        { worker: { online: false } },
      ),
    })
    const roamed = new Set<string>()
    for (let i = 0; i < 40; i++) {
      state = arriveAll(officeReducer(state, { type: "ambientTick" }))
      for (const id of OFFICE_EMPLOYEE_IDS)
        if (state.movement[id].kind !== "at" || at(state, id) !== `desk:${id}`)
          roamed.add(id)
    }
    // Vera is idle but part of the pipeline: worker offline keeps her in.
    expect([...roamed].sort()).toEqual(["ledger", "relay", "tempo"])
    expect(BREAK_TICKS).toBeGreaterThan(0)
  })

  it("worker offline: a break the owner starts still happens (manual moves win)", () => {
    const offline = live({}, { worker: { online: false } })
    let state = run(liveState(), { type: "liveUpdate", state: offline })
    expect(state.statuses.pixel).toBe("idle")
    state = officeReducer(state, {
      type: "goTo",
      id: "pixel",
      destination: "pantry",
    })
    expect(state.movement.pixel).toMatchObject({
      kind: "walking",
      destination: "pantry",
    })
    // Several polls arrive while Pixel walks: none of them sends Pixel back.
    for (let i = 0; i < 4; i++) {
      state = officeReducer(state, { type: "liveUpdate", state: offline })
      expect(state.movement.pixel).toMatchObject({ destination: "pantry" })
    }
    state = arriveAll(state)
    expect(at(state, "pixel")).toMatch(/^pantry:/)
    // …and Pixel stays there through more polls.
    for (let i = 0; i < 3; i++)
      state = officeReducer(state, { type: "liveUpdate", state: offline })
    expect(at(state, "pixel")).toMatch(/^pantry:/)
    // A real status change still wins: working sends Pixel back to the desk.
    state = officeReducer(state, {
      type: "liveUpdate",
      state: live(
        { pixel: { status: "working" } },
        { worker: { online: true } },
      ),
    })
    expect(state.movement.pixel).toMatchObject({
      kind: "walking",
      destination: "desk",
    })
  })

  it("Demo ⇄ Live: Demo restores the simulated statuses and leaves the inbox", () => {
    let state = run(liveState(), { type: "liveUpdate", state: live() })
    state = arriveAll(
      officeReducer(state, {
        type: "liveUpdate",
        state: live({
          quill: { status: "waiting", needsYou: "x", destination: "inbox" },
        }),
      }),
    )
    state = officeReducer(state, {
      type: "setMode",
      mode: "demo",
      instant: true,
    })
    expect(state.mode).toBe("demo")
    expect(state.live).toBe(null)
    for (const id of OFFICE_EMPLOYEE_IDS)
      expect(state.statuses[id]).toBe(getOfficeEmployee(id).initialStatus)
    expect(at(state, "quill")).toBe("desk:quill")
    // Simulated actions work again.
    state = officeReducer(state, {
      type: "setStatus",
      id: "quill",
      status: "working",
    })
    expect(state.statuses.quill).toBe("working")
    state = officeReducer(state, { type: "setMode", mode: "live" })
    expect(state.mode).toBe("live")
    expect(state.statuses.quill).toBe("idle")
  })
})

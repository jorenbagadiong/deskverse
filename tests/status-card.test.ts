import { describe, expect, it } from "vitest"

import { statusMeta } from "@/config/employee-status"
import { getOfficeEmployee, OFFICE_EMPLOYEE_IDS } from "@/config/office"
import {
  createInitialOfficeState,
  officeReducer,
} from "@/lib/office-simulation"
import {
  roleLine,
  statusCardModel,
  tooltipLine,
} from "@/lib/office-status-card"

describe("status card view-model", () => {
  it("describes every employee from the Demo state", () => {
    const state = createInitialOfficeState()
    for (const id of OFFICE_EMPLOYEE_IDS) {
      const model = statusCardModel(state, id)
      const e = getOfficeEmployee(id)
      expect(model).toMatchObject({
        id,
        name: e.name,
        mode: "demo",
        status: e.initialStatus,
        statusLabel: statusMeta[e.initialStatus].label,
        rightNow: e.tasks[e.initialStatus],
        ticket: null,
        progress: null,
        needsYou: null,
      })
      expect(model.location).toMatch(/^At workstation · /)
    }
  })

  it("follows status and movement changes (one source for card and panel)", () => {
    let state = createInitialOfficeState()
    state = officeReducer(state, {
      type: "setStatus",
      id: "quill",
      status: "completed",
    })
    state = officeReducer(state, {
      type: "goTo",
      id: "quill",
      destination: "pantry",
    })
    const model = statusCardModel(state, "quill")
    expect(model.status).toBe("completed")
    expect(model.rightNow).toBe(getOfficeEmployee("quill").tasks.completed)
    expect(model.location).toBe("Walking to the pantry")
    expect(model.recent.map((r) => r.message)).toEqual([
      "Quill is walking to the pantry.",
      expect.stringContaining("Quill is now completed"),
    ])
  })

  it("keeps the last four events per employee", () => {
    let state = createInitialOfficeState()
    for (const status of [
      "working",
      "waiting",
      "completed",
      "failed",
      "idle",
    ] as const)
      state = officeReducer(state, { type: "setStatus", id: "tempo", status })
    expect(statusCardModel(state, "tempo").recent).toHaveLength(4)
    expect(statusCardModel(state, "scout").recent).toHaveLength(0)
  })

  it("links to the pages where each employee's real work lives", () => {
    const state = createInitialOfficeState()
    expect(statusCardModel(state, "vera").links.map((l) => l.href)).toContain(
      "/approvals",
    )
    expect(statusCardModel(state, "tempo").links.map((l) => l.href)).toEqual([
      "/schedule",
    ])
    expect(statusCardModel(state, "relay").links.map((l) => l.href)).toEqual([
      "/relay",
    ])
    expect(statusCardModel(state, "ledger").links).toEqual([])
  })

  it("gives the tooltip a short status line", () => {
    let state = createInitialOfficeState()
    expect(tooltipLine(statusCardModel(state, "scout"))).toBe("Working")
    state = officeReducer(state, {
      type: "goTo",
      id: "quill",
      destination: "lounge",
      instant: true,
    })
    expect(tooltipLine(statusCardModel(state, "quill"))).toBe("Idle · resting")
  })
})

describe("role line", () => {
  it("shows the agent title only when it differs from the role", () => {
    const pixel = statusCardModel(createInitialOfficeState(), "pixel")
    expect(pixel.agentTitle).toBe(pixel.role)
    expect(roleLine(pixel)).toBe("Video Creator")
    expect(roleLine({ agentTitle: "Research Agent", role: "Research" })).toBe(
      "Research Agent · Research",
    )
    for (const id of OFFICE_EMPLOYEE_IDS) {
      const line = roleLine(statusCardModel(createInitialOfficeState(), id))
      const [first, second] = line.split(" · ")
      expect(first).not.toBe(second)
    }
  })
})

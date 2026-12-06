import { describe, expect, it } from "vitest"

import { getOfficeEmployee, OFFICE_EMPLOYEE_IDS } from "@/config/office"
import { bubbleFor, bubbleGrid } from "@/lib/office-art/dynamic"
import { C } from "@/lib/office-art/palette"
import {
  buildOfficeLiveState,
  emptyRows,
  type LiveEmployee,
  type LiveTaskRow,
  type OfficeLiveState,
} from "@/lib/office-live-state"
import { animFor, characterLook } from "@/lib/office-motion"
import { activityOf, claimedNode } from "@/lib/office-movement"
import {
  createInitialOfficeState,
  officeReducer,
  type OfficeState,
} from "@/lib/office-simulation"
import {
  characterFrame,
  expressionFor,
  FRAMES,
  type Anim,
} from "@/lib/office-sprites/character"
import { K } from "@/lib/office-sprites/palette"
import { fingerprint, mirror } from "@/lib/office-sprites/raster"
import { statusCardModel, tooltipLine } from "@/lib/office-status-card"

/**
 * DV-002C Phase 3 polish: blocked versus needs-you by shape, folder drops
 * when the sender is busy, seeded idle habits and their sprite frames.
 */

const NOW = "2026-12-05T12:00:00.000Z"
const rowsWith = (tasks: Partial<LiveTaskRow>[]) =>
  buildOfficeLiveState({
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
    tasks: tasks.map((t, i) => ({
      id: `t${i}`,
      stage: "scout.research",
      status: "running",
      ticketId: "x",
      ticketNumber: 1,
      ticketTitle: "Kettle",
      failureMessage: null,
      ownerAction: false,
      superseded: false,
      attempts: 1,
      maxAttempts: 3,
      updatedAt: NOW,
      finishedAt: null,
      runDone: 0,
      runTotal: 1,
      ...t,
    })),
  })

describe("blocked versus needs-you, by shape", () => {
  it("maps tasks to what they wait for", () => {
    const state = rowsWith([
      { stage: "scout.research", status: "needs_input" },
      { stage: "quill.script", status: "blocked" },
      { stage: "pixel.render", status: "blocked", ownerAction: true },
      { stage: "vera.review", status: "running" },
    ])
    expect(state.employees.scout.waitingFor).toBe("you")
    expect(state.employees.quill.waitingFor).toBe("blocked")
    // Blocked behind the owner's input still needs the owner.
    expect(state.employees.pixel.waitingFor).toBe("you")
    expect(state.employees.vera.waitingFor).toBeNull()
  })

  it("'!' for the owner, a padlock for an earlier step", () => {
    expect(bubbleFor("waiting", false, "you")).toBe("attention")
    expect(bubbleFor("waiting", false, "blocked")).toBe("blocked")
    expect(bubbleFor("waiting", false, null)).toBe("waiting")
    expect(bubbleFor("failed", false, "you")).toBe("failed")
    // Different glyphs (the ink pixels inside the same bubble outline), not
    // just different colors.
    const glyph = (kind: "attention" | "blocked", ink: number) =>
      fingerprint(bubbleGrid(kind, 0).px.map((v) => (v === ink ? 1 : 0)))
    expect(glyph("attention", C.paper)).not.toBe(glyph("blocked", C.text))
  })

  it("the DOM says it too: Needs you / Blocked in the view-model and tooltip", () => {
    let state = officeReducer(createInitialOfficeState({ mode: "live" }), {
      type: "liveUpdate",
      state: rowsWith([
        { stage: "scout.research", status: "needs_input" },
        { stage: "quill.script", status: "blocked" },
      ]),
    })
    state = { ...state }
    expect(statusCardModel(state, "scout").statusDetail).toBe("needs-you")
    expect(statusCardModel(state, "quill").statusDetail).toBe("blocked")
    expect(tooltipLine(statusCardModel(state, "quill"))).toBe("Blocked")
    expect(statusCardModel(state, "vera").statusDetail).toBeNull()
  })
})

/** An all-idle live state with patches. */
function live(
  patch: Partial<Record<string, Partial<LiveEmployee>>> = {},
): OfficeLiveState {
  const base = rowsWith([])
  for (const [id, p] of Object.entries(patch))
    base.employees[id as keyof typeof base.employees] = {
      ...base.employees[id as keyof typeof base.employees],
      ...p,
    }
  return base
}

describe("a handoff while the sender is busy", () => {
  it("drops a folder on the receiver's desk instead of walking (no queue)", () => {
    let state = officeReducer(createInitialOfficeState({ mode: "live" }), {
      type: "liveUpdate",
      state: live(),
    })
    state = officeReducer(state, {
      type: "liveUpdate",
      state: live({
        scout: { status: "working", eventKey: "2026-12-05T11:59:00.000Z|t2" },
      }),
    })
    expect(state.handoffs.scout).toBeUndefined()
    expect(state.drops).toEqual([
      expect.objectContaining({ from: "scout", to: "quill" }),
    ])
    expect(state.activity[0].message).toBe(
      "Scout handed new work over to Quill.",
    )
    const seq = state.drops[0].seq
    state = officeReducer(state, { type: "dropDone", seq })
    expect(state.drops).toEqual([])
  })

  it("reduced motion: no drop (and no walk), only the activity entry", () => {
    let state = officeReducer(createInitialOfficeState({ mode: "live" }), {
      type: "liveUpdate",
      state: live(),
      instant: true,
    })
    state = officeReducer(state, {
      type: "liveUpdate",
      instant: true,
      state: live({
        scout: { status: "working", eventKey: "2026-12-05T11:59:00.000Z|t2" },
      }),
    })
    expect(state.drops).toEqual([])
    expect(state.handoffs).toEqual({})
  })
})

const tickN = (state: OfficeState, n: number) => {
  let next = state
  for (let i = 0; i < n; i++) {
    next = officeReducer(next, { type: "ambientTick" })
    for (const id of OFFICE_EMPLOYEE_IDS) {
      const m = next.movement[id]
      if (m.kind === "walking")
        next = officeReducer(next, { type: "arrive", id, routeId: m.routeId })
    }
  }
  return next
}

describe("idle habits (seeded)", () => {
  it("are deterministic for a seed", () => {
    const a = tickN(createInitialOfficeState({ wander: true, seed: 7 }), 40)
    const b = tickN(createInitialOfficeState({ wander: true, seed: 7 }), 40)
    expect(a.habits).toEqual(b.habits)
    expect(a.movement).toEqual(b.movement)
    expect(a.seed).toBe(b.seed)
  })

  it("someone stretches at their desk, and a visit starts with a wave", () => {
    let stretched = false
    let waved = false
    let state = createInitialOfficeState({ wander: true, seed: 11 })
    for (let i = 0; i < 80 && !(stretched && waved); i++) {
      state = tickN(state, 1)
      for (const [id, h] of Object.entries(state.habits)) {
        if (h?.kind === "stretch") {
          stretched = true
          expect(claimedNode(state.movement[id as "scout"])).toBe(`desk:${id}`)
        }
        if (h?.kind === "wave") waved = true
      }
    }
    expect(stretched).toBe(true)
    expect(waved).toBe(true)
  })

  it("a habit ends on its own timer, and getting up ends it at once", () => {
    let state = createInitialOfficeState({ wander: true, seed: 11 })
    for (let i = 0; i < 40 && Object.keys(state.habits).length === 0; i++)
      state = tickN(state, 1)
    const [id, habit] = Object.entries(state.habits)[0] as [
      "scout",
      { seq: number },
    ]
    expect(
      officeReducer(state, { type: "habitDone", id, seq: habit.seq }).habits[
        id
      ],
    ).toBeUndefined()
    // A stale timer does nothing.
    expect(
      officeReducer(state, { type: "habitDone", id, seq: habit.seq + 999 }),
    ).toBe(state)
  })

  it("Ledger naps on the beanbag when off duty; nobody else can", () => {
    let napped = false
    let state = createInitialOfficeState({ wander: true, seed: 3 })
    for (let i = 0; i < 200 && !napped; i++) {
      state = tickN(state, 1)
      for (const id of OFFICE_EMPLOYEE_IDS)
        if (activityOf(state.movement[id]) === "napping") {
          expect(id).toBe("ledger")
          napped = true
        }
    }
    expect(napped).toBe(true)
    expect(animFor("idle", "napping", 10)).toBe("nap")
  })

  it("chooses the habit animations", () => {
    expect(animFor("idle", "at-desk", 10, { habit: "stretch" })).toBe("stretch")
    expect(animFor("idle", "at-desk", 10, { habit: "wave" })).toBe("sitwave")
    expect(animFor("idle", "chatting", 10, { habit: "wave" })).toBe("wave")
    expect(animFor("idle", "window", 10)).toBe("look")
    // Busy people don't stretch.
    expect(animFor("working", "at-desk", 10, { habit: "stretch" })).toBe("type")
    const look = getOfficeEmployee("ledger").look
    const nap = characterLook({
      look,
      status: "idle",
      activity: "napping",
      heading: 0,
      stride: 0,
      time: 0,
      sinceStatus: 100,
      phase: 0,
      reducedMotion: true,
    })
    expect(nap.face.eyes).toBe("closed")
    expect(nap.bubble).toBe("sleep")
    expect(nap.looping).toBe(false)
  })
})

describe("new frames (compositor)", () => {
  const frame = (anim: Anim, dir: "SE" | "SW" | "NE" | "NW", n: number) => {
    const e = getOfficeEmployee("vera")
    return characterFrame(e.look, {
      dir,
      anim,
      frame: n,
      face: expressionFor("idle", e.look),
    })
  }

  it("draws the same pixels every time (golden fingerprints)", () => {
    const golden: Record<string, Record<"SE" | "NE", string[]>> = {
      stretch: {
        SE: ["5c7d3186", "979a51a8", "06cd6e88", "5c7d3186"],
        NE: ["b98a6cf5", "241e780f", "da3e988f", "b98a6cf5"],
      },
      look: {
        SE: ["c4a7dce3", "c4a7dce3", "808a03ff", "808a03ff"],
        NE: ["4c6713c6", "4c6713c6", "161c77d6", "161c77d6"],
      },
      sitwave: {
        SE: ["aaff2e3c", "46f29cc0", "aaff2e3c", "46f29cc0"],
        NE: ["1f104f23", "2c92f487", "1f104f23", "2c92f487"],
      },
    }
    for (const [anim, dirs] of Object.entries(golden))
      for (const dir of ["SE", "NE"] as const)
        expect(
          dirs[dir].map((_, n) => fingerprint(frame(anim as Anim, dir, n).px)),
          `${anim} ${dir}`,
        ).toEqual(dirs[dir])
  })

  it("SW and NW mirror SE and NE exactly", () => {
    for (const anim of ["stretch", "look", "nap", "sitwave"] as Anim[])
      for (let n = 0; n < FRAMES[anim]; n++) {
        expect(frame(anim, "SW", n).px).toEqual(mirror(frame(anim, "SE", n)).px)
        expect(frame(anim, "NW", n).px).toEqual(mirror(frame(anim, "NE", n)).px)
      }
  })

  it("the bigger folder: an outlined block with a highlight", () => {
    const g = frame("carry", "SE", 0)
    const count = (index: number) => g.px.filter((v) => v === index).length
    expect(
      count(K.folder) + count(K.folderHi) + count(K.folderShade),
    ).toBeGreaterThanOrEqual(55)
    expect(count(K.folderHi)).toBeGreaterThanOrEqual(10)
    // Its own dark edge, inside the silhouette outline: two pixels deep.
    const w = g.w
    const row = (y: number) => [...g.px.slice(y * w, (y + 1) * w)]
    const folderRows = Array.from({ length: g.h }, (_, y) => y).filter((y) =>
      row(y).includes(K.folder),
    )
    const top = folderRows[0]
    expect(row(top - 2).filter((v) => v === K.outline).length).toBeGreaterThan(
      8,
    )
  })
})

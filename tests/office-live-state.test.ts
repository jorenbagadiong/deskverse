import { describe, expect, it } from "vitest"

import { OFFICE_EMPLOYEE_IDS } from "@/config/office"
import {
  assignInbox,
  buildOfficeLiveState,
  COMPLETED_FOR_MS,
  defaultFreeRoam,
  emptyRows,
  eventMessage,
  handoffsBetween,
  INBOX_CAPACITY,
  isOfficeLiveState,
  MAX_POLL_FAILURES,
  NEXT_STOP,
  pollDecision,
  recentFor,
  type LiveEventRow,
  type LiveRows,
  type LiveTaskRow,
  type OfficeLiveState,
  type TaskStatus,
} from "@/lib/office-live-state"

/**
 * Live mode's row-to-office mapping (DV-002C Phase 2): every rule that turns
 * database rows into what the seven employees show, without a database.
 */

const NOW = "2026-12-05T12:00:00.000Z"
const ago = (ms: number) => new Date(Date.parse(NOW) - ms).toISOString()

const T1 = "11111111-1111-4111-8111-111111111111"

function task(overrides: Partial<LiveTaskRow> = {}): LiveTaskRow {
  return {
    id: "aaaaaaaa-0000-4000-8000-000000000001",
    stage: "scout.research",
    status: "running",
    ticketId: T1,
    ticketNumber: 7,
    ticketTitle: "Cordless kettle review",
    failureMessage: null,
    ownerAction: false,
    superseded: false,
    attempts: 1,
    maxAttempts: 3,
    updatedAt: ago(10_000),
    finishedAt: null,
    runDone: 1,
    runTotal: 3,
    ...overrides,
  }
}

function rows(overrides: Partial<LiveRows> = {}): LiveRows {
  return {
    ...emptyRows(NOW),
    tables: {
      tickets: true,
      orchestrator: true,
      workers: true,
      approvals: true,
      tempo: true,
      relay: true,
    },
    workerOnline: true,
    tempo: {
      active: 0,
      next: null,
      changedAt: null,
      newest: null,
      timeZone: "Europe/Amsterdam",
    },
    relay: {
      counts: {
        prepared: 0,
        exported: 0,
        simulated: 0,
        needs_attention: 0,
        retracted: 0,
      },
      newest: null,
    },
    ...overrides,
  }
}

const scoutWith = (status: TaskStatus, extra: Partial<LiveTaskRow> = {}) =>
  buildOfficeLiveState(rows({ tasks: [task({ status, ...extra })] })).employees
    .scout

describe("live mapping: pipeline tasks", () => {
  it("running → working at the desk, with ticket, progress and links", () => {
    const scout = scoutWith("running")
    expect(scout).toMatchObject({
      status: "working",
      rightNow: "Researching AFT-0007 · Cordless kettle review",
      ticket: {
        reference: "AFT-0007",
        title: "Cordless kettle review",
        href: `/tickets/${T1}`,
      },
      progress: { count: 1, total: 3, label: "Products done in this run" },
      needsYou: null,
      destination: "desk",
      links: [{ label: "Open tickets", href: "/tickets" }],
    })
  })

  it("progress only when there's more than one product to count", () => {
    expect(scoutWith("running", { runTotal: 1, runDone: 0 }).progress).toBe(
      null,
    )
  })

  it.each(["queued", "waiting_dependencies"] as const)(
    "%s → idle, next up",
    (status) => {
      const scout = scoutWith(status)
      expect(scout.status).toBe("idle")
      expect(scout.rightNow).toBe("Next up: AFT-0007 · Cordless kettle review")
      expect(scout.progress).toBe(null)
    },
  )

  it("retry_wait → idle, next up (retrying)", () => {
    expect(scoutWith("retry_wait")).toMatchObject({
      status: "idle",
      rightNow: "Next up: retrying AFT-0007 · Cordless kettle review",
    })
  })

  it("needs_input → waiting at the inbox with the task's message", () => {
    expect(
      scoutWith("needs_input", { failureMessage: "Choose a product report." }),
    ).toMatchObject({
      status: "waiting",
      needsYou: "Choose a product report.",
      destination: "inbox",
    })
    // A plain fallback when the task has no message.
    expect(scoutWith("needs_input").needsYou).toBe(
      "Scout needs your input to continue.",
    )
  })

  it("blocked → waiting at the desk with the reason, unless the owner is the blocker", () => {
    const reason = "An earlier step for this product didn't succeed."
    expect(scoutWith("blocked", { failureMessage: reason })).toMatchObject({
      status: "waiting",
      needsYou: reason,
      destination: "desk",
    })
    expect(
      scoutWith("blocked", { failureMessage: reason, ownerAction: true })
        .destination,
    ).toBe("inbox")
  })

  it("failed → failed (unless a retry superseded it)", () => {
    expect(
      scoutWith("failed", { failureMessage: "Source unreachable." }),
    ).toMatchObject({
      status: "failed",
      rightNow:
        "Failed on AFT-0007 · Cordless kettle review: Source unreachable.",
    })
    expect(scoutWith("failed", { superseded: true })).toMatchObject({
      status: "idle",
      ticket: null,
    })
  })

  it("completed → completed for 3 minutes, then idle", () => {
    expect(
      scoutWith("completed", { finishedAt: ago(COMPLETED_FOR_MS - 1000) })
        .status,
    ).toBe("completed")
    expect(
      scoutWith("completed", { finishedAt: ago(COMPLETED_FOR_MS + 1000) }),
    ).toMatchObject({
      status: "idle",
      rightNow: "Last finished AFT-0007 · Cordless kettle review",
    })
  })

  it("cancelled → idle", () => {
    expect(scoutWith("cancelled")).toMatchObject({
      status: "idle",
      ticket: null,
    })
  })

  it("maps each stage to its own employee", () => {
    const state = buildOfficeLiveState(
      rows({
        tasks: [
          task({ stage: "quill.script", status: "running" }),
          task({ stage: "pixel.render", status: "failed" }),
          task({ stage: "vera.review", status: "needs_input" }),
        ],
      }),
    )
    expect(state.employees.scout.status).toBe("idle")
    expect(state.employees.quill.status).toBe("working")
    expect(state.employees.quill.rightNow).toMatch(/^Writing the script for/)
    expect(state.employees.pixel.status).toBe("failed")
    expect(state.employees.vera.status).toBe("waiting")
  })

  it("recent: at most four events, newest first, from all three sources", () => {
    const events: LiveEventRow[] = [
      {
        stage: "scout.research",
        source: "ticket",
        kind: "marked_ready",
        at: ago(60_000),
        ref: "1",
      },
      {
        stage: "scout.research",
        source: "run",
        kind: "task_claimed",
        at: ago(50_000),
        ref: "2",
      },
      {
        stage: "scout.research",
        source: "attempt",
        kind: "running",
        at: ago(49_000),
        ref: "3",
        attempt: 1,
      },
      {
        stage: "scout.research",
        source: "attempt",
        kind: "transient_failure",
        at: ago(40_000),
        ref: "4",
        attempt: 1,
      },
      {
        stage: "scout.research",
        source: "run",
        kind: "task_retry_scheduled",
        at: ago(39_000),
        ref: "5",
      },
      {
        stage: "quill.script",
        source: "run",
        kind: "task_claimed",
        at: ago(1_000),
        ref: "6",
      },
    ]
    const recent = recentFor(events, "scout.research")
    expect(recent.map((r) => r.message)).toEqual([
      "Will retry shortly",
      "Attempt 1 hit a temporary problem",
      "Attempt 1 started",
      "Started work",
    ])
    expect(new Set(recent.map((r) => r.id)).size).toBe(4)
    expect(eventMessage(events[0])).toBe("Ticket: marked ready")
    const scout = buildOfficeLiveState(rows({ tasks: [task()], events }))
      .employees.scout
    expect(scout.recent).toEqual(recent)
  })
})

describe("live mapping: the database", () => {
  it("an empty database: everyone idle, nobody needs you", () => {
    const state = buildOfficeLiveState(rows())
    expect(state.inbox.pending).toBe(0)
    for (const id of OFFICE_EMPLOYEE_IDS) {
      expect(state.employees[id].status).toBe("idle")
      expect(state.employees[id].needsYou).toBe(null)
      expect(state.employees[id].destination).toBe("desk")
      expect(state.employees[id].eventKey).toBe("")
    }
    expect(state.employees.scout.rightNow).toBe(
      "Waiting for a ticket to research",
    )
    expect(state.employees.tempo.rightNow).toBe("No posts scheduled")
    expect(state.employees.relay.rightNow).toBe("No publications yet")
  })

  it("a database without Deskverse tables degrades per employee", () => {
    const state = buildOfficeLiveState(emptyRows(NOW))
    expect(state.worker.online).toBe(false)
    expect(state.employees.scout.rightNow).toBe(
      "Campaign tables aren't set up on this database yet",
    )
    expect(state.employees.tempo.rightNow).toBe(
      "Scheduling isn't set up on this database yet",
    )
    expect(state.employees.relay.rightNow).toBe(
      "Publishing isn't set up on this database yet",
    )
    expect(isOfficeLiveState(state)).toBe(true)
  })

  it("Relay without its table (migration 0009): idle with an explanation", () => {
    const state = buildOfficeLiveState(
      rows({
        tables: { ...rows().tables, relay: false },
        relay: null,
      }),
    )
    expect(state.employees.relay).toMatchObject({
      status: "idle",
      rightNow: "Publishing isn't set up on this database yet",
      links: [{ label: "Relay publishing", href: "/relay" }],
    })
  })

  it("Relay with its table: counts by state; needs attention waits for you", () => {
    const counts = {
      prepared: 2,
      exported: 1,
      simulated: 3,
      needs_attention: 0,
      retracted: 0,
    }
    expect(
      buildOfficeLiveState(rows({ relay: { counts, newest: null } })).employees
        .relay,
    ).toMatchObject({
      status: "idle",
      rightNow: "Publications: 2 prepared, 1 exported, 3 simulated",
    })
    const attention = buildOfficeLiveState(
      rows({
        relay: { counts: { ...counts, needs_attention: 1 }, newest: null },
      }),
    ).employees.relay
    expect(attention).toMatchObject({
      status: "waiting",
      needsYou: "1 publication needs your attention on the Relay page.",
      destination: "inbox",
    })
  })

  describe("Relay history and recovery (DV-007B3)", () => {
    const counts = {
      prepared: 0,
      exported: 1,
      simulated: 1,
      needs_attention: 0,
      retracted: 0,
    }
    const relayOf = (relay: LiveRows["relay"]) =>
      buildOfficeLiveState(rows({ relay })).employees.relay

    it("counts retracted packages separately and stays idle", () => {
      expect(
        relayOf({ counts: { ...counts, retracted: 2 }, newest: null }),
      ).toMatchObject({
        status: "idle",
        rightNow: "Publications: 1 exported, 1 simulated, 2 retracted",
      })
      // Only retracted: still a publication history, not "none yet".
      expect(
        relayOf({
          counts: {
            prepared: 0,
            exported: 0,
            simulated: 0,
            needs_attention: 0,
            retracted: 1,
          },
          newest: null,
        }).rightNow,
      ).toBe("Publications: 1 retracted")
    })

    it("a failed attempt on an open package waits for you to retry from Relay", () => {
      const e = relayOf({ counts, failedAttempts: 1, newest: null })
      expect(e).toMatchObject({
        status: "waiting",
        needsYou: "Simulated posting failed: retry from Relay",
        destination: "inbox",
        waitingFor: "you",
      })
      expect(e.rightNow).toContain("simulated posting failed")
    })

    it("needs attention outranks a failed attempt", () => {
      expect(
        relayOf({
          counts: { ...counts, needs_attention: 1 },
          failedAttempts: 2,
          newest: null,
        }).needsYou,
      ).toBe("1 publication needs your attention on the Relay page.")
    })

    it("missing package files say how many packages need rebuilding", () => {
      expect(relayOf({ counts, missingFiles: 1, newest: null }).rightNow).toBe(
        "Publications: 1 exported, 1 simulated · 1 package needs rebuilding",
      )
      expect(relayOf({ counts, missingFiles: 3, newest: null }).rightNow).toBe(
        "Publications: 1 exported, 1 simulated · 3 packages need rebuilding",
      )
      // Rebuilding is housekeeping, not a request for you.
      expect(relayOf({ counts, missingFiles: 3, newest: null }).status).toBe(
        "idle",
      )
    })

    it("zero or unknown (absent) failures and missing files add nothing", () => {
      for (const extra of [{}, { failedAttempts: 0, missingFiles: 0 }])
        expect(relayOf({ counts, ...extra, newest: null })).toMatchObject({
          status: "idle",
          rightNow: "Publications: 1 exported, 1 simulated",
        })
    })

    it("a database at 0010 (no log table) reports no failed attempts", () => {
      expect(relayOf({ counts, newest: null }).status).toBe("idle")
    })
  })

  it("Tempo: active schedules and the next time in the owner's zone; busy after a change", () => {
    const tempo = {
      active: 2,
      next: "2027-01-05T09:00:00.000Z",
      changedAt: ago(60_000),
      newest: { id: "s1", createdAt: ago(60_000) },
      timeZone: "Europe/Amsterdam",
    }
    expect(buildOfficeLiveState(rows({ tempo })).employees.tempo).toMatchObject(
      {
        status: "working",
        rightNow: "2 active schedules · next Tue, Jan 5, 2027, 10:00",
        links: [{ label: "Schedule", href: "/schedule" }],
      },
    )
    expect(
      buildOfficeLiveState(
        rows({ tempo: { ...tempo, changedAt: ago(600_000) } }),
      ).employees.tempo.status,
    ).toBe("idle")
  })

  it("Ledger is off duty", () => {
    expect(buildOfficeLiveState(rows()).employees.ledger).toMatchObject({
      status: "idle",
      rightNow: "Off duty: analytics arrive in DV-008A",
      links: [],
    })
  })
})

describe("live mapping: worker and approvals", () => {
  it("worker offline: the pipeline idles at its desks", () => {
    const state = buildOfficeLiveState(
      rows({
        workerOnline: false,
        tasks: [
          task({ status: "running" }),
          task({ stage: "quill.script", status: "needs_input" }),
        ],
      }),
    )
    expect(state.worker.online).toBe(false)
    for (const id of ["scout", "quill", "pixel", "vera"] as const) {
      expect(state.employees[id].status).toBe("idle")
      expect(state.employees[id].destination).toBe("desk")
    }
    expect(state.employees.scout.rightNow).toBe(
      "Worker offline: AFT-0007 · Cordless kettle review will resume when it's back",
    )
    expect(state.employees.quill.rightNow).toMatch(/also needs your input$/)
  })

  it("worker online: the same rows mean work", () => {
    const state = buildOfficeLiveState(rows({ tasks: [task()] }))
    expect(state.worker.online).toBe(true)
    expect(state.employees.scout.status).toBe("working")
  })

  it("pending approvals: the inbox count, and Vera's line when she isn't busy", () => {
    const approvals = {
      pending: 3,
      newest: { id: "d3", createdAt: ago(1000) },
    }
    const idleVera = buildOfficeLiveState(rows({ approvals }))
    expect(idleVera.inbox.pending).toBe(3)
    expect(idleVera.employees.vera.rightNow).toBe(
      "3 videos waiting for your approval",
    )
    expect(idleVera.employees.vera.links[0]).toEqual({
      label: "Approval inbox",
      href: "/approvals",
    })
    const one = buildOfficeLiveState(
      rows({ approvals: { ...approvals, pending: 1 } }),
    )
    expect(one.employees.vera.rightNow).toBe(
      "1 video waiting for your approval",
    )
    // Reviewing right now: the review is what she's doing.
    const busy = buildOfficeLiveState(
      rows({ approvals, tasks: [task({ stage: "vera.review" })] }),
    )
    expect(busy.employees.vera.rightNow).toMatch(/^Reviewing the video for/)
    expect(busy.inbox.pending).toBe(3)
  })
})

describe("waiting for the owner", () => {
  it("two at the inbox, the rest at their own door (pipeline order)", () => {
    const state = buildOfficeLiveState(
      rows({
        tasks: [
          task({ stage: "scout.research", status: "needs_input" }),
          task({ stage: "quill.script", status: "needs_input" }),
          task({ stage: "pixel.render", status: "needs_input" }),
        ],
        relay: {
          counts: {
            prepared: 0,
            exported: 0,
            simulated: 0,
            needs_attention: 2,
            retracted: 0,
          },
          newest: null,
        },
      }),
    )
    expect(INBOX_CAPACITY).toBe(2)
    expect(state.employees.scout.destination).toBe("inbox")
    expect(state.employees.quill.destination).toBe("inbox")
    expect(state.employees.pixel.destination).toBe("door")
    expect(state.employees.relay.destination).toBe("door")
  })

  it("assignInbox leaves desk-bound employees alone", () => {
    const base = buildOfficeLiveState(rows()).employees
    expect(assignInbox(base)).toEqual(base)
  })
})

describe("handoffs between polls", () => {
  const withScout = (eventKey: string): OfficeLiveState => {
    const state = buildOfficeLiveState(rows())
    return {
      ...state,
      employees: {
        ...state.employees,
        scout: { ...state.employees.scout, eventKey },
      },
    }
  }

  it("event keys come from the newest completion", () => {
    const state = buildOfficeLiveState(
      rows({
        completions: [
          { stage: "scout.research", taskId: "t9", finishedAt: ago(5_000) },
        ],
      }),
    )
    expect(state.employees.scout.eventKey).toBe(`${ago(5_000)}|t9`)
  })

  it("a newer key means a handoff; the first response is only a baseline", () => {
    const a = withScout(`${ago(60_000)}|t1`)
    const b = withScout(`${ago(1_000)}|t2`)
    expect(handoffsBetween(null, b)).toEqual([])
    expect(handoffsBetween(a, a)).toEqual([])
    expect(handoffsBetween(a, b)).toEqual(["scout"])
  })

  it("no replay on reload, and an older key (a retry reopened the newest) isn't a handoff", () => {
    const newer = withScout(`${ago(1_000)}|t2`)
    const older = withScout(`${ago(60_000)}|t1`)
    // Reload: a fresh page has no previous state.
    expect(handoffsBetween(null, newer)).toEqual([])
    expect(handoffsBetween(newer, older)).toEqual([])
    expect(handoffsBetween(newer, withScout(""))).toEqual([])
  })

  it("Vera hands each new pending video to the inbox", () => {
    const before = buildOfficeLiveState(
      rows({
        approvals: { pending: 1, newest: { id: "d1", createdAt: ago(9_000) } },
      }),
    )
    const after = buildOfficeLiveState(
      rows({
        approvals: { pending: 2, newest: { id: "d2", createdAt: ago(1_000) } },
      }),
    )
    expect(handoffsBetween(before, after)).toEqual(["vera"])
    // Approving the newest leaves an older one: no walk.
    const approved = buildOfficeLiveState(
      rows({
        approvals: { pending: 1, newest: { id: "d1", createdAt: ago(9_000) } },
      }),
    )
    expect(handoffsBetween(after, approved)).toEqual([])
  })

  it("follows pipeline order, ending with Ledger", () => {
    expect(NEXT_STOP).toEqual({
      scout: "quill",
      quill: "pixel",
      pixel: "vera",
      vera: "inbox",
      tempo: "relay",
      relay: "ledger",
      ledger: null,
    })
  })
})

describe("client rules", () => {
  it("free roam starts off under reduced motion", () => {
    expect(defaultFreeRoam(false)).toBe(true)
    expect(defaultFreeRoam(true)).toBe(false)
  })

  it("a database outage means Demo at once, with one line saying why", () => {
    expect(
      pollDecision({ kind: "unavailable", error: "database-unavailable" }, 0),
    ).toEqual({ failures: 0, fallback: "Database not running: showing demo" })
    expect(
      pollDecision({ kind: "unavailable", error: "database-unconfigured" }, 0)
        .fallback,
    ).toBe("Database not configured: showing demo")
  })

  it("other failures fall back after three in a row; success resets", () => {
    let failures = 0
    const fallbacks: (string | null)[] = []
    for (let i = 0; i < MAX_POLL_FAILURES; i++) {
      const d = pollDecision({ kind: "failed" }, failures)
      failures = d.failures
      fallbacks.push(d.fallback)
    }
    expect(fallbacks).toEqual([
      null,
      null,
      "Lost contact with the live office: showing demo",
    ])
    const ok = buildOfficeLiveState(rows())
    expect(pollDecision({ kind: "ok", state: ok }, 2)).toEqual({
      failures: 0,
      fallback: null,
    })
  })

  it("only trusts responses with the full shape", () => {
    expect(isOfficeLiveState(buildOfficeLiveState(rows()))).toBe(true)
    expect(isOfficeLiveState({ error: "database-unavailable" })).toBe(false)
    expect(isOfficeLiveState(null)).toBe(false)
  })
})

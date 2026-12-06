/**
 * Live mode for the office (DV-002C Phase 2): turns the rows that
 * `GET /api/office/state` reads from the local database into what the
 * office shows for each of the seven employees.
 *
 * Every row-to-office rule lives here, as pure functions, so the route only
 * fetches rows and the rules are unit-tested (tests/office-live-state.test.ts).
 * Client-safe: no server imports.
 */
import type { EmployeeStatus } from "@/config/employee-status"
import {
  getOfficeEmployee,
  OFFICE_EMPLOYEE_IDS,
  type OfficeEmployeeId,
} from "@/config/office"
import { formatTicketNumber } from "@/lib/tickets/types"
import { formatInZone } from "@/lib/tempo/ui"

import type { CardLink, StatusCardModel } from "./office-status-card"

// ── Rows (what the route reads) ───────────────────────────────────────────────

/** The orchestrator stage each pipeline employee works on. */
export const LIVE_STAGES = {
  scout: "scout.research",
  quill: "quill.script",
  pixel: "pixel.render",
  vera: "vera.review",
} as const satisfies Partial<Record<OfficeEmployeeId, string>>

export type StageEmployee = keyof typeof LIVE_STAGES
export const STAGE_EMPLOYEES = Object.keys(LIVE_STAGES) as StageEmployee[]
export const STAGES = Object.values(LIVE_STAGES)

export type TaskStatus =
  | "waiting_dependencies"
  | "queued"
  | "running"
  | "retry_wait"
  | "completed"
  | "failed"
  | "needs_input"
  | "blocked"
  | "cancelled"

/** The most relevant worker task for one stage (running, then needs you, then newest). */
export type LiveTaskRow = {
  id: string
  stage: string
  status: TaskStatus
  ticketId: string
  ticketNumber: number
  ticketTitle: string
  failureMessage: string | null
  /** Blocked behind a step that needs the owner (a needs_input prerequisite). */
  ownerAction: boolean
  /** A failed task with a newer task for the same stage and ticket. */
  superseded: boolean
  attempts: number
  maxAttempts: number
  updatedAt: string
  finishedAt: string | null
  /** This stage's tasks in the same run: done and in total (cheap, indexed). */
  runDone: number
  runTotal: number
}

/** The newest completed task per stage (drives handoff walks). */
export type LiveCompletionRow = {
  stage: string
  taskId: string
  finishedAt: string
}

export type LiveEventRow = {
  stage: string
  source: "run" | "attempt" | "ticket"
  /** run_events.type, task_attempts.outcome or ticket_events.type. */
  kind: string
  at: string
  /** Row id within its table (stable). */
  ref: string
  attempt?: number | null
}

export type LiveRows = {
  /** The database's clock (now()), so "the last 3 minutes" never drifts. */
  now: string
  /** Which parts of the schema exist (to_regclass); missing parts degrade. */
  tables: {
    tickets: boolean
    orchestrator: boolean
    workers: boolean
    approvals: boolean
    tempo: boolean
    relay: boolean
  }
  workerOnline: boolean
  tasks: LiveTaskRow[]
  completions: LiveCompletionRow[]
  events: LiveEventRow[]
  approvals: {
    pending: number
    /** Newest pending video (created_at, id). */
    newest: { id: string; createdAt: string } | null
  }
  tempo: {
    active: number
    /** Next scheduled instant of an active schedule, if any. */
    next: string | null
    /** Last time any schedule was created or changed. */
    changedAt: string | null
    newest: { id: string; createdAt: string } | null
    /** The owner's time zone, as /schedule shows times. */
    timeZone: string | null
  } | null
  relay: {
    counts: {
      prepared: number
      exported: number
      simulated: number
      needs_attention: number
      /** Retracted packages (migration 0011), counted apart. */
      retracted: number
    }
    /**
     * Open packages (prepared or exported) with a failed simulation attempt
     * in the log; the owner can retry from Relay. 0 before migration 0011.
     */
    failedAttempts?: number
    /**
     * Prepared, exported and simulated packages whose files are missing
     * (for example after a restore): they need rebuilding. Unknown (absent)
     * when the data folder wasn't checked.
     */
    missingFiles?: number
    newest: { id: string; createdAt: string } | null
  } | null
}

// ── Response (what the office reads) ──────────────────────────────────────────

/** Where an employee should be: their desk, the reception inbox or their own door. */
export type LiveDestination = "desk" | "inbox" | "door"

export type LiveEmployee = Pick<
  StatusCardModel,
  | "status"
  | "rightNow"
  | "ticket"
  | "progress"
  | "needsYou"
  | "recent"
  | "links"
> & {
  destination: LiveDestination
  /**
   * What a waiting employee waits for: the owner ("you": shown with "!") or
   * an earlier step ("blocked": a padlock). Null when not waiting.
   */
  waitingFor: "you" | "blocked" | null
  /**
   * The newest handoff-worthy event ("<ISO time>|<id>", or ""): a newer key
   * between two polls means new work was finished and handed on. Keys only
   * ever grow with new work, so a reload never replays an old handoff.
   */
  eventKey: string
}

export type OfficeLiveState = {
  generatedAt: string
  worker: { online: boolean }
  inbox: { pending: number }
  employees: Record<OfficeEmployeeId, LiveEmployee>
}

/** How long a finished task is shown as completed before going idle. */
export const COMPLETED_FOR_MS = 3 * 60_000
/** Tempo counts as working this long after a schedule changes. */
export const TEMPO_BUSY_MS = 3 * 60_000
/** Spots at the reception inbox; anyone else who needs the owner waits at their door. */
export const INBOX_CAPACITY = 2
export const MAX_LIVE_RECENT = 4

const LINKS: Record<OfficeEmployeeId, CardLink[]> = {
  scout: [{ label: "Open tickets", href: "/tickets" }],
  quill: [{ label: "Open tickets", href: "/tickets" }],
  pixel: [{ label: "Open tickets", href: "/tickets" }],
  vera: [
    { label: "Approval inbox", href: "/approvals" },
    { label: "Open tickets", href: "/tickets" },
  ],
  tempo: [{ label: "Schedule", href: "/schedule" }],
  relay: [{ label: "Relay publishing", href: "/relay" }],
  ledger: [],
}

/** What each pipeline employee does, for "Working on…" and empty states. */
const VERB: Record<StageEmployee, { doing: string; waiting: string }> = {
  scout: { doing: "Researching", waiting: "Waiting for a ticket to research" },
  quill: {
    doing: "Writing the script for",
    waiting: "Waiting for research to script",
  },
  pixel: {
    doing: "Rendering the video for",
    waiting: "Waiting for a script to render",
  },
  vera: {
    doing: "Reviewing the video for",
    waiting: "Waiting for a video to review",
  },
}

const time = (iso: string) => Date.parse(iso)
const key = (at: string, id: string) => `${new Date(at).toISOString()}|${id}`
const plural = (n: number, one: string, many = `${one}s`) =>
  `${n} ${n === 1 ? one : many}`

function ticketOf(row: LiveTaskRow): StatusCardModel["ticket"] {
  return {
    reference: formatTicketNumber(row.ticketNumber),
    title: row.ticketTitle,
    href: `/tickets/${row.ticketId}`,
  }
}

const RUN_EVENT: Record<string, string> = {
  task_claimed: "Started work",
  task_completed: "Finished",
  task_retry_scheduled: "Will retry shortly",
  task_failed: "Failed",
  task_needs_input: "Asked for your input",
  task_blocked: "Blocked by an earlier step",
  task_unblocked: "Unblocked",
  task_cancelled: "Cancelled",
  task_lease_expired: "Lost contact with the worker",
  task_released: "Paused",
  task_retry_requested: "You asked for a retry",
  task_stale_result_refused: "Discarded an outdated result",
}

const ATTEMPT: Record<string, string> = {
  running: "started",
  succeeded: "succeeded",
  transient_failure: "hit a temporary problem",
  permanent_failure: "failed",
  needs_input: "needs your input",
  cancelled: "was cancelled",
  lease_expired: "lost contact with the worker",
  released: "was paused",
  stale: "was outdated",
}

const humanize = (kind: string) => {
  const text = kind.replace(/_/g, " ")
  return `${text[0]?.toUpperCase() ?? ""}${text.slice(1)}`
}

/** One readable line for an event row. */
export function eventMessage(row: LiveEventRow): string {
  if (row.source === "run") return RUN_EVENT[row.kind] ?? humanize(row.kind)
  if (row.source === "attempt") {
    const outcome = ATTEMPT[row.kind] ?? row.kind.replace(/_/g, " ")
    return row.attempt
      ? `Attempt ${row.attempt} ${outcome}`
      : `Attempt ${outcome}`
  }
  return `Ticket: ${humanize(row.kind).toLowerCase()}`
}

/** A small, stable number for React keys (FNV-1a over the row identity). */
function eventId(row: LiveEventRow) {
  let h = 0x811c9dc5
  for (const ch of `${row.source}:${row.ref}`) {
    h ^= ch.charCodeAt(0)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/** Up to four events for one stage, newest first, from all three sources. */
export function recentFor(events: LiveEventRow[], stage: string) {
  return events
    .filter((e) => e.stage === stage)
    .sort((a, b) => time(b.at) - time(a.at) || b.ref.localeCompare(a.ref))
    .slice(0, MAX_LIVE_RECENT)
    .map((e) => ({ id: eventId(e), message: eventMessage(e) }))
}

function idle(
  id: OfficeEmployeeId,
  rightNow: string,
  links = LINKS[id],
): LiveEmployee {
  return {
    status: "idle",
    rightNow,
    ticket: null,
    progress: null,
    needsYou: null,
    recent: [],
    links,
    destination: "desk",
    waitingFor: null,
    eventKey: "",
  }
}

/** One pipeline employee (Scout, Quill, Pixel, Vera) from their stage's rows. */
export function stageEmployee(id: StageEmployee, rows: LiveRows): LiveEmployee {
  const stage = LIVE_STAGES[id]
  if (!rows.tables.tickets || !rows.tables.orchestrator)
    return idle(id, "Campaign tables aren't set up on this database yet")
  const completion = rows.completions.find((c) => c.stage === stage)
  const eventKey = completion
    ? key(completion.finishedAt, completion.taskId)
    : ""
  const task = rows.tasks.find((t) => t.stage === stage)
  const recent = recentFor(rows.events, stage)
  const base = { recent, links: LINKS[id], eventKey }
  if (!task) return { ...idle(id, VERB[id].waiting), ...base, recent }

  const ticket = ticketOf(task)
  const label = `${ticket!.reference} · ${task.ticketTitle}`
  const progress =
    task.runTotal > 1 &&
    (task.status === "running" ||
      task.status === "needs_input" ||
      task.status === "blocked")
      ? {
          count: task.runDone,
          total: task.runTotal,
          label: "Products done in this run",
        }
      : null
  const entry = (
    status: EmployeeStatus,
    rightNow: string,
    extra: Partial<LiveEmployee> = {},
  ): LiveEmployee => ({
    status,
    rightNow,
    ticket,
    progress,
    needsYou: null,
    destination: "desk",
    waitingFor: null,
    ...base,
    ...extra,
  })

  if (!rows.workerOnline) {
    // Decision 3: with the worker offline the pipeline idles in its offices.
    const what =
      task.status === "running"
        ? `${label} will resume when it's back`
        : task.status === "needs_input"
          ? `${label} also needs your input`
          : `next: ${label}`
    return entry("idle", `Worker offline: ${what}`, { progress: null })
  }

  switch (task.status) {
    case "running":
      return entry("working", `${VERB[id].doing} ${label}`)
    case "queued":
    case "waiting_dependencies":
      return entry("idle", `Next up: ${label}`)
    case "retry_wait":
      return entry("idle", `Next up: retrying ${label}`)
    case "needs_input":
      return entry("waiting", `Waiting for you on ${label}`, {
        needsYou:
          task.failureMessage?.trim() ||
          `${getOfficeEmployee(id).name} needs your input to continue.`,
        destination: "inbox",
        waitingFor: "you",
      })
    case "blocked":
      return entry("waiting", `Blocked on ${label}`, {
        needsYou:
          task.failureMessage?.trim() ||
          "Waiting for an earlier step to succeed.",
        // Decision 2: blocked stays at the desk unless the blocker is the owner.
        destination: task.ownerAction ? "inbox" : "desk",
        // Blocked behind the owner's input still needs the owner ("!").
        waitingFor: task.ownerAction ? "you" : "blocked",
      })
    case "failed":
      if (task.superseded)
        return entry("idle", VERB[id].waiting, { ticket: null })
      return entry(
        "failed",
        `Failed on ${label}${task.failureMessage ? `: ${task.failureMessage}` : ""}`,
      )
    case "completed":
      if (
        task.finishedAt &&
        time(rows.now) - time(task.finishedAt) <= COMPLETED_FOR_MS
      )
        return entry("completed", `Finished ${label}`)
      return entry("idle", `Last finished ${label}`)
    case "cancelled":
      return entry("idle", VERB[id].waiting, { ticket: null })
  }
}

function vera(rows: LiveRows): LiveEmployee {
  const base = stageEmployee("vera", rows)
  const { pending, newest } = rows.approvals
  // A new video waiting for approval is handed to the inbox as well.
  const approvalKey = newest ? key(newest.createdAt, newest.id) : ""
  const eventKey = approvalKey > base.eventKey ? approvalKey : base.eventKey
  if (pending > 0 && base.status !== "working" && base.status !== "waiting")
    return {
      ...base,
      rightNow: `${plural(pending, "video")} waiting for your approval`,
      eventKey,
    }
  return { ...base, eventKey }
}

function tempo(rows: LiveRows): LiveEmployee {
  const t = rows.tempo
  if (!rows.tables.tempo || !t)
    return idle("tempo", "Scheduling isn't set up on this database yet")
  const busy =
    t.changedAt !== null && time(rows.now) - time(t.changedAt) <= TEMPO_BUSY_MS
  const next =
    t.next && t.timeZone ? ` · next ${formatInZone(t.next, t.timeZone)}` : ""
  return {
    ...idle(
      "tempo",
      t.active === 0
        ? "No posts scheduled"
        : `${plural(t.active, "active schedule")}${next}`,
    ),
    status: busy ? "working" : "idle",
    eventKey: t.newest ? key(t.newest.createdAt, t.newest.id) : "",
  }
}

function relay(rows: LiveRows): LiveEmployee {
  const r = rows.relay
  if (!rows.tables.relay || !r)
    return idle("relay", "Publishing isn't set up on this database yet")
  const { prepared, exported, simulated, needs_attention, retracted } = r.counts
  const total = prepared + exported + simulated + needs_attention + retracted
  const failed = r.failedAttempts ?? 0
  const missing = r.missingFiles ?? 0
  const parts = [
    prepared && `${prepared} prepared`,
    exported && `${exported} exported`,
    simulated && `${simulated} simulated`,
    retracted && `${retracted} retracted`,
    needs_attention && `${needs_attention} need attention`,
  ].filter(Boolean)
  const notes = [
    failed > 0 && "simulated posting failed",
    missing > 0 &&
      `${plural(missing, "package")} ${missing === 1 ? "needs" : "need"} rebuilding`,
  ].filter(Boolean)
  const summary =
    total === 0 ? "No publications yet" : `Publications: ${parts.join(", ")}`
  const entry: LiveEmployee = {
    ...idle(
      "relay",
      notes.length ? `${summary} · ${notes.join(" · ")}` : summary,
    ),
    eventKey: r.newest ? key(r.newest.createdAt, r.newest.id) : "",
  }
  if (needs_attention > 0)
    return {
      ...entry,
      status: "waiting",
      needsYou: `${plural(needs_attention, "publication")} ${needs_attention === 1 ? "needs" : "need"} your attention on the Relay page.`,
      destination: "inbox",
      waitingFor: "you",
    }
  // A failed simulation attempt since the package was prepared: the owner
  // can retry it from Relay.
  if (failed > 0)
    return {
      ...entry,
      status: "waiting",
      needsYou: "Simulated posting failed: retry from Relay",
      destination: "inbox",
      waitingFor: "you",
    }
  return entry
}

/**
 * Decision 2: two people fit at the reception inbox. Anyone else who needs
 * the owner waits at their own office door (pipeline order decides).
 */
export function assignInbox(
  employees: Record<OfficeEmployeeId, LiveEmployee>,
): Record<OfficeEmployeeId, LiveEmployee> {
  let free = INBOX_CAPACITY
  const out = { ...employees }
  for (const id of OFFICE_EMPLOYEE_IDS) {
    if (out[id].destination !== "inbox") continue
    if (free > 0) free--
    else out[id] = { ...out[id], destination: "door" }
  }
  return out
}

/** The whole office from one set of rows. */
export function buildOfficeLiveState(rows: LiveRows): OfficeLiveState {
  const employees: Record<OfficeEmployeeId, LiveEmployee> = {
    scout: stageEmployee("scout", rows),
    quill: stageEmployee("quill", rows),
    pixel: stageEmployee("pixel", rows),
    vera: vera(rows),
    tempo: tempo(rows),
    relay: relay(rows),
    ledger: idle("ledger", "Off duty: analytics arrive in DV-008A", []),
  }
  return {
    generatedAt: new Date(rows.now).toISOString(),
    worker: { online: rows.workerOnline },
    inbox: { pending: rows.approvals.pending },
    employees: assignInbox(employees),
  }
}

/** Rows for a database with no Deskverse tables at all (or nothing in them). */
export function emptyRows(now: string): LiveRows {
  return {
    now,
    tables: {
      tickets: false,
      orchestrator: false,
      workers: false,
      approvals: false,
      tempo: false,
      relay: false,
    },
    workerOnline: false,
    tasks: [],
    completions: [],
    events: [],
    approvals: { pending: 0, newest: null },
    tempo: null,
    relay: null,
  }
}

// ── Client-side rules ─────────────────────────────────────────────────────────

/** Pipeline order for handoff walks: where finished work is carried to. */
export const NEXT_STOP: Record<
  OfficeEmployeeId,
  OfficeEmployeeId | "inbox" | null
> = {
  scout: "quill",
  quill: "pixel",
  pixel: "vera",
  vera: "inbox",
  tempo: "relay",
  relay: "ledger",
  ledger: null,
}

/**
 * Employees who finished something new between two polls: their event key
 * grew. The first response after a load is only a baseline (prev is null),
 * so reloading never replays old handoffs.
 */
export function handoffsBetween(
  prev: OfficeLiveState | null,
  next: OfficeLiveState,
): OfficeEmployeeId[] {
  if (!prev) return []
  return OFFICE_EMPLOYEE_IDS.filter((id) => {
    const before = prev.employees[id]?.eventKey ?? ""
    const after = next.employees[id]?.eventKey ?? ""
    return after !== "" && after > before && NEXT_STOP[id] !== null
  })
}

/** Decision 4: free roam starts off under reduced motion (the toggle still works). */
export const defaultFreeRoam = (reducedMotion: boolean) => !reducedMotion

/** Poll every ~5 s while Live is on and the page is visible. */
export const POLL_MS = 5_000
/** Consecutive failures (other than a database outage) before Demo. */
export const MAX_POLL_FAILURES = 3

export type PollOutcome =
  | { kind: "ok"; state: OfficeLiveState }
  | { kind: "unavailable"; error: string | null }
  | { kind: "failed" }

/**
 * What one poll result means: a database outage (503 from the endpoint)
 * means "use Demo" straight away, with one line saying why; any other
 * failure counts toward MAX_POLL_FAILURES.
 */
export function pollDecision(
  outcome: PollOutcome,
  failures: number,
): { failures: number; fallback: string | null } {
  if (outcome.kind === "ok") return { failures: 0, fallback: null }
  if (outcome.kind === "unavailable")
    return {
      failures: 0,
      fallback:
        outcome.error === "database-unconfigured"
          ? "Database not configured: showing demo"
          : outcome.error === "local-services-disabled"
            ? "Live mode only runs on your own computer: showing demo"
            : "Database not running: showing demo",
    }
  const next = failures + 1
  return {
    failures: next,
    fallback:
      next >= MAX_POLL_FAILURES
        ? "Lost contact with the live office: showing demo"
        : null,
  }
}

/** A minimal shape check before trusting a response. */
export function isOfficeLiveState(value: unknown): value is OfficeLiveState {
  if (!value || typeof value !== "object") return false
  const v = value as Partial<OfficeLiveState>
  return (
    typeof v.generatedAt === "string" &&
    typeof v.worker?.online === "boolean" &&
    typeof v.inbox?.pending === "number" &&
    !!v.employees &&
    OFFICE_EMPLOYEE_IDS.every(
      (id) =>
        typeof v.employees?.[id]?.status === "string" &&
        typeof v.employees?.[id]?.eventKey === "string",
    )
  )
}

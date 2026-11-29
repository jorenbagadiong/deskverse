import type pg from "pg"

import { TICKET_PLATFORMS, TICKET_PRIORITIES } from "@/lib/tickets/types"
import type { TicketPlatform, TicketPriority } from "@/lib/tickets/types"
import { isUuid } from "@/lib/tickets/validation"
import {
  chooseInstant,
  deriveState,
  insideWindows,
  parseSettings,
  placeInstant,
  quotaProblem,
  suggestSlots,
  type DayUsage,
  type SettingsInput,
} from "@/lib/tempo/rules"
import { localTimeOf, resolveLocalTime } from "@/lib/tempo/time"
import {
  TEMPO_LIMITS,
  type InvalidationReason,
  type LocalTimeInput,
  type ScheduleEvent,
  type ScheduleRecord,
  type ScheduleState,
  type TempoSettings,
} from "@/lib/tempo/types"
import { approvalEligibility } from "@/server/approvals/store"
import {
  canonicalJson,
  sha256,
  type Queryable,
} from "@/server/orchestrator/canonical"
import { transaction } from "@/server/orchestrator/store"
import {
  errorResponse,
  HttpError,
  invalid,
  notFound,
} from "@/server/tickets/http"

/**
 * Tempo scheduling store (DV-007A Phase A).
 *
 * A schedule reserves an owner-zone day slot for one exact, human-approved
 * Pixel video. Nothing here publishes: "due" only means the time arrived.
 *
 * Lock order (same prefix as recordDecision, so approvals, Pixel, Vera and
 * Tempo can never deadlock):
 *   1. tempo-request:<requestId>          (advisory, idempotency)
 *   2. affiliate_tickets row FOR UPDATE   (ticket edits and approvals)
 *   3. pixel-deliverable:<productId>      (advisory, new Pixel versions)
 *   4. vera-review:<deliverableId>        (advisory, new Vera reviews)
 *   5. tempo_settings row FOR SHARE       (quota and zone settings)
 *   6. tempo-day:<owner-zone date>        (advisory, sorted when two days)
 *   7. tempo_schedules rows FOR UPDATE
 * Approval eligibility is always evaluated live after step 4, inside the
 * same transaction; a saved approval receipt is never used.
 */

export interface TempoOptions {
  now?: () => Date
  /** Test hook: runs after every write, before COMMIT. */
  beforeCommit?: () => void
}

type Client = pg.PoolClient

const conflict = (code: string, message: string): never => {
  throw new HttpError(409, code, message)
}

async function advisory(c: Client, key: string) {
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [key])
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

function settingsOf(row: Record<string, unknown>): TempoSettings {
  return {
    ownerTimeZone: row.owner_time_zone as string,
    dailyLimit: row.daily_limit as number,
    platformLimits: row.platform_limits as TempoSettings["platformLimits"],
    windows: row.windows as TempoSettings["windows"],
    version: row.version as number,
    updatedAt: (row.updated_at as Date).toISOString(),
  }
}

export async function getTempoSettings(db: Queryable) {
  const row = (await db.query("SELECT * FROM tempo_settings WHERE id = 1"))
    .rows[0]
  return row ? settingsOf(row) : null
}

export interface SettingsConflict {
  scheduleId: string
  quotaDate: string
  scheduledAt: string
  platform: TicketPlatform
  problem: "outside_windows" | "over_daily_limit" | "over_platform_limit"
  alreadyNeedsAttention: boolean
}

/**
 * Future active schedules that would no longer fit these preferences.
 * Over-capacity days keep their highest-priority, earliest-created
 * schedules within the limits; the rest are listed. Deterministic.
 */
async function settingsConflicts(
  c: Client,
  input: SettingsInput,
  now: Date,
): Promise<SettingsConflict[]> {
  const rows = (
    await c.query(
      `SELECT id, quota_date, scheduled_at, platform, invalidated_at FROM tempo_schedules
        WHERE status = 'scheduled' AND scheduled_at > $1
        ORDER BY quota_date, CASE priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END, created_at, id`,
      [now],
    )
  ).rows
  const out: SettingsConflict[] = []
  const kept = new Map<
    string,
    { total: number; platforms: Map<string, number> }
  >()
  for (const r of rows) {
    const day = dateText(r.quota_date)
    const base = {
      scheduleId: r.id as string,
      quotaDate: day,
      scheduledAt: (r.scheduled_at as Date).toISOString(),
      platform: r.platform as TicketPlatform,
      alreadyNeedsAttention: r.invalidated_at !== null,
    }
    if (
      !insideWindows(
        (r.scheduled_at as Date).getTime(),
        input.ownerTimeZone,
        input.windows,
      )
    ) {
      out.push({ ...base, problem: "outside_windows" })
      continue
    }
    const k = kept.get(day) ?? { total: 0, platforms: new Map() }
    kept.set(day, k)
    const onPlatform = k.platforms.get(r.platform) ?? 0
    const cap = input.platformLimits[r.platform as TicketPlatform]
    if (k.total >= input.dailyLimit)
      out.push({ ...base, problem: "over_daily_limit" })
    else if (cap !== undefined && onPlatform >= cap)
      out.push({ ...base, problem: "over_platform_limit" })
    else {
      k.total++
      k.platforms.set(r.platform, onPlatform + 1)
    }
  }
  return out
}

/**
 * Saves the owner's preferences. expectedVersion is null for the first save.
 *
 * - The owner zone can't change while active schedules exist: their quota
 *   days were counted in it (cancel them first).
 * - Future active schedules that would no longer fit new windows or limits
 *   are reported as conflicts (HTTP 409) unless acknowledgeConflicts is
 *   true. Then the save and a persistent "preferences_changed" invalidation
 *   of exactly those schedules commit together, with history; they stay
 *   Needs Attention until the owner reconfirms, reschedules after
 *   reconfirming, or cancels them.
 */
export async function saveTempoSettings(
  pool: pg.Pool,
  value: unknown,
  expectedVersion: number | null,
  options: TempoOptions & { acknowledgeConflicts?: boolean } = {},
) {
  const parsed = parseSettings(value)
  if (!parsed.ok) throw invalid([], parsed.message)
  const input = parsed.value
  const now = (options.now ?? (() => new Date()))()
  return transaction(pool, async (c) => {
    const current = (
      await c.query("SELECT * FROM tempo_settings WHERE id = 1 FOR UPDATE")
    ).rows[0]
    if ((current?.version ?? null) !== expectedVersion)
      conflict(
        "stale-settings",
        "Tempo settings changed since this page loaded. Reload them first.",
      )
    if (current && current.owner_time_zone !== input.ownerTimeZone) {
      const active = await c.query(
        "SELECT 1 FROM tempo_schedules WHERE status = 'scheduled' LIMIT 1",
      )
      if (active.rowCount)
        conflict(
          "zone-in-use",
          "Cancel the active schedules before changing the owner time zone: their daily quotas were counted in the current zone.",
        )
    }
    const conflicts = await settingsConflicts(c, input, now)
    if (conflicts.length && options.acknowledgeConflicts !== true)
      throw new HttpError(
        409,
        "preference-conflicts",
        `${conflicts.length} scheduled video(s) would no longer fit these preferences. Review them, then save again with acknowledgeConflicts to mark them Needs Attention.`,
        conflicts.map((x) => ({
          path: `schedules.${x.scheduleId}`,
          message: `${x.problem} on ${x.quotaDate}`,
        })),
      )
    const row = (
      await c.query(
        current
          ? `UPDATE tempo_settings SET owner_time_zone = $1, daily_limit = $2, platform_limits = $3, windows = $4,
               version = version + 1, updated_at = clock_timestamp() WHERE id = 1 RETURNING *`
          : `INSERT INTO tempo_settings (id, owner_time_zone, daily_limit, platform_limits, windows)
               VALUES (1, $1, $2, $3, $4) RETURNING *`,
        [
          input.ownerTimeZone,
          input.dailyLimit,
          JSON.stringify(input.platformLimits),
          JSON.stringify(input.windows),
        ],
      )
    ).rows[0]
    const marked = conflicts
      .filter((x) => !x.alreadyNeedsAttention)
      .map((x) => x.scheduleId)
    if (marked.length) {
      // Same row-lock order as every other multi-row writer: by id.
      await c.query(
        "SELECT id FROM tempo_schedules WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE",
        [marked],
      )
      await c.query(
        "SELECT deskverse_tempo_mark($1::uuid[], 'preferences_changed', $2)",
        [marked, { source: "tempo_settings", settingsVersion: row.version }],
      )
    }
    options.beforeCommit?.()
    return { settings: settingsOf(row), conflicts, invalidated: marked }
  })
}

async function sharedSettings(c: Client) {
  const row = (
    await c.query("SELECT * FROM tempo_settings WHERE id = 1 FOR SHARE")
  ).rows[0]
  if (!row)
    conflict(
      "tempo-unconfigured",
      "Choose the owner time zone and daily limit in Tempo settings first.",
    )
  return settingsOf(row)
}

// ---------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : null)

/** node-postgres parses DATE columns into local-midnight Dates; keep them as calendar text. */
function dateText(v: unknown): string {
  if (!(v instanceof Date)) return v as string
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`
}

function recordOf(r: Record<string, unknown>, now: number): ScheduleRecord {
  const scheduledAt = r.scheduled_at as Date
  return {
    id: r.id as string,
    ticketId: r.ticket_id as string,
    productId: r.product_id as string,
    deliverableId: r.deliverable_id as string,
    deliverableVersion: r.deliverable_version as number,
    deliverableSha256: r.deliverable_sha256 as string,
    reviewId: r.review_id as string,
    reviewVersion: r.review_version as number,
    reviewChecksum: r.review_checksum as string,
    decisionId: r.decision_id as string,
    platform: r.platform as TicketPlatform,
    scheduledAt: scheduledAt.toISOString(),
    timeZone: r.time_zone as string,
    localDate: dateText(r.local_date),
    localTime: (r.local_time as string).slice(0, 5),
    utcOffsetMinutes: r.utc_offset_minutes as number,
    ownerTimeZone: r.owner_time_zone as string,
    quotaDate: dateText(r.quota_date),
    priority: r.priority as TicketPriority,
    status: r.status as ScheduleRecord["status"],
    revision: r.revision as number,
    invalidatedAt: iso(r.invalidated_at),
    invalidationReason: (r.invalidation_reason as InvalidationReason) ?? null,
    cancelledAt: iso(r.cancelled_at),
    cancelReason: (r.cancel_reason as string) ?? null,
    supersededAt: iso(r.superseded_at),
    supersededBy: (r.superseded_by as string) ?? null,
    createdAt: iso(r.created_at)!,
    updatedAt: iso(r.updated_at)!,
    ...(r.display_product_name === undefined
      ? {}
      : {
          display: {
            productName: (r.display_product_name as string) || "Product",
            ticketNumber: r.display_ticket_number as number,
            ticketTitle: r.display_ticket_title as string,
          },
        }),
    state: deriveState(
      {
        status: r.status as ScheduleRecord["status"],
        invalidatedAt: r.invalidated_at,
        scheduledAt: scheduledAt.getTime(),
      },
      now,
    ),
  }
}

function eventOf(r: Record<string, unknown>): ScheduleEvent {
  return {
    id: r.id as string,
    scheduleId: r.schedule_id as string,
    revision: r.revision as number,
    kind: r.kind as ScheduleEvent["kind"],
    reason: (r.reason as InvalidationReason) ?? null,
    details: r.details as Record<string, unknown>,
    requestId: (r.request_id as string) ?? null,
    createdAt: iso(r.created_at)!,
  }
}

/**
 * Read-only display fields (Phase C): ticket number and title, and the
 * product name from the video's frozen approved snapshot.
 */
const DISPLAY_SELECT = `SELECT s.*, t.number AS display_ticket_number, t.title AS display_ticket_title,
    snap.data->'product'->>'name' AS display_product_name
  FROM tempo_schedules s
  JOIN affiliate_tickets t ON t.id = s.ticket_id
  JOIN pixel_deliverables d ON d.id = s.deliverable_id
  JOIN pixel_render_jobs j ON j.id = d.render_job_id
  JOIN run_product_snapshots snap ON snap.id = j.snapshot_id`

export async function getSchedule(
  db: Queryable,
  id: string,
  options: TempoOptions = {},
) {
  if (!isUuid(id)) throw notFound("That schedule doesn't exist.")
  const row = (await db.query(`${DISPLAY_SELECT} WHERE s.id = $1`, [id]))
    .rows[0]
  if (!row) throw notFound("That schedule doesn't exist.")
  return recordOf(row, (options.now ?? (() => new Date()))().getTime())
}

export async function scheduleHistory(db: Queryable, id: string) {
  return (
    await db.query(
      "SELECT * FROM tempo_schedule_events WHERE schedule_id = $1 ORDER BY revision",
      [id],
    )
  ).rows.map(eventOf)
}

export interface ScheduleFilters {
  status?: "scheduled" | "cancelled" | "superseded"
  state?: ScheduleState
  ticketId?: string
  platform?: TicketPlatform
  /** Owner-zone quota dates, inclusive. */
  from?: string
  to?: string
  offset?: number
}

/**
 * Stored state only (no MP4 hashing), ordered by time then priority. Use
 * evaluateSchedule before acting on "due".
 */
export async function listSchedules(
  db: Queryable,
  filters: ScheduleFilters = {},
  options: TempoOptions = {},
) {
  const now = (options.now ?? (() => new Date()))()
  const rows = (
    await db.query(
      `${DISPLAY_SELECT}
        WHERE ($1::text IS NULL OR s.status = $1) AND ($2::uuid IS NULL OR s.ticket_id = $2)
          AND ($3::text IS NULL OR s.platform = $3)
          AND ($4::date IS NULL OR s.quota_date >= $4) AND ($5::date IS NULL OR s.quota_date <= $5)
          AND (CASE $6::text
                 WHEN 'cancelled' THEN s.status = 'cancelled'
                 WHEN 'superseded' THEN s.status = 'superseded'
                 WHEN 'needs_attention' THEN s.status = 'scheduled' AND s.invalidated_at IS NOT NULL
                 WHEN 'due' THEN s.status = 'scheduled' AND s.invalidated_at IS NULL AND s.scheduled_at <= $8
                 WHEN 'scheduled' THEN s.status = 'scheduled' AND s.invalidated_at IS NULL AND s.scheduled_at > $8
                 ELSE true END)
        ORDER BY s.scheduled_at, CASE s.priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END, s.id
        LIMIT 51 OFFSET $7`,
      [
        filters.status ?? null,
        filters.ticketId ?? null,
        filters.platform ?? null,
        filters.from ?? null,
        filters.to ?? null,
        filters.state ?? null,
        filters.offset ?? 0,
        now,
      ],
    )
  ).rows
  return {
    items: rows.slice(0, 50).map((r) => recordOf(r, now.getTime())),
    hasMore: rows.length > 50,
  }
}

/** One schedule with its full, ordered history. */
export async function scheduleDetail(
  db: Queryable,
  id: string,
  options: TempoOptions = {},
) {
  const schedule = await getSchedule(db, id, options)
  return { schedule, history: await scheduleHistory(db, id) }
}

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

function fields(value: unknown, allowed: readonly string[]) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => !allowed.includes(k))
  )
    throw invalid([], "Unexpected schedule fields.")
  return value as Record<string, unknown>
}

function uuid(value: unknown, label: string) {
  if (!isUuid(value)) throw invalid([], `Send a valid ${label}.`)
  return value.toLowerCase()
}

function localTime(b: Record<string, unknown>): LocalTimeInput {
  if (
    typeof b.localDate !== "string" ||
    typeof b.localTime !== "string" ||
    typeof b.timeZone !== "string" ||
    (b.offsetMinutes !== undefined && !Number.isInteger(b.offsetMinutes))
  )
    throw invalid(
      [],
      "Send localDate, localTime, timeZone and optional offsetMinutes.",
    )
  return {
    localDate: b.localDate,
    localTime: b.localTime,
    timeZone: b.timeZone,
    ...(b.offsetMinutes === undefined
      ? {}
      : { offsetMinutes: b.offsetMinutes as number }),
  }
}

const TIME_FIELDS = ["localDate", "localTime", "timeZone", "offsetMinutes"]

export interface CreateScheduleInput extends LocalTimeInput {
  requestId: string
  /** Ownership is checked: the video must belong to exactly this ticket and product. */
  ticketId: string
  productId: string
  deliverableId: string
  /** The approval the owner saw. A different current decision is a 409. */
  expectedDecisionId: string
  platform: TicketPlatform
  priority: TicketPriority
}

export function createInput(value: unknown): CreateScheduleInput {
  const b = fields(value, [
    "requestId",
    "ticketId",
    "productId",
    "deliverableId",
    "expectedDecisionId",
    "platform",
    "priority",
    ...TIME_FIELDS,
  ])
  if (!TICKET_PLATFORMS.includes(b.platform as TicketPlatform))
    throw invalid([], "Choose a publishing platform.")
  const priority = b.priority ?? "normal"
  if (!TICKET_PRIORITIES.includes(priority as TicketPriority))
    throw invalid([], "Choose low, normal or high priority.")
  return {
    requestId: uuid(b.requestId, "request ID"),
    ticketId: uuid(b.ticketId, "ticket ID"),
    productId: uuid(b.productId, "product ID"),
    deliverableId: uuid(b.deliverableId, "video ID"),
    expectedDecisionId: uuid(b.expectedDecisionId, "approval decision ID"),
    platform: b.platform as TicketPlatform,
    priority: priority as TicketPriority,
    ...localTime(b),
  }
}

export interface ChangeInput {
  requestId: string
  expectedRevision: number
}

function changeBase(b: Record<string, unknown>): ChangeInput {
  if (
    !Number.isSafeInteger(b.expectedRevision) ||
    (b.expectedRevision as number) < 1
  )
    throw invalid([], "Send the schedule revision you are changing.")
  return {
    requestId: uuid(b.requestId, "request ID"),
    expectedRevision: b.expectedRevision as number,
  }
}

export function rescheduleInput(value: unknown) {
  const b = fields(value, [
    "requestId",
    "expectedRevision",
    "priority",
    ...TIME_FIELDS,
  ])
  if (
    b.priority !== undefined &&
    !TICKET_PRIORITIES.includes(b.priority as TicketPriority)
  )
    throw invalid([], "Choose low, normal or high priority.")
  return {
    ...changeBase(b),
    ...localTime(b),
    ...(b.priority === undefined
      ? {}
      : { priority: b.priority as TicketPriority }),
  }
}

export function cancelInput(value: unknown) {
  const b = fields(value, ["requestId", "expectedRevision", "reason"])
  if (
    typeof b.reason !== "string" ||
    !b.reason.trim() ||
    b.reason.length > TEMPO_LIMITS.cancelReason ||
    b.reason.includes("\0")
  )
    throw invalid(
      [],
      `Give a reason of at most ${TEMPO_LIMITS.cancelReason} characters.`,
    )
  return { ...changeBase(b), reason: b.reason }
}

export function reconfirmInput(value: unknown) {
  const b = fields(value, [
    "requestId",
    "expectedRevision",
    "expectedDecisionId",
    ...TIME_FIELDS,
  ])
  const hasTime = TIME_FIELDS.some((k) => b[k] !== undefined)
  return {
    ...changeBase(b),
    expectedDecisionId: uuid(b.expectedDecisionId, "approval decision ID"),
    ...(hasTime ? { time: localTime(b) } : {}),
  }
}

// ---------------------------------------------------------------------------
// Shared transaction steps
// ---------------------------------------------------------------------------

type Op = "create" | "reschedule" | "cancel" | "reconfirm"

/** Steps 1: idempotency. Returns the original outcome for an identical replay. */
async function replay(
  c: Client,
  op: Op,
  target: string | null,
  input: { requestId: string },
  now: number,
) {
  await advisory(c, `tempo-request:${input.requestId}`)
  const hash = sha256(canonicalJson({ op, target, input }))
  const prior = (
    await c.query("SELECT * FROM tempo_schedule_events WHERE request_id = $1", [
      input.requestId,
    ])
  ).rows[0]
  if (!prior) return { hash, result: null }
  if (prior.request_hash !== hash)
    conflict(
      "request-reused",
      "This request ID was already used for a different scheduling request.",
    )
  const row = (
    await c.query("SELECT * FROM tempo_schedules WHERE id = $1", [
      prior.schedule_id,
    ])
  ).rows[0]
  return {
    hash,
    result: {
      schedule: recordOf(row, now),
      event: eventOf(prior),
      replayed: true,
    },
  }
}

/** Steps 2–4, then live eligibility (never a saved receipt). */
export async function lockAndCheck(
  c: Client,
  deliverableId: string,
  dataRoot: string,
) {
  const d = (
    await c.query(
      "SELECT ticket_id, product_id FROM pixel_deliverables WHERE id = $1",
      [deliverableId],
    )
  ).rows[0]
  if (!d) throw notFound("This video version does not exist.")
  await c.query("SELECT id FROM affiliate_tickets WHERE id = $1 FOR UPDATE", [
    d.ticket_id,
  ])
  await advisory(c, `pixel-deliverable:${d.product_id}`)
  await advisory(c, `vera-review:${deliverableId}`)
  return approvalEligibility(c, deliverableId, dataRoot)
}

type Live = Awaited<ReturnType<typeof approvalEligibility>>

function requireEligible(live: Live, expectedDecisionId: string) {
  if (!live.eligibility.eligible || !live.decision || !live.review)
    conflict(
      "not-eligible",
      `This video isn't eligible for scheduling: ${
        live.eligibility.requiredOwnerActions.join(" ") ||
        "it needs a current human approval."
      }`,
    )
  if (live.decision!.id !== expectedDecisionId)
    conflict(
      "approval-changed",
      "The approval changed since this page loaded. Review the current approval first.",
    )
  return { decision: live.decision!, review: live.review! }
}

/** Steps 5–6: resolve the time, check rules, lock the owner-zone day(s). */
async function placeAndLock(
  c: Client,
  time: LocalTimeInput,
  now: number,
  extraDays: string[] = [],
) {
  const settings = await sharedSettings(c)
  const chosen = chooseInstant(time)
  if (!chosen.ok) throw invalid([], chosen.message)
  const placed = placeInstant(chosen.value.instant, settings, now)
  if (!placed.ok) throw invalid([], placed.message)
  for (const day of [...new Set([placed.value.quotaDate, ...extraDays])].sort())
    await advisory(c, `tempo-day:${day}`)
  return { settings, chosen: chosen.value, quotaDate: placed.value.quotaDate }
}

async function checkQuota(
  c: Client,
  settings: TempoSettings,
  quotaDate: string,
  platform: TicketPlatform,
  excludeId: string | null,
) {
  const used = (
    await c.query(
      `SELECT count(*)::int AS total, count(*) FILTER (WHERE platform = $2)::int AS platform
         FROM tempo_schedules WHERE status = 'scheduled' AND quota_date = $1 AND ($3::uuid IS NULL OR id <> $3)`,
      [quotaDate, platform, excludeId],
    )
  ).rows[0]
  const problem = quotaProblem(settings, platform, used)
  if (problem) conflict("day-full", `${problem} Choose another day.`)
}

async function event(
  c: Client,
  scheduleId: string,
  revision: number,
  kind: ScheduleEvent["kind"],
  details: Record<string, unknown>,
  request: { id: string; hash: string } | null,
  reason: InvalidationReason | null = null,
) {
  return eventOf(
    (
      await c.query(
        `INSERT INTO tempo_schedule_events (schedule_id, revision, kind, reason, details, request_id, request_hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
        [
          scheduleId,
          revision,
          kind,
          reason,
          details,
          request?.id ?? null,
          request?.hash ?? null,
        ],
      )
    ).rows[0],
  )
}

const timeDetails = (
  chosen: {
    instant: number
    offsetMinutes: number
    timeZone: string
    localDate: string
    localTime: string
  },
  quotaDate: string,
) => ({
  scheduledAt: new Date(chosen.instant).toISOString(),
  timeZone: chosen.timeZone,
  localDate: chosen.localDate,
  localTime: chosen.localTime,
  offsetMinutes: chosen.offsetMinutes,
  quotaDate,
})

async function lockRow(c: Client, id: string) {
  const row = (
    await c.query("SELECT * FROM tempo_schedules WHERE id = $1 FOR UPDATE", [
      id,
    ])
  ).rows[0]
  if (!row) throw notFound("That schedule doesn't exist.")
  return row
}

function requireRevision(row: Record<string, unknown>, expected: number) {
  if (row.revision !== expected)
    conflict(
      "stale-schedule",
      "This schedule changed since this page loaded. Reload its history first.",
    )
}

function requireActive(row: Record<string, unknown>) {
  if (row.status !== "scheduled")
    conflict(
      "schedule-closed",
      `This schedule is ${row.status} and can't change.`,
    )
}

const PIN_COLUMNS = `decision_id = $2, review_id = $3, review_version = $4, review_checksum = $5`

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

/**
 * Schedules one exact approved video. An older video of the same product
 * that is still scheduled is superseded (its slot is released) in the same
 * transaction.
 */
export async function createSchedule(
  pool: pg.Pool,
  input: CreateScheduleInput,
  dataRoot: string,
  options: TempoOptions = {},
) {
  const now = (options.now ?? (() => new Date()))().getTime()
  return transaction(pool, async (c) => {
    const { hash, result } = await replay(c, "create", null, input, now)
    if (result) return result
    const live = await lockAndCheck(c, input.deliverableId, dataRoot)
    if (
      live.candidate.ticketId !== input.ticketId ||
      live.candidate.productId !== input.productId
    )
      throw notFound("This video isn't part of that ticket and product.")
    const { decision, review } = requireEligible(live, input.expectedDecisionId)
    const approvedPlatform = live.candidate.snapshot.ticket.platform
    if (input.platform !== approvedPlatform)
      throw invalid(
        [],
        `This video was produced and approved for ${approvedPlatform}. Schedule it for that platform.`,
      )
    const { settings, chosen, quotaDate } = await placeAndLock(c, input, now)
    const active = (
      await c.query(
        "SELECT * FROM tempo_schedules WHERE product_id = $1 AND status = 'scheduled' FOR UPDATE",
        [live.candidate.productId],
      )
    ).rows[0]
    if (active?.deliverable_id === input.deliverableId)
      conflict(
        "already-scheduled",
        "This video already has an active schedule. Reschedule or cancel it instead.",
      )
    const id = (await c.query("SELECT gen_random_uuid() AS id")).rows[0]
      .id as string
    if (active) {
      const old = (
        await c.query(
          `UPDATE tempo_schedules SET status = 'superseded', superseded_at = clock_timestamp(), superseded_by = $2,
                  revision = revision + 1 WHERE id = $1 RETURNING revision`,
          [active.id, id],
        )
      ).rows[0]
      await event(
        c,
        active.id,
        old.revision,
        "superseded",
        { by: id, deliverableId: input.deliverableId },
        null,
      )
    }
    await checkQuota(c, settings, quotaDate, input.platform, null)
    const row = (
      await c.query(
        `INSERT INTO tempo_schedules (id, ticket_id, product_id, deliverable_id, deliverable_version, deliverable_sha256,
           review_id, review_version, review_checksum, decision_id, platform, scheduled_at, time_zone, local_date,
           local_time, utc_offset_minutes, owner_time_zone, quota_date, priority)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) RETURNING *`,
        [
          id,
          live.candidate.ticketId,
          live.candidate.productId,
          input.deliverableId,
          live.candidate.version,
          decision.deliverable_sha256,
          review.id,
          review.version,
          review.checksum,
          decision.id,
          input.platform,
          new Date(chosen.instant),
          chosen.timeZone,
          chosen.localDate,
          chosen.localTime,
          chosen.offsetMinutes,
          settings.ownerTimeZone,
          quotaDate,
          input.priority,
        ],
      )
    ).rows[0]
    const created = await event(
      c,
      id,
      1,
      "created",
      {
        ...timeDetails(chosen, quotaDate),
        platform: input.platform,
        priority: input.priority,
        decisionId: decision.id,
        reviewId: review.id,
      },
      { id: input.requestId, hash },
    )
    options.beforeCommit?.()
    return { schedule: recordOf(row, now), event: created, replayed: false }
  })
}

async function scheduleTarget(c: Client, id: string) {
  if (!isUuid(id)) throw notFound("That schedule doesn't exist.")
  const row = (
    await c.query("SELECT * FROM tempo_schedules WHERE id = $1", [id])
  ).rows[0]
  if (!row) throw notFound("That schedule doesn't exist.")
  return row
}

/** Moves an active, valid schedule to a new time. Live eligibility and quota are rechecked. */
export async function rescheduleSchedule(
  pool: pg.Pool,
  id: string,
  input: ReturnType<typeof rescheduleInput>,
  dataRoot: string,
  options: TempoOptions = {},
) {
  const now = (options.now ?? (() => new Date()))().getTime()
  return transaction(pool, async (c) => {
    const { hash, result } = await replay(c, "reschedule", id, input, now)
    if (result) return result
    const target = await scheduleTarget(c, id)
    const live = await lockAndCheck(c, target.deliverable_id, dataRoot)
    const { settings, chosen, quotaDate } = await placeAndLock(c, input, now, [
      dateText(target.quota_date),
    ])
    const row = await lockRow(c, id)
    requireRevision(row, input.expectedRevision)
    requireActive(row)
    if (row.invalidated_at)
      conflict(
        "needs-reconfirmation",
        "Reconfirm this schedule before rescheduling it.",
      )
    const { decision, review } = requireEligible(live, row.decision_id)
    if (review.id !== row.review_id || review.checksum !== row.review_checksum)
      conflict(
        "approval-changed",
        "The pinned review is no longer current. Reconfirm the schedule.",
      )
    if (settings.ownerTimeZone !== row.owner_time_zone)
      conflict(
        "zone-changed",
        "The owner time zone changed. Cancel and schedule again.",
      )
    await checkQuota(c, settings, quotaDate, row.platform, id)
    const priority = input.priority ?? row.priority
    const updated = (
      await c.query(
        `UPDATE tempo_schedules SET scheduled_at = $2, time_zone = $3, local_date = $4, local_time = $5,
                utc_offset_minutes = $6, quota_date = $7, priority = $8, revision = revision + 1
          WHERE id = $1 RETURNING *`,
        [
          id,
          new Date(chosen.instant),
          chosen.timeZone,
          chosen.localDate,
          chosen.localTime,
          chosen.offsetMinutes,
          quotaDate,
          priority,
        ],
      )
    ).rows[0]
    const ev = await event(
      c,
      id,
      updated.revision,
      "rescheduled",
      {
        from: {
          scheduledAt: (row.scheduled_at as Date).toISOString(),
          quotaDate: dateText(row.quota_date),
        },
        to: timeDetails(chosen, quotaDate),
        priority,
        decisionId: decision.id,
      },
      { id: input.requestId, hash },
    )
    options.beforeCommit?.()
    return { schedule: recordOf(updated, now), event: ev, replayed: false }
  })
}

/** Cancels an active schedule (valid or invalidated), releasing its slot. */
export async function cancelSchedule(
  pool: pg.Pool,
  id: string,
  input: ReturnType<typeof cancelInput>,
  options: TempoOptions = {},
) {
  const now = (options.now ?? (() => new Date()))().getTime()
  return transaction(pool, async (c) => {
    const { hash, result } = await replay(c, "cancel", id, input, now)
    if (result) return result
    const target = await scheduleTarget(c, id)
    await c.query("SELECT id FROM affiliate_tickets WHERE id = $1 FOR UPDATE", [
      target.ticket_id,
    ])
    const row = await lockRow(c, id)
    requireRevision(row, input.expectedRevision)
    requireActive(row)
    const updated = (
      await c.query(
        `UPDATE tempo_schedules SET status = 'cancelled', cancelled_at = clock_timestamp(), cancel_reason = $2,
                revision = revision + 1 WHERE id = $1 RETURNING *`,
        [id, input.reason],
      )
    ).rows[0]
    const ev = await event(
      c,
      id,
      updated.revision,
      "cancelled",
      { reason: input.reason },
      { id: input.requestId, hash },
    )
    options.beforeCommit?.()
    return { schedule: recordOf(updated, now), event: ev, replayed: false }
  })
}

/**
 * The owner's explicit reconfirmation of an invalidated schedule: live
 * eligibility must pass now, the pins are refreshed to the current approval
 * of the SAME video, and the quota is rechecked. The invalidation stays in
 * history.
 */
export async function reconfirmSchedule(
  pool: pg.Pool,
  id: string,
  input: ReturnType<typeof reconfirmInput>,
  dataRoot: string,
  options: TempoOptions = {},
) {
  const now = (options.now ?? (() => new Date()))().getTime()
  return transaction(pool, async (c) => {
    const { hash, result } = await replay(c, "reconfirm", id, input, now)
    if (result) return result
    const target = await scheduleTarget(c, id)
    const live = await lockAndCheck(c, target.deliverable_id, dataRoot)
    const time: LocalTimeInput = input.time ?? {
      localDate: dateText(target.local_date),
      localTime: (target.local_time as string).slice(0, 5),
      timeZone: target.time_zone,
      offsetMinutes: target.utc_offset_minutes,
    }
    const { settings, chosen, quotaDate } = await placeAndLock(c, time, now, [
      dateText(target.quota_date),
    ])
    const row = await lockRow(c, id)
    requireRevision(row, input.expectedRevision)
    requireActive(row)
    if (!row.invalidated_at)
      conflict("not-invalidated", "This schedule doesn't need reconfirmation.")
    const { decision, review } = requireEligible(live, input.expectedDecisionId)
    if (settings.ownerTimeZone !== row.owner_time_zone)
      conflict(
        "zone-changed",
        "The owner time zone changed. Cancel and schedule again.",
      )
    await checkQuota(c, settings, quotaDate, row.platform, id)
    const updated = (
      await c.query(
        `UPDATE tempo_schedules SET ${PIN_COLUMNS}, invalidated_at = NULL, invalidation_reason = NULL,
                scheduled_at = $6, time_zone = $7, local_date = $8, local_time = $9, utc_offset_minutes = $10,
                quota_date = $11, revision = revision + 1
          WHERE id = $1 RETURNING *`,
        [
          id,
          decision.id,
          review.id,
          review.version,
          review.checksum,
          new Date(chosen.instant),
          chosen.timeZone,
          chosen.localDate,
          chosen.localTime,
          chosen.offsetMinutes,
          quotaDate,
        ],
      )
    ).rows[0]
    const ev = await event(
      c,
      id,
      updated.revision,
      "reconfirmed",
      {
        previousInvalidation: {
          reason: row.invalidation_reason,
          at: (row.invalidated_at as Date).toISOString(),
        },
        previousPins: { decisionId: row.decision_id, reviewId: row.review_id },
        decisionId: decision.id,
        reviewId: review.id,
        to: timeDetails(chosen, quotaDate),
      },
      { id: input.requestId, hash },
    )
    options.beforeCommit?.()
    return { schedule: recordOf(updated, now), event: ev, replayed: false }
  })
}

/**
 * The verified state of one schedule, with live eligibility (which rehashes
 * the MP4). A failed check, or pins that no longer match the current
 * approval, persistently invalidates the schedule. Call it at due time and
 * before any future Relay handoff: Due never means Published.
 */
export async function evaluateSchedule(
  pool: pg.Pool,
  id: string,
  dataRoot: string,
  options: TempoOptions = {},
): Promise<{
  schedule: ScheduleRecord
  state: ScheduleState
  reasons: string[]
  invalidatedNow: boolean
}> {
  const now = (options.now ?? (() => new Date()))().getTime()
  return transaction(pool, async (c) => {
    const target = await scheduleTarget(c, id)
    if (target.status !== "scheduled" || target.invalidated_at) {
      const schedule = recordOf(target, now)
      return {
        schedule,
        state: schedule.state,
        reasons: [],
        invalidatedNow: false,
      }
    }
    const live = await lockAndCheck(c, target.deliverable_id, dataRoot)
    const row = await lockRow(c, id)
    if (row.status !== "scheduled" || row.invalidated_at) {
      const schedule = recordOf(row, now)
      return {
        schedule,
        state: schedule.state,
        reasons: [],
        invalidatedNow: false,
      }
    }
    const reasons = [...live.eligibility.reasons] as string[]
    if (!live.eligibility.eligible && reasons.length === 0)
      reasons.push("approval")
    if (
      live.eligibility.eligible &&
      (live.decision?.id !== row.decision_id ||
        live.review?.id !== row.review_id ||
        live.review?.checksum !== row.review_checksum ||
        live.decision?.deliverable_sha256 !== row.deliverable_sha256)
    )
      reasons.push("pins")
    if (reasons.length === 0) {
      const schedule = recordOf(row, now)
      return { schedule, state: schedule.state, reasons, invalidatedNow: false }
    }
    const updated = (
      await c.query(
        `UPDATE tempo_schedules SET invalidated_at = clock_timestamp(), invalidation_reason = 'eligibility_failed',
                revision = revision + 1 WHERE id = $1 RETURNING *`,
        [id],
      )
    ).rows[0]
    await event(
      c,
      id,
      updated.revision,
      "invalidated",
      { source: "evaluate", reasons },
      null,
      "eligibility_failed",
    )
    options.beforeCommit?.()
    const schedule = recordOf(updated, now)
    return { schedule, state: schedule.state, reasons, invalidatedNow: true }
  })
}

// ---------------------------------------------------------------------------
// Preview (read-only) and bulk (independent per item)
// ---------------------------------------------------------------------------

export interface PreviewInput {
  deliverableId?: string
  ticketId?: string
  productId?: string
  platform?: TicketPlatform
  time?: LocalTimeInput
  /** Ignore this schedule's own slot (previewing a reschedule). */
  excludeScheduleId?: string
  count: number
}

export function previewInput(value: unknown): PreviewInput {
  const b = fields(value, [
    "deliverableId",
    "ticketId",
    "productId",
    "platform",
    "excludeScheduleId",
    "count",
    ...TIME_FIELDS,
  ])
  const video = [b.deliverableId, b.ticketId, b.productId]
  if (video.some((v) => v !== undefined) && video.some((v) => v === undefined))
    throw invalid([], "Send deliverableId, ticketId and productId together.")
  if (
    b.deliverableId === undefined &&
    !TICKET_PLATFORMS.includes(b.platform as TicketPlatform)
  )
    throw invalid([], "Choose a video or a publishing platform.")
  if (
    b.platform !== undefined &&
    !TICKET_PLATFORMS.includes(b.platform as TicketPlatform)
  )
    throw invalid([], "Choose a publishing platform.")
  const count = b.count ?? 5
  if (
    !Number.isInteger(count) ||
    (count as number) < 0 ||
    (count as number) > 20
  )
    throw invalid([], "Ask for 0 to 20 suggestions.")
  const hasTime = TIME_FIELDS.some((k) => b[k] !== undefined)
  return {
    ...(b.deliverableId === undefined
      ? {}
      : {
          deliverableId: uuid(b.deliverableId, "video ID"),
          ticketId: uuid(b.ticketId, "ticket ID"),
          productId: uuid(b.productId, "product ID"),
        }),
    ...(b.platform === undefined
      ? {}
      : { platform: b.platform as TicketPlatform }),
    ...(b.excludeScheduleId === undefined
      ? {}
      : { excludeScheduleId: uuid(b.excludeScheduleId, "schedule ID") }),
    ...(hasTime ? { time: localTime(b) } : {}),
    count: count as number,
  }
}

/** A transaction PostgreSQL itself refuses to write in. */
async function readOnly<T>(pool: pg.Pool, work: (c: Client) => Promise<T>) {
  const c = await pool.connect()
  try {
    await c.query("BEGIN READ ONLY")
    const result = await work(c)
    await c.query("COMMIT")
    return result
  } catch (error) {
    await c.query("ROLLBACK").catch(() => {})
    throw error
  } finally {
    c.release()
  }
}

const SCAN_DAYS = 60

/**
 * Checks a proposed time and suggests open slots without writing anything
 * and without taking scheduling locks. Advisory: creating, rescheduling or
 * reconfirming rechecks eligibility, windows and quotas under locks.
 */
export async function previewSchedule(
  pool: pg.Pool,
  input: PreviewInput,
  dataRoot: string,
  options: TempoOptions = {},
) {
  const now = (options.now ?? (() => new Date()))().getTime()
  return readOnly(pool, async (c) => {
    const row = (await c.query("SELECT * FROM tempo_settings WHERE id = 1"))
      .rows[0]
    if (!row)
      conflict(
        "tempo-unconfigured",
        "Choose the owner time zone and daily limit in Tempo settings first.",
      )
    const settings = settingsOf(row)
    let platform = input.platform
    let eligibility = null
    if (input.deliverableId) {
      const live = await approvalEligibility(c, input.deliverableId, dataRoot)
      if (
        live.candidate.ticketId !== input.ticketId ||
        live.candidate.productId !== input.productId
      )
        throw notFound("This video isn't part of that ticket and product.")
      const approvedPlatform = live.candidate.snapshot.ticket
        .platform as TicketPlatform
      if (platform && platform !== approvedPlatform)
        throw invalid(
          [],
          `This video was produced and approved for ${approvedPlatform}.`,
        )
      platform = approvedPlatform
      const active = (
        await c.query(
          "SELECT id FROM tempo_schedules WHERE deliverable_id = $1 AND status = 'scheduled'",
          [input.deliverableId],
        )
      ).rows[0]
      eligibility = {
        eligible: live.eligibility.eligible,
        reasons: live.eligibility.reasons,
        requiredOwnerActions: live.eligibility.requiredOwnerActions,
        decisionId: live.eligibility.eligible ? live.decision!.id : null,
        reviewId: live.eligibility.eligible ? live.review!.id : null,
        activeScheduleId: (active?.id as string) ?? null,
      }
    }
    const first = new Date(now).toISOString().slice(0, 10)
    const usageRows = (
      await c.query(
        `SELECT quota_date, platform, count(*)::int AS n FROM tempo_schedules
          WHERE status = 'scheduled' AND quota_date BETWEEN ($1::date - 1) AND ($1::date + $2::int + 1)
            AND ($3::uuid IS NULL OR id <> $3)
          GROUP BY quota_date, platform`,
        [first, SCAN_DAYS, input.excludeScheduleId ?? null],
      )
    ).rows
    const usage = new Map<string, DayUsage>()
    for (const u of usageRows) {
      const day = dateText(u.quota_date)
      const entry = usage.get(day) ?? { total: 0, platforms: {} }
      entry.total += u.n
      entry.platforms[u.platform as TicketPlatform] = u.n
      usage.set(day, entry)
    }
    let requested = null
    let after = now
    let preferredTime: string | undefined
    if (input.time) {
      const r = resolveLocalTime(
        input.time.localDate,
        input.time.localTime,
        input.time.timeZone,
      )
      const chosen = chooseInstant(input.time)
      if (!chosen.ok)
        requested = {
          ok: false,
          problem: chosen.message,
          candidates:
            r.kind === "ambiguous"
              ? r.candidates.map((x) => ({
                  scheduledAt: new Date(x.instant).toISOString(),
                  offsetMinutes: x.offsetMinutes,
                }))
              : [],
        }
      else {
        const placed = placeInstant(chosen.value.instant, settings, now)
        const day = placed.ok ? placed.value.quotaDate : null
        const used = day
          ? (usage.get(day) ?? { total: 0, platforms: {} })
          : null
        const problem = !placed.ok
          ? placed.message
          : quotaProblem(settings, platform!, {
              total: used!.total,
              platform: used!.platforms[platform!] ?? 0,
            })
        requested = {
          ok: problem === null,
          problem,
          scheduledAt: new Date(chosen.value.instant).toISOString(),
          offsetMinutes: chosen.value.offsetMinutes,
          quotaDate: day,
          candidates: [],
        }
        after = Math.max(now, chosen.value.instant - 60_000)
        preferredTime = localTimeOf(
          chosen.value.instant,
          settings.ownerTimeZone,
        )
      }
    }
    const suggestions = suggestSlots({
      settings,
      platform: platform!,
      usage,
      after,
      now,
      preferredTime,
      count: input.count,
      scanDays: SCAN_DAYS,
    })
    return {
      readOnly: true as const,
      settings,
      platform: platform!,
      eligibility,
      requested,
      suggestions,
    }
  })
}

export function bulkInput(value: unknown) {
  const { items } = fields(value, ["items"])
  if (!Array.isArray(items) || items.length < 1 || items.length > 10)
    throw invalid([], "Schedule between one and ten videos at a time.")
  const parsed = items.map(createInput)
  if (
    new Set(parsed.map((i) => i.deliverableId)).size !== parsed.length ||
    new Set(parsed.map((i) => i.requestId)).size !== parsed.length
  )
    throw invalid([], "Each video and request ID must be unique in a batch.")
  return parsed
}

/**
 * Bulk scheduling with independently reported outcomes: each item is its own
 * createSchedule transaction (all locks and checks apply), run one at a time
 * in ticket, then video, order. Not atomic: an item that fails leaves the
 * others committed. Replaying the batch replays each item.
 */
export async function bulkCreateSchedules(
  pool: pg.Pool,
  items: readonly CreateScheduleInput[],
  dataRoot: string,
  options: TempoOptions = {},
) {
  const ordered = [...items].sort((a, b) =>
    a.ticketId === b.ticketId
      ? a.deliverableId.localeCompare(b.deliverableId)
      : a.ticketId.localeCompare(b.ticketId),
  )
  const results = []
  for (const item of ordered) {
    try {
      results.push({
        deliverableId: item.deliverableId,
        ok: true as const,
        ...(await createSchedule(pool, item, dataRoot, options)),
      })
    } catch (error) {
      const response = errorResponse(error)
      const body = (await response.json()) as { error: string; message: string }
      results.push({
        deliverableId: item.deliverableId,
        ok: false as const,
        status: response.status,
        code: body.error,
        message: body.message,
      })
    }
  }
  return results
}

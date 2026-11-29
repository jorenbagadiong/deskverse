/**
 * Tempo scheduling contract (DV-007A Phase A), shared by the browser and the
 * server. Client-safe: no Node APIs, no database or file-system details.
 *
 * A schedule reserves a future publishing slot for one exact, human-approved
 * Pixel video. Scheduled never means Published: Tempo has no publishing
 * integration, and a schedule reaching its time only becomes "Due".
 */

import type { TicketPlatform, TicketPriority } from "@/lib/tickets/types"

export const TEMPO_CONTRACT = "tempo-schedule/1"

/** Stored lifecycle. "superseded" and "cancelled" are terminal and immutable. */
export const SCHEDULE_STATUSES = [
  "scheduled",
  "cancelled",
  "superseded",
] as const
export type ScheduleStatus = (typeof SCHEDULE_STATUSES)[number]

/** What the owner sees: derived from the stored row and the current time. */
export const SCHEDULE_STATES = [
  "scheduled",
  "due",
  "needs_attention",
  "cancelled",
  "superseded",
] as const
export type ScheduleState = (typeof SCHEDULE_STATES)[number]

export const SCHEDULE_STATE_LABEL: Record<ScheduleState, string> = {
  scheduled: "Scheduled — Not Published",
  due: "Due — Awaiting Relay",
  needs_attention: "Needs Attention — Reconfirm or Cancel",
  cancelled: "Cancelled",
  superseded: "Superseded by a Newer Video",
}

/**
 * Why a schedule was invalidated. Once set, an invalidation persists until
 * the owner explicitly reconfirms the schedule against live eligibility:
 * reverting the edit that caused it does not reactivate the schedule.
 */
export const INVALIDATION_REASONS = [
  "approval_changed",
  "new_pixel_version",
  "new_vera_review",
  "ticket_archived",
  "ticket_inputs_changed",
  "product_inputs_changed",
  "product_removed",
  "product_references_changed",
  "product_media_changed",
  "eligibility_failed",
  "preferences_changed",
] as const
export type InvalidationReason = (typeof INVALIDATION_REASONS)[number]

export const INVALIDATION_LABEL: Record<InvalidationReason, string> = {
  approval_changed:
    "A newer approval decision (withdrawal, rejection or re-approval) replaced the pinned approval.",
  new_pixel_version: "Pixel produced a newer video version for this product.",
  new_vera_review: "Vera recorded a newer assessment for this video.",
  ticket_archived: "The ticket was archived.",
  ticket_inputs_changed:
    "Ticket inputs used by the approved video changed (title, platform, priority, instructions or publishing preferences).",
  product_inputs_changed: "The product's inputs or position changed.",
  product_removed: "The product was removed from the ticket.",
  product_references_changed: "The product's research references changed.",
  product_media_changed: "The product's media records changed.",
  eligibility_failed:
    "A live approval check failed (for example, the MP4 was missing or its checksum differed).",
  preferences_changed:
    "Tempo preferences changed (publishing windows or daily limits), and this schedule no longer fits them.",
}

export const SCHEDULE_EVENT_KINDS = [
  "created",
  "rescheduled",
  "cancelled",
  "superseded",
  "invalidated",
  "reconfirmed",
] as const
export type ScheduleEventKind = (typeof SCHEDULE_EVENT_KINDS)[number]

/** Monday-first is a display choice; storage uses 0 = Sunday … 6 = Saturday. */
export interface PublishingWindow {
  days: number[]
  /** "HH:MM", inclusive, in the owner time zone. */
  start: string
  /** "HH:MM" or "24:00", exclusive, after start (no overnight windows). */
  end: string
}

export const TEMPO_LIMITS = {
  maxDailyLimit: 10,
  maxWindows: 14,
  horizonDays: 366,
  cancelReason: 500,
  timeZone: 64,
} as const

/** Default when the owner hasn't changed it: one video per owner-zone day across all platforms. */
export const DEFAULT_DAILY_LIMIT = 1

export interface TempoSettings {
  /** Canonical owner IANA time zone. Global and per-platform quotas count days in this zone only. */
  ownerTimeZone: string
  dailyLimit: number
  /** Optional per-platform caps, each at most dailyLimit. */
  platformLimits: Partial<Record<TicketPlatform, number>>
  /** Empty means any time of day. */
  windows: PublishingWindow[]
  version: number
  updatedAt: string
}

/** A local wall-clock time as the owner entered it. */
export interface LocalTimeInput {
  /** "YYYY-MM-DD" */
  localDate: string
  /** "HH:MM" */
  localTime: string
  /** IANA zone the time was entered in (display zone; may differ from the owner zone). */
  timeZone: string
  /** Required only when the local time is ambiguous (DST fall-back), to choose one instant. */
  offsetMinutes?: number
}

export interface ScheduleRecord {
  id: string
  ticketId: string
  productId: string
  deliverableId: string
  deliverableVersion: number
  deliverableSha256: string
  reviewId: string
  reviewVersion: number
  reviewChecksum: string
  decisionId: string
  platform: TicketPlatform
  scheduledAt: string
  timeZone: string
  localDate: string
  localTime: string
  utcOffsetMinutes: number
  ownerTimeZone: string
  quotaDate: string
  priority: TicketPriority
  status: ScheduleStatus
  revision: number
  invalidatedAt: string | null
  invalidationReason: InvalidationReason | null
  cancelledAt: string | null
  cancelReason: string | null
  supersededAt: string | null
  supersededBy: string | null
  createdAt: string
  updatedAt: string
  /** Read-only labels on list and detail reads (from the frozen approved snapshot). */
  display?: { productName: string; ticketNumber: number; ticketTitle: string }
  /** Derived from the stored row and the time it was read; see evaluate for a verified state. */
  state: ScheduleState
}

export interface ScheduleEvent {
  id: string
  scheduleId: string
  revision: number
  kind: ScheduleEventKind
  reason: InvalidationReason | null
  details: Record<string, unknown>
  requestId: string | null
  createdAt: string
}

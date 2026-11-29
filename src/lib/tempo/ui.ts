/**
 * Pure helpers for the Tempo scheduling UI (DV-007A Phase C). Client-safe.
 * Nothing here decides eligibility or capacity: the server does.
 */

import { APPROVAL_REASONS, type ApprovalReason } from "@/lib/approvals/policy"
import type { InvalidationReason, ScheduleState } from "@/lib/tempo/types"

/** "YYYY-MM" → weeks (Sunday first) of calendar dates, padded with neighbouring days. */
export function monthGrid(month: string) {
  const [y, m] = month.split("-").map(Number)
  const first = new Date(Date.UTC(y, m - 1, 1))
  const start = new Date(first)
  start.setUTCDate(1 - first.getUTCDay())
  const weeks: { date: string; inMonth: boolean }[][] = []
  const cursor = new Date(start)
  do {
    const week = []
    for (let i = 0; i < 7; i++) {
      week.push({
        date: cursor.toISOString().slice(0, 10),
        inMonth: cursor.getUTCMonth() === m - 1,
      })
      cursor.setUTCDate(cursor.getUTCDate() + 1)
    }
    weeks.push(week)
  } while (cursor.getUTCMonth() === m - 1)
  return weeks
}

export function shiftMonth(month: string, delta: number) {
  const [y, m] = month.split("-").map(Number)
  return new Date(Date.UTC(y, m - 1 + delta, 1)).toISOString().slice(0, 7)
}

export function monthRange(month: string) {
  const [y, m] = month.split("-").map(Number)
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate()
  return {
    from: `${month}-01`,
    to: `${month}-${String(last).padStart(2, "0")}`,
  }
}

export function monthLabel(month: string) {
  const [y, m] = month.split("-").map(Number)
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    month: "long",
    year: "numeric",
  }).format(new Date(Date.UTC(y, m - 1, 1)))
}

/** A schedule instant as wall-clock text in a zone, e.g. "Tue, Jan 5, 2027, 10:00". */
export function formatInZone(iso: string, timeZone: string) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(iso))
}

/**
 * Stable request IDs: the same operation and payload keep one ID across
 * retries (so an uncertain retry can only replay, never duplicate); any
 * change to the payload, or a settled outcome, starts a new ID.
 */
export class RequestIds {
  private key: string | null = null
  private id = ""
  constructor(
    private readonly make: () => string = () => crypto.randomUUID(),
  ) {}
  for(payload: unknown) {
    const key = JSON.stringify(payload)
    if (key !== this.key) {
      this.key = key
      this.id = this.make()
    }
    return this.id
  }
  /** After a definite answer from the server. */
  settle() {
    this.key = null
  }
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly issues: { path: string; message: string }[] = [],
  ) {
    super(message)
  }
  /** No response at all: the request may or may not have been saved. */
  get uncertain() {
    return this.status === 0
  }
}

/** Owner-facing text for a failed request. */
export function errorText(error: unknown) {
  if (!(error instanceof ApiError))
    return "Something went wrong. Reload the page and check the schedule's history."
  if (error.status === 0)
    return "The connection was interrupted, so this change may or may not have been saved. Retrying sends the same request, which can't create a duplicate."
  if (error.status === 403)
    return "Tempo only answers a browser on this computer. Open Deskverse at 127.0.0.1 or localhost."
  if (error.status === 503)
    return (
      error.message || "Local PostgreSQL isn't available. Nothing was saved."
    )
  if (error.status === 404)
    return error.message || "That item no longer exists. Reload the page."
  return error.message
}

export const STATE_TONE: Record<ScheduleState, string> = {
  scheduled: "border-sky-500/40 bg-sky-500/10 text-sky-900 dark:text-sky-100",
  due: "border-amber-500/50 bg-amber-500/15 text-amber-950 dark:text-amber-100",
  needs_attention: "border-destructive/50 bg-destructive/10 text-destructive",
  cancelled: "border-border bg-muted text-muted-foreground line-through",
  superseded: "border-border bg-muted text-muted-foreground",
}

const BLOCKER: Record<ApprovalReason, string> = {
  archived: "Ticket archived",
  superseded: "A newer Pixel version exists",
  inputs_changed: "Product or ticket inputs changed",
  lineage: "Scout, Quill or Pixel records failed verification",
  missing_review: "No Vera review for this version",
  review_integrity: "The Vera report doesn't verify",
  qa_blocked: "Vera findings block approval",
  media_integrity: "MP4 missing or its checksum differs",
  rights: "Commercial media rights missing",
  affiliate: "Affiliate destination invalid",
}

/**
 * Why a video can't be scheduled now, from the live server eligibility
 * response (never from a saved approval receipt).
 */
export function blockers(detail: {
  eligibility: { eligible: boolean; reasons: string[] }
  decision: { kind: string; review_id: string } | null
  review: { id: string } | null
}) {
  if (detail.eligibility.eligible) return []
  const out: { label: string; detail: string }[] =
    detail.eligibility.reasons.map((r) => ({
      label: BLOCKER[r as ApprovalReason] ?? r,
      detail: APPROVAL_REASONS[r as ApprovalReason] ?? "",
    }))
  if (!detail.decision)
    out.push({
      label: "Not approved",
      detail: "Approve this exact video in the Approval Inbox first.",
    })
  else if (detail.decision.kind === "withdrawn")
    out.push({
      label: "Approval withdrawn",
      detail: "Record a new approval in the Approval Inbox.",
    })
  else if (detail.decision.kind !== "approved")
    out.push({
      label: `Decision: ${detail.decision.kind.replace("_", " ")}`,
      detail: "Only an approved video can be scheduled.",
    })
  else if (detail.review && detail.decision.review_id !== detail.review.id)
    out.push({
      label: "New Vera review",
      detail: "Approve the video again against its latest Vera review.",
    })
  return out
}

export const INVALIDATION_HELP: Record<InvalidationReason, string> = {
  approval_changed:
    "Review the current approval decision, then reconfirm or cancel.",
  new_pixel_version:
    "Schedule the newer video instead; this one can only be cancelled or superseded.",
  new_vera_review:
    "Approve the video against its new Vera review, then reconfirm.",
  ticket_archived:
    "Restoring the ticket doesn't reactivate this schedule. Reconfirm or cancel it.",
  ticket_inputs_changed:
    "Reverting the edit doesn't reactivate this schedule. Check the video, then reconfirm or cancel.",
  product_inputs_changed:
    "Reverting the edit doesn't reactivate this schedule. Check the video, then reconfirm or cancel.",
  product_removed:
    "The product no longer exists on its ticket. Cancel this schedule.",
  product_references_changed:
    "Check the video's sources, then reconfirm or cancel.",
  product_media_changed: "Check the video's images, then reconfirm or cancel.",
  eligibility_failed:
    "Fix the reported problem (for example restore the MP4 from a backup), then reconfirm.",
  preferences_changed:
    "Pick a time that fits the current preferences when reconfirming, or cancel.",
}

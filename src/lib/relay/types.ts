/**
 * Relay publishing (DV-007B1): shared, client-safe types.
 *
 * DV-007B1 is mock-first: every channel is a simulated demo channel, no
 * social network is ever contacted, and nothing is ever "published". A
 * simulated result is always labelled "SIMULATED — NOT ACTUALLY PUBLISHED"
 * and can never become a real publication by changing a label or a flag:
 * real channels need a later migration and an explicit connection flow.
 */

import type { TicketPlatform } from "@/lib/tickets/types"

/** Platforms Relay can target (Tempo's "other" has no channel). */
export const RELAY_PLATFORMS = [
  "tiktok",
  "youtube_shorts",
  "instagram_reels",
] as const satisfies readonly TicketPlatform[]
export type RelayPlatform = (typeof RELAY_PLATFORMS)[number]

export const isRelayPlatform = (p: string): p is RelayPlatform =>
  (RELAY_PLATFORMS as readonly string[]).includes(p)

/**
 * How a channel is connected. DV-007B1 knows only "mock"; the database
 * refuses anything else, so a real connection needs a new migration.
 */
export type ConnectionMode = "mock"
export type ConnectionStatus = "not_connected"
export type PublishingMethod = "simulation"
export type ChannelCapability = "package_export" | "simulated_publish"

export interface ChannelAccount {
  /** Synthetic, stable id: always starts with "demo-". */
  id: string
  provider: RelayPlatform
  /** Synthetic account id; never a real platform id or handle. */
  accountId: string
  displayName: string
  connectionMode: ConnectionMode
  connectionStatus: ConnectionStatus
  publishingMethod: PublishingMethod
  capabilities: readonly ChannelCapability[]
}

export const MOCK_ACCOUNT_LABEL = "MOCK ACCOUNT — NOT CONNECTED"
export const SIMULATED_LABEL = "SIMULATED — NOT ACTUALLY PUBLISHED"
/** A simulated package the owner retracted (DV-007B3). */
export const RETRACTED_SIMULATED_LABEL =
  "SIMULATED POST RETRACTED — NOTHING WAS EVER PUBLISHED"
/** A package (never simulated) the owner retracted. */
export const RETRACTED_LABEL = "Retracted — nothing was published"

/** Stored publication status. There is deliberately no "published". */
export const PUBLICATION_STATUSES = [
  "prepared",
  "exported",
  "simulated",
  "needs_attention",
  "retracted",
] as const
export type PublicationStatus = (typeof PUBLICATION_STATUSES)[number]

export const PUBLICATION_STATUS_LABEL: Record<PublicationStatus, string> = {
  prepared: "Package prepared",
  exported: "Exported — Not Published",
  simulated: SIMULATED_LABEL,
  needs_attention: "Needs Attention",
  retracted: RETRACTED_LABEL,
}

/**
 * The label a package's status deserves: a retracted package that had been
 * simulated keeps its simulation reference and reads as a retracted
 * simulation.
 */
export function statusLabel(p: {
  status: PublicationStatus
  simulationRef: string | null
}) {
  return p.status === "retracted" && p.simulationRef
    ? RETRACTED_SIMULATED_LABEL
    : PUBLICATION_STATUS_LABEL[p.status]
}

export const EVENT_KINDS = [
  "prepared",
  "exported",
  "simulated",
  "needs_attention",
  "retracted",
] as const
export type PublicationEventKind = (typeof EVENT_KINDS)[number]

/** Why a package can't be exported or simulated any more (permanent). */
export const ATTENTION_REASONS = [
  "schedule_changed",
  "schedule_invalidated",
  "schedule_cancelled",
  "schedule_superseded",
  "approval_changed",
  "not_eligible",
  "media_mismatch",
  "package_mismatch",
  "package_unrecoverable",
] as const
export type AttentionReason = (typeof ATTENTION_REASONS)[number]

export const ATTENTION_LABEL: Record<AttentionReason, string> = {
  schedule_changed:
    "The schedule was rescheduled or reconfirmed after this package was prepared.",
  schedule_invalidated:
    "The schedule was invalidated (for example the approval was withdrawn).",
  schedule_cancelled: "The schedule was cancelled.",
  schedule_superseded: "A newer video replaced this schedule.",
  approval_changed: "The current human approval is not the one pinned here.",
  not_eligible:
    "The video is no longer eligible (approval, Vera QA, rights or affiliate link).",
  media_mismatch: "The approved MP4 is missing or its checksum differs.",
  package_mismatch:
    "A package file is missing or doesn't match its manifest checksum.",
  package_unrecoverable:
    "The package files are gone and can't be rebuilt byte for byte from what is recorded.",
}

/** Package files, in display order. Nothing else is ever served. */
export const PACKAGE_FILES = [
  "video.mp4",
  "post.txt",
  "manifest.json",
  "manifest.sha256",
] as const
export type PackageFile = (typeof PACKAGE_FILES)[number]

export const isPackageFile = (name: string): name is PackageFile =>
  (PACKAGE_FILES as readonly string[]).includes(name)

export interface PostTextRecord {
  id: string
  deliverableId: string
  platform: RelayPlatform
  version: number
  body: string
  checksum: string
  disclosure: string
  createdAt: string
}

export interface PublicationEvent {
  id: string
  revision: number
  kind: PublicationEventKind
  /**
   * Why: an attention reason code for `needs_attention`, the owner's
   * free-text reason for `retracted`, otherwise null.
   */
  reason: string | null
  simulationRef: string | null
  details: Record<string, unknown>
  requestId: string | null
  createdAt: string
}

/**
 * Things that happen to a package without changing its status or revision
 * (migration 0011): failed simulation attempts and package rebuilds.
 */
export const LOG_KINDS = [
  "simulation_failed",
  "package_rebuilt",
  "package_rebuild_failed",
] as const
export type PublicationLogKind = (typeof LOG_KINDS)[number]

export interface PublicationLogEntry {
  id: string
  kind: PublicationLogKind
  code: string
  message: string
  details: Record<string, unknown>
  requestId: string | null
  createdAt: string
}

export interface PublicationRecord {
  id: string
  scheduleId: string
  scheduleRevision: number
  ticketId: string
  productId: string
  deliverableId: string
  deliverableVersion: number
  deliverableSha256: string
  reviewId: string
  reviewVersion: number
  reviewChecksum: string
  decisionId: string
  platform: RelayPlatform
  scheduledAt: string
  channelId: string
  channelMode: ConnectionMode
  isDemo: boolean
  postTextId: string
  postTextVersion: number
  postTextChecksum: string
  affiliateUrl: string
  packageSha256: string
  packageBytes: number
  status: PublicationStatus
  attentionReason: AttentionReason | null
  simulationRef: string | null
  revision: number
  createdAt: string
  updatedAt: string
  display?: { productName: string; ticketNumber: number; ticketTitle: string }
}

/** Retraction rules (DV-007B3). */
export const RETRACTION_REASON_MAX = 500
/** Statuses a package can be retracted from. Everything else is final. */
export const RETRACTABLE_FROM = [
  "prepared",
  "exported",
  "simulated",
] as const satisfies readonly PublicationStatus[]

/** Why a package can't be retracted, or null when it can. */
export function retractionRefusal(status: PublicationStatus): string | null {
  if ((RETRACTABLE_FROM as readonly string[]).includes(status)) return null
  if (status === "retracted") return "This package was already retracted."
  return "A package that needs attention can't be retracted: prepare a new one after fixing the cause."
}

/**
 * Validates the owner's retraction reason: plain text of 1–500 characters,
 * no control characters and no links.
 */
export function checkRetractionReason(
  raw: unknown,
): { ok: true; reason: string } | { ok: false; problem: string } {
  if (typeof raw !== "string")
    return { ok: false, problem: "Say why you're retracting this package." }
  const reason = raw.replace(/\r\n?/g, "\n").trim()
  if (reason.length === 0)
    return { ok: false, problem: "Say why you're retracting this package." }
  if ([...reason].length > RETRACTION_REASON_MAX)
    return {
      ok: false,
      problem: `Keep the reason to ${RETRACTION_REASON_MAX} characters.`,
    }
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(reason))
    return { ok: false, problem: "Remove control characters from the reason." }
  if (/\b(?:https?:\/\/|www\.)/i.test(reason))
    return {
      ok: false,
      problem: "The reason can't contain links: nothing was ever posted.",
    }
  return { ok: true, reason }
}

/** Synthetic simulation reference: never resembles a platform post id. */
export const SIMULATION_REF =
  /^DEMO-SIM-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** Optional owner notes on a simulated completion (DEMO evidence only). */
export const DEMO_NOTES_MAX = 500

/**
 * Validates owner notes for a simulated completion: plain text, at most
 * 500 characters. Notes are synthetic demo evidence, never proof of a post.
 */
export function checkDemoNotes(
  raw: unknown,
): { ok: true; notes: string } | { ok: false; problem: string } {
  if (raw === undefined || raw === null) return { ok: true, notes: "" }
  if (typeof raw !== "string")
    return { ok: false, problem: "Notes must be text." }
  const notes = raw.replace(/\r\n?/g, "\n").trim()
  if ([...notes].length > DEMO_NOTES_MAX)
    return { ok: false, problem: `Keep notes to ${DEMO_NOTES_MAX} characters.` }
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(notes))
    return { ok: false, problem: "Remove control characters from the notes." }
  if (/\bhttps?:\/\//i.test(notes))
    return {
      ok: false,
      problem: "Demo notes can't contain links: a simulation has no post URL.",
    }
  return { ok: true, notes }
}

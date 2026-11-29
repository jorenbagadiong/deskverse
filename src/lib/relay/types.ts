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

/** Stored publication status. There is deliberately no "published". */
export const PUBLICATION_STATUSES = [
  "prepared",
  "exported",
  "simulated",
  "needs_attention",
] as const
export type PublicationStatus = (typeof PUBLICATION_STATUSES)[number]

export const PUBLICATION_STATUS_LABEL: Record<PublicationStatus, string> = {
  prepared: "Package prepared",
  exported: "Exported — Not Published",
  simulated: SIMULATED_LABEL,
  needs_attention: "Needs Attention",
}

export const EVENT_KINDS = [
  "prepared",
  "exported",
  "simulated",
  "needs_attention",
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
  reason: AttentionReason | null
  simulationRef: string | null
  details: Record<string, unknown>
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

/**
 * The Relay package manifest (DV-007B1), as a pure function of its inputs.
 *
 * Preparing a package and rebuilding one after a restore (DV-007B3) both
 * build the manifest here, so the same inputs always give the same bytes.
 * The manifest holds no random value and no clock reading of its own: the
 * preparation time is an input (`preparedAt`), recorded in the package's
 * `prepared` event so a rebuild can reproduce it exactly. Key order is part
 * of the format: changing it would change every package's checksum, so
 * tests/relay-rebuild.test.ts pins it against a frozen copy of the original
 * construction.
 */
import { LINK_PLACEMENT } from "@/lib/relay/text"
import { MOCK_ACCOUNT_LABEL, type RelayPlatform } from "@/lib/relay/types"

export interface ManifestInput {
  publicationId: string
  /** ISO 8601 (UTC, milliseconds), exactly as written in the manifest. */
  preparedAt: string
  channel: {
    id: string
    provider: string
    displayName: string
    connectionMode: string
  }
  platform: RelayPlatform
  schedule: {
    id: string
    revision: number
    scheduledAt: string
    ownerTimeZone: string
    /** YYYY-MM-DD in the owner's zone. */
    quotaDate: string
  }
  ticket: { id: string; number: number; title: string }
  product: { id: string; name: string }
  deliverable: { id: string; version: number; sha256: string; bytes: number }
  review: { id: string; version: number; checksum: string }
  decisionId: string
  postText: {
    id: string
    version: number
    checksum: string
    disclosure: string
  }
  affiliateUrl: string
}

/** Everything about a manifest that isn't recoverable from pinned rows. */
export interface ManifestRecord {
  preparedAt: string
  ownerTimeZone: string
  quotaDate: string
}

/** `manifestInputs` as stored in a `prepared` event's details, or null. */
export function manifestRecordOf(details: unknown): ManifestRecord | null {
  if (!details || typeof details !== "object") return null
  const m = (details as Record<string, unknown>).manifestInputs
  if (!m || typeof m !== "object") return null
  const r = m as Record<string, unknown>
  if (
    typeof r.preparedAt !== "string" ||
    Number.isNaN(Date.parse(r.preparedAt)) ||
    new Date(r.preparedAt).toISOString() !== r.preparedAt ||
    typeof r.ownerTimeZone !== "string" ||
    typeof r.quotaDate !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(r.quotaDate)
  )
    return null
  return {
    preparedAt: r.preparedAt,
    ownerTimeZone: r.ownerTimeZone,
    quotaDate: r.quotaDate,
  }
}

export function buildManifest(input: ManifestInput): Record<string, unknown> {
  const placement = LINK_PLACEMENT[input.platform]
  return {
    format: "deskverse-relay-package",
    formatVersion: 1,
    demo: true,
    notice: `DEMO package for a simulated channel (${MOCK_ACCOUNT_LABEL}). Preparing or downloading it is not publishing.`,
    publicationId: input.publicationId,
    preparedAt: input.preparedAt,
    channel: {
      id: input.channel.id,
      provider: input.channel.provider,
      displayName: input.channel.displayName,
      connectionMode: input.channel.connectionMode,
    },
    platform: input.platform,
    schedule: {
      id: input.schedule.id,
      revision: input.schedule.revision,
      scheduledAt: input.schedule.scheduledAt,
      ownerTimeZone: input.schedule.ownerTimeZone,
      quotaDate: input.schedule.quotaDate,
    },
    ticket: {
      id: input.ticket.id,
      number: input.ticket.number,
      title: input.ticket.title,
    },
    product: { id: input.product.id, name: input.product.name },
    deliverable: {
      id: input.deliverable.id,
      version: input.deliverable.version,
      sha256: input.deliverable.sha256,
      bytes: input.deliverable.bytes,
    },
    review: {
      id: input.review.id,
      version: input.review.version,
      checksum: input.review.checksum,
    },
    decision: { id: input.decisionId },
    postText: {
      id: input.postText.id,
      version: input.postText.version,
      checksum: input.postText.checksum,
      disclosure: input.postText.disclosure,
    },
    affiliate: {
      url: input.affiliateUrl,
      placement: placement.text,
      placementVerified: placement.verified,
    },
    videoDisclosure:
      "The video shows Pixel's affiliate disclosure on every scene.",
  }
}

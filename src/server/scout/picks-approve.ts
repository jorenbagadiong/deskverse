import { createHash } from "node:crypto"

import {
  NICHE_ANGLE_LABEL,
  PICK_SOURCE_LABEL,
  type PickDecision,
} from "@/lib/scout/picks"
import { validateProductPatch } from "@/lib/tickets/validation"
import type { DeskverseDatabase } from "@/server/db/pool"
import {
  findCandidate,
  loadDecisions,
  saveDecision,
} from "@/server/scout/picks-store"
import { addProduct, createTicket } from "@/server/tickets/repository"

/**
 * Approve or skip a top pick (Higgsfield workflow). Approving creates an
 * Affiliate Ticket with one product, filled from the trend scan plus the
 * owner's affiliate link. It is idempotent: request ids are derived from
 * the pick's key, so approving the same pick twice returns the same
 * ticket. The owner never opens the Tickets page.
 */

export class PickActionError extends Error {}

const requestId = (prefix: string, key: string) =>
  `${prefix}-${createHash("sha256").update(key).digest("hex").slice(0, 40)}`

export type PickAction =
  | { action: "approve"; key: string; affiliateUrl: string }
  | { action: "skip"; key: string }
  | { action: "undo"; key: string }

export function parsePickAction(raw: unknown): PickAction {
  const o = (raw ?? {}) as Record<string, unknown>
  const key = typeof o.key === "string" ? o.key.slice(0, 2_000) : ""
  if (!key) throw new PickActionError("Choose a pick.")
  if (o.action === "skip" || o.action === "undo")
    return { action: o.action, key }
  if (o.action !== "approve")
    throw new PickActionError("Unknown action: use approve, skip or undo.")
  const url = typeof o.affiliateUrl === "string" ? o.affiliateUrl.trim() : ""
  if (!url) throw new PickActionError("Paste your affiliate link first.")
  return { action: "approve", key, affiliateUrl: url }
}

export async function applyPickAction(
  db: DeskverseDatabase,
  root: string,
  input: PickAction,
  now = new Date(),
): Promise<Record<string, PickDecision>> {
  const decisions = await loadDecisions(root)
  const current = decisions[input.key]
  if (input.action === "undo") {
    if (current?.status === "approved")
      throw new PickActionError(
        "This pick already has a ticket, so it can't be undone here.",
      )
    return saveDecision(root, input.key, null)
  }
  if (current?.status === "approved") return decisions
  if (input.action === "skip")
    return saveDecision(root, input.key, {
      status: "skipped",
      decidedAt: now.toISOString(),
    })

  const candidate = await findCandidate(root, input.key)
  if (!candidate)
    throw new PickActionError(
      "That pick isn't in the latest trend scan any more. Reopen Top picks.",
    )
  const reference =
    candidate.url && /^https:\/\//.test(candidate.url)
      ? [{ kind: "listing", url: candidate.url, label: "Product listing" }]
      : []
  const fields = validateProductPatch({
    name: candidate.name,
    affiliateUrl: input.affiliateUrl,
    notes: [
      `From Scout's top picks.`,
      `Price: PHP ${candidate.pricePhp}`,
      `Shop: ${PICK_SOURCE_LABEL[candidate.source]}`,
      `Angle: ${candidate.angle ? NICHE_ANGLE_LABEL[candidate.angle] : "Outside trend"}`,
      candidate.affiliate.ratePercent !== null
        ? `Commission: ${candidate.affiliate.ratePercent}%${candidate.affiliate.commissionXtra ? " (Commission Xtra)" : ""}`
        : null,
    ]
      .filter(Boolean)
      .join("\n"),
    references: reference,
  })
  if (!fields.ok)
    throw new PickActionError(
      fields.issues.find((i) => i.path.startsWith("affiliateUrl"))
        ? "That affiliate link isn't a valid web address."
        : fields.issues[0].message,
    )
  const { ticket } = await createTicket(db, {
    requestId: requestId("pick", input.key),
    title: candidate.name.slice(0, 120),
    description: `Approved from Scout's top picks (${PICK_SOURCE_LABEL[candidate.source]}, PHP ${candidate.pricePhp}).`,
    instructions: "",
    priority: "normal",
    platform: "tiktok",
    publishingPreferences: { schedule: "", notes: "" },
  })
  await addProduct(db, ticket.id, requestId("pickp", input.key), fields.value)
  return saveDecision(root, input.key, {
    status: "approved",
    decidedAt: now.toISOString(),
    ticketId: ticket.id,
    ticketNumber: ticket.displayNumber,
  })
}

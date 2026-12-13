import { createHash } from "node:crypto"

import { LISTING_TEXT_MAX, withListingText } from "@/lib/scout/listing-text"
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
import {
  addProduct,
  createTicket,
  getTicket,
  TicketError,
  updateProduct,
} from "@/server/tickets/repository"

/**
 * Approve or skip a top pick (Higgsfield workflow). Approving creates an
 * Affiliate Ticket with one product, filled from the trend scan plus the
 * owner's affiliate link and, optionally, the product details the owner
 * pasted from the shop listing (Scout reads them when it can't read the
 * shop page itself; see lib/scout/listing-text.ts). It is idempotent:
 * request ids are derived from the pick's key, so approving the same pick
 * twice returns the same ticket. "details" adds or replaces the pasted
 * details on an approved pick, so Scout can try again. The owner never
 * opens the Tickets page.
 */

export class PickActionError extends Error {}

const requestId = (prefix: string, key: string) =>
  `${prefix}-${createHash("sha256").update(key).digest("hex").slice(0, 40)}`

export type PickAction =
  | {
      action: "approve"
      key: string
      affiliateUrl: string
      listingText?: string
    }
  | { action: "details"; key: string; listingText: string }
  | { action: "skip"; key: string }
  | { action: "undo"; key: string }

export function parsePickAction(raw: unknown): PickAction {
  const o = (raw ?? {}) as Record<string, unknown>
  const key = typeof o.key === "string" ? o.key.slice(0, 2_000) : ""
  if (!key) throw new PickActionError("Choose a pick.")
  if (o.action === "skip" || o.action === "undo")
    return { action: o.action, key }
  const listingText =
    typeof o.listingText === "string" ? o.listingText.trim() : ""
  // A little slack over the cap: pasted text is tidied (and cut) later.
  if (listingText.length > LISTING_TEXT_MAX * 2)
    throw new PickActionError(
      `The product details are too long: paste at most ${LISTING_TEXT_MAX.toLocaleString("en-US")} characters (the specifications and the start of the description are enough).`,
    )
  if (o.action === "details") {
    if (!listingText)
      throw new PickActionError("Paste the product details first.")
    return { action: "details", key, listingText }
  }
  if (o.action !== "approve")
    throw new PickActionError(
      "Unknown action: use approve, details, skip or undo.",
    )
  const url = typeof o.affiliateUrl === "string" ? o.affiliateUrl.trim() : ""
  if (!url) throw new PickActionError("Paste your affiliate link first.")
  return { action: "approve", key, affiliateUrl: url, listingText }
}

/** Adds (or replaces) the pasted listing details on an approved pick's product. */
async function addListingDetails(
  db: DeskverseDatabase,
  decision: PickDecision | undefined,
  listingText: string,
) {
  if (decision?.status !== "approved")
    throw new PickActionError("Approve this pick first.")
  const ticket = await getTicket(db, decision.ticketId)
  const product = ticket?.products[0]
  if (!ticket || !product)
    throw new PickActionError("This pick's ticket or product was deleted.")
  const notes = withListingText(product.notes, listingText)
  const fields = validateProductPatch({ notes })
  if (!fields.ok) throw new PickActionError(fields.issues[0].message)
  try {
    await updateProduct(db, ticket.id, product.id, fields.value)
  } catch (error) {
    if (error instanceof TicketError) throw new PickActionError(error.message)
    throw error
  }
}

export async function applyPickAction(
  db: DeskverseDatabase,
  root: string,
  input: PickAction,
  now = new Date(),
): Promise<Record<string, PickDecision>> {
  const decisions = await loadDecisions(root)
  const current = decisions[input.key]
  if (input.action === "details") {
    await addListingDetails(db, current, input.listingText)
    return decisions
  }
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
    candidate.url &&
    /^https:\/\//.test(candidate.url) &&
    !isAffiliateDashboardUrl(candidate.url)
      ? [{ kind: "listing", url: candidate.url, label: "Product listing" }]
      : []
  const fields = validateProductPatch({
    name: candidate.name,
    affiliateUrl: input.affiliateUrl,
    notes: withListingText(
      [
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
      // What the owner pasted, else what the trend scan read from the page.
      input.listingText || candidate.details || "",
    ),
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

/**
 * Pages in the owner's affiliate dashboard (Shopee Affiliate's offer pages)
 * need a sign-in and JavaScript, so Scout can never read them: they aren't
 * kept as a research reference.
 */
export function isAffiliateDashboardUrl(url: string): boolean {
  try {
    return new URL(url).hostname.toLowerCase() === "affiliate.shopee.ph"
  } catch {
    return false
  }
}

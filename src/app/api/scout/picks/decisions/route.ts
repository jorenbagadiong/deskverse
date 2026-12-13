import { jsonError } from "@/server/http/local-api"
import {
  PickActionError,
  applyPickAction,
  parsePickAction,
} from "@/server/scout/picks-approve"
import { pool } from "@/server/orchestrator/http"
import { readScoutConfig } from "@/server/scout/config"
import { advanceApprovedPicks } from "@/server/scout/picks-pipeline"
import {
  database,
  dataRoot,
  handle,
  jsonBody,
  jsonResponse,
} from "@/server/tickets/http"

/**
 * POST /api/scout/picks/decisions { action: "approve", key, affiliateUrl,
 * listingText? } | { action: "details", key, listingText } | { action:
 * "skip" | "undo", key } → { decisions }. Approving creates an Affiliate
 * Ticket for the pick (once), marks it Ready and starts Scout's research;
 * Quill follows when Scout is done. "details" saves the product details
 * pasted from the shop listing on an approved pick, and Scout researches
 * again. Returns { decisions, progress }. Local only.
 */
export async function POST(request: Request) {
  return handle(request, async () => {
    try {
      const action = parsePickAction(await jsonBody(request))
      const decisions = await applyPickAction(database(), dataRoot(), action)
      // Approving starts the work at once: Ready, then Scout's research.
      const progress = await advanceApprovedPicks(
        database(),
        pool(),
        dataRoot(),
        { researchAvailable: readScoutConfig().retrieval },
      )
      return jsonResponse({ decisions, progress })
    } catch (error) {
      if (error instanceof PickActionError)
        return jsonError(422, "invalid-pick", error.message)
      throw error
    }
  })
}

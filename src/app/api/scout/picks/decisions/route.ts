import { jsonError } from "@/server/http/local-api"
import {
  PickActionError,
  applyPickAction,
  parsePickAction,
} from "@/server/scout/picks-approve"
import {
  database,
  dataRoot,
  handle,
  jsonBody,
  jsonResponse,
} from "@/server/tickets/http"

/**
 * POST /api/scout/picks/decisions { action: "approve", key, affiliateUrl }
 * | { action: "skip" | "undo", key } → { decisions }. Approving creates an
 * Affiliate Ticket for the pick (once). Local only.
 */
export async function POST(request: Request) {
  return handle(request, async () => {
    try {
      const action = parsePickAction(await jsonBody(request))
      return jsonResponse({
        decisions: await applyPickAction(database(), dataRoot(), action),
      })
    } catch (error) {
      if (error instanceof PickActionError)
        return jsonError(422, "invalid-pick", error.message)
      throw error
    }
  })
}

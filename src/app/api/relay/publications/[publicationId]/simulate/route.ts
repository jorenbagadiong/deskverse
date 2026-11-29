import { queryFields } from "@/server/approvals/input"
import { pool } from "@/server/orchestrator/http"
import { simulatePublication } from "@/server/relay/store"
import {
  dataRoot,
  handle,
  invalid,
  jsonBody,
  jsonResponse,
} from "@/server/tickets/http"

/**
 * POST /api/relay/publications/:id/simulate { requestId, expectedRevision,
 *   confirmed: true, notes?, demoFailure? } → { publication, event, replayed }.
 * Records an owner-confirmed simulated posting step through the mock
 * adapter: "SIMULATED — NOT ACTUALLY PUBLISHED" (the simulated event is the
 * only completion record). Re-verifies approval, Vera, MP4, schedule, post
 * text and package first; a failed check is recorded permanently as Needs
 * Attention (409). demoFailure makes the mock step fail (502, nothing
 * recorded, safe retry). Relay demo mode only.
 */
export async function POST(
  request: Request,
  ctx: RouteContext<"/api/relay/publications/[publicationId]/simulate">,
) {
  return handle(request, async () => {
    queryFields(new URL(request.url).searchParams, [])
    const { publicationId } = await ctx.params
    const body = await jsonBody(request)
    if ("publicationId" in body)
      throw invalid([], "Unexpected fields: publicationId.")
    return jsonResponse(
      await simulatePublication(pool(), { ...body, publicationId }, dataRoot()),
    )
  })
}

import { queryFields } from "@/server/approvals/input"
import { pool } from "@/server/orchestrator/http"
import { retractPublication } from "@/server/relay/store"
import { handle, invalid, jsonBody, jsonResponse } from "@/server/tickets/http"

/**
 * POST /api/relay/publications/:id/retract { requestId, expectedRevision,
 *   reason, confirmed: true } → { publication, event, replayed } (DV-007B3).
 * Retracts a prepared, exported or simulated package: a final status. The
 * reason is plain text (1–500 characters, no links) and `confirmed` must be
 * `true`. A package that needs attention or is already retracted is refused
 * (409), as is a stale revision (409). The Tempo schedule isn't touched;
 * nothing was ever published. Relay demo mode only.
 */
export async function POST(
  request: Request,
  ctx: RouteContext<"/api/relay/publications/[publicationId]/retract">,
) {
  return handle(request, async () => {
    queryFields(new URL(request.url).searchParams, [])
    const { publicationId } = await ctx.params
    const body = await jsonBody(request)
    if ("publicationId" in body)
      throw invalid([], "Unexpected fields: publicationId.")
    return jsonResponse(
      await retractPublication(pool(), { ...body, publicationId }),
    )
  })
}

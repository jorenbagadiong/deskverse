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
 * POST /api/relay/publications/:id/simulate { requestId, expectedRevision }
 * → { publication, event, replayed }. Runs the mock adapter: "Simulated — Not Actually Published". Demo channels only.
 * Re-verifies schedule, approval, MP4 and package first; a failed check is
 * recorded permanently as Needs Attention (409). Relay demo mode only.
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

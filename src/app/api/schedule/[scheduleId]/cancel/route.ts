import { queryFields } from "@/server/approvals/input"
import { pool } from "@/server/orchestrator/http"
import { cancelSchedule, cancelInput } from "@/server/tempo/store"
import { handle, jsonBody, jsonResponse } from "@/server/tickets/http"

/**
 * POST /api/schedule/:scheduleId/cancel { requestId, expectedRevision, reason }
 * → { schedule, event, replayed }. A stale expectedRevision is HTTP 409.
 */
export async function POST(
  request: Request,
  context: RouteContext<"/api/schedule/[scheduleId]/cancel">,
) {
  return handle(request, async () => {
    queryFields(new URL(request.url).searchParams, [])
    const input = cancelInput(await jsonBody(request))
    return jsonResponse(
      await cancelSchedule(pool(), (await context.params).scheduleId, input),
    )
  })
}

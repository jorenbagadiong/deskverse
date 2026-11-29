import { queryFields } from "@/server/approvals/input"
import { pool } from "@/server/orchestrator/http"
import { reconfirmSchedule, reconfirmInput } from "@/server/tempo/store"
import { dataRoot, handle, jsonBody, jsonResponse } from "@/server/tickets/http"

/**
 * POST /api/schedule/:scheduleId/reconfirm { requestId, expectedRevision, expectedDecisionId, localDate?, localTime?, timeZone?, offsetMinutes? }
 * → { schedule, event, replayed }. A stale expectedRevision is HTTP 409.
 */
export async function POST(
  request: Request,
  context: RouteContext<"/api/schedule/[scheduleId]/reconfirm">,
) {
  return handle(request, async () => {
    queryFields(new URL(request.url).searchParams, [])
    const input = reconfirmInput(await jsonBody(request))
    return jsonResponse(
      await reconfirmSchedule(
        pool(),
        (await context.params).scheduleId,
        input,
        dataRoot(),
      ),
    )
  })
}

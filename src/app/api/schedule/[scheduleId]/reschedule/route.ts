import { queryFields } from "@/server/approvals/input"
import { pool } from "@/server/orchestrator/http"
import { rescheduleSchedule, rescheduleInput } from "@/server/tempo/store"
import { dataRoot, handle, jsonBody, jsonResponse } from "@/server/tickets/http"

/**
 * POST /api/schedule/:scheduleId/reschedule { requestId, expectedRevision, localDate, localTime, timeZone, offsetMinutes?, priority? }
 * → { schedule, event, replayed }. A stale expectedRevision is HTTP 409.
 */
export async function POST(
  request: Request,
  context: RouteContext<"/api/schedule/[scheduleId]/reschedule">,
) {
  return handle(request, async () => {
    queryFields(new URL(request.url).searchParams, [])
    const input = rescheduleInput(await jsonBody(request))
    return jsonResponse(
      await rescheduleSchedule(
        pool(),
        (await context.params).scheduleId,
        input,
        dataRoot(),
      ),
    )
  })
}

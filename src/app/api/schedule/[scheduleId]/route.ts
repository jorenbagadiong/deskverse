import { queryFields } from "@/server/approvals/input"
import { pool } from "@/server/orchestrator/http"
import { scheduleDetail } from "@/server/tempo/store"
import { handle, jsonResponse } from "@/server/tickets/http"

/** GET /api/schedule/:scheduleId → { schedule, history } (read-only, stored state). */
export async function GET(
  request: Request,
  context: RouteContext<"/api/schedule/[scheduleId]">,
) {
  return handle(request, async () => {
    queryFields(new URL(request.url).searchParams, [])
    return jsonResponse(
      await scheduleDetail(pool(), (await context.params).scheduleId),
    )
  })
}

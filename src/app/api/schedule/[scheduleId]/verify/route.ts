import { queryFields } from "@/server/approvals/input"
import { requireNoBody } from "@/server/http/local-api"
import { pool } from "@/server/orchestrator/http"
import { evaluateSchedule } from "@/server/tempo/store"
import { dataRoot, handle, jsonResponse } from "@/server/tickets/http"

/**
 * POST /api/schedule/:scheduleId/verify (no body)
 * → { schedule, state, reasons, invalidatedNow }. Rechecks live approval
 * eligibility, including the MP4 hash; a failure persistently invalidates
 * the schedule. "due" means Due — Awaiting Relay, never Published.
 */
export async function POST(
  request: Request,
  context: RouteContext<"/api/schedule/[scheduleId]/verify">,
) {
  return handle(request, async () => {
    queryFields(new URL(request.url).searchParams, [])
    const refused = await requireNoBody(request)
    if (refused) return refused
    return jsonResponse(
      await evaluateSchedule(
        pool(),
        (await context.params).scheduleId,
        dataRoot(),
      ),
    )
  })
}

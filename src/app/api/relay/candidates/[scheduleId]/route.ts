import { queryFields } from "@/server/approvals/input"
import { pool } from "@/server/orchestrator/http"
import { relayCandidate } from "@/server/relay/store"
import { dataRoot, handle, jsonResponse } from "@/server/tickets/http"

/**
 * GET /api/relay/candidates/:scheduleId → live eligibility (never a saved
 * receipt), frozen affiliate destination, link placement, the post-text
 * template and the latest saved post text. Read-only.
 */
export async function GET(
  request: Request,
  ctx: RouteContext<"/api/relay/candidates/[scheduleId]">,
) {
  return handle(request, async () => {
    queryFields(new URL(request.url).searchParams, [])
    const { scheduleId } = await ctx.params
    return jsonResponse(await relayCandidate(pool(), scheduleId, dataRoot()))
  })
}

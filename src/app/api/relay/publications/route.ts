import { queryFields } from "@/server/approvals/input"
import { pool } from "@/server/orchestrator/http"
import { preparePublication } from "@/server/relay/store"
import { dataRoot, handle, jsonBody, jsonResponse } from "@/server/tickets/http"

/**
 * POST /api/relay/publications { requestId, scheduleId,
 *   expectedScheduleRevision, postTextId, channelId }
 * → { publication, event, replayed }. Prepares a verified export package
 * (early preparation allowed; never publication). Relay demo mode only.
 */
export async function POST(request: Request) {
  return handle(request, async () => {
    queryFields(new URL(request.url).searchParams, [])
    return jsonResponse(
      await preparePublication(pool(), await jsonBody(request), dataRoot()),
    )
  })
}

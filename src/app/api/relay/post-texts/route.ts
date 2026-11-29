import { queryFields } from "@/server/approvals/input"
import { pool } from "@/server/orchestrator/http"
import { savePostText } from "@/server/relay/store"
import { dataRoot, handle, jsonBody, jsonResponse } from "@/server/tickets/http"

/**
 * POST /api/relay/post-texts { requestId, deliverableId, platform, body }
 * → { postText, replayed }. Saves a new immutable, owner-reviewed version.
 * Relay demo mode only.
 */
export async function POST(request: Request) {
  return handle(request, async () => {
    queryFields(new URL(request.url).searchParams, [])
    return jsonResponse(
      await savePostText(pool(), await jsonBody(request), dataRoot()),
    )
  })
}

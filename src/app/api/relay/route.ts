import { queryFields } from "@/server/approvals/input"
import { pool } from "@/server/orchestrator/http"
import { relayOverview } from "@/server/relay/store"
import { handle, jsonResponse } from "@/server/tickets/http"

/**
 * GET /api/relay (DV-007B1) → { mode, installed, labels, channels,
 * candidates, publications }. Read-only. Channels are simulated demo
 * channels; nothing here is ever published.
 */
export async function GET(request: Request) {
  return handle(request, async () => {
    queryFields(new URL(request.url).searchParams, [])
    return jsonResponse(await relayOverview(pool()))
  })
}

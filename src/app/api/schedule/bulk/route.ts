import { queryFields } from "@/server/approvals/input"
import { pool } from "@/server/orchestrator/http"
import { bulkCreateSchedules, bulkInput } from "@/server/tempo/store"
import { dataRoot, handle, jsonBody, jsonResponse } from "@/server/tickets/http"

/**
 * POST /api/schedule/bulk { items: [createSchedule body, …] } (1–10)
 * → { results: [{ deliverableId, ok, schedule?, event?, replayed?, status?, code?, message? }] }
 * Each item is checked and committed independently; not atomic.
 */
export async function POST(request: Request) {
  return handle(request, async () => {
    queryFields(new URL(request.url).searchParams, [])
    const items = bulkInput(await jsonBody(request))
    return jsonResponse({
      results: await bulkCreateSchedules(pool(), items, dataRoot()),
    })
  })
}

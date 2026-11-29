import { queryFields } from "@/server/approvals/input"
import { pool } from "@/server/orchestrator/http"
import { previewInput, previewSchedule } from "@/server/tempo/store"
import { dataRoot, handle, jsonBody, jsonResponse } from "@/server/tickets/http"

/**
 * POST /api/schedule/preview { deliverableId?, ticketId?, productId?,
 *   platform?, localDate?, localTime?, timeZone?, offsetMinutes?,
 *   excludeScheduleId?, count? }
 * → { readOnly: true, settings, platform, eligibility, requested, suggestions }
 * Runs in a READ ONLY transaction and takes no scheduling locks. Advisory:
 * scheduling rechecks everything.
 */
export async function POST(request: Request) {
  return handle(request, async () => {
    queryFields(new URL(request.url).searchParams, [])
    return jsonResponse(
      await previewSchedule(
        pool(),
        previewInput(await jsonBody(request)),
        dataRoot(),
      ),
    )
  })
}

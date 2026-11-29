import { TICKET_PLATFORMS, type TicketPlatform } from "@/lib/tickets/types"
import { isUuid } from "@/lib/tickets/validation"
import { parseLocalDate } from "@/lib/tempo/time"
import {
  SCHEDULE_STATES,
  SCHEDULE_STATUSES,
  type ScheduleState,
  type ScheduleStatus,
} from "@/lib/tempo/types"
import { approvalOffset, queryFields } from "@/server/approvals/input"
import { pool } from "@/server/orchestrator/http"
import {
  createInput,
  createSchedule,
  listSchedules,
} from "@/server/tempo/store"
import {
  dataRoot,
  handle,
  invalid,
  jsonBody,
  jsonResponse,
} from "@/server/tickets/http"

/**
 * GET  /api/schedule?status=&state=&ticketId=&platform=&from=&to=&offset=
 *      → { items, hasMore } (stored state; 50 per page)
 * POST /api/schedule { requestId, ticketId, productId, deliverableId,
 *      expectedDecisionId, platform, priority?, localDate, localTime,
 *      timeZone, offsetMinutes? }
 *      → 201 { schedule, event, replayed: false } | 200 on identical replay
 * Scheduled never means Published (DV-007A).
 */
export async function GET(request: Request) {
  return handle(request, async () => {
    const params = new URL(request.url).searchParams
    queryFields(params, [
      "status",
      "state",
      "ticketId",
      "platform",
      "from",
      "to",
      "offset",
    ])
    const status = params.get("status") ?? undefined
    const state = params.get("state") ?? undefined
    const ticketId = params.get("ticketId") ?? undefined
    const platform = params.get("platform") ?? undefined
    const from = params.get("from") ?? undefined
    const to = params.get("to") ?? undefined
    if (
      (status && !SCHEDULE_STATUSES.includes(status as ScheduleStatus)) ||
      (state && !SCHEDULE_STATES.includes(state as ScheduleState)) ||
      (ticketId && !isUuid(ticketId)) ||
      (platform && !TICKET_PLATFORMS.includes(platform as TicketPlatform)) ||
      (from && !parseLocalDate(from)) ||
      (to && !parseLocalDate(to))
    )
      throw invalid([], "Choose valid schedule filters.")
    return jsonResponse(
      await listSchedules(pool(), {
        status: status as ScheduleStatus | undefined,
        state: state as ScheduleState | undefined,
        ticketId: ticketId?.toLowerCase(),
        platform: platform as TicketPlatform | undefined,
        from,
        to,
        offset: approvalOffset(params),
      }),
    )
  })
}

export async function POST(request: Request) {
  return handle(request, async () => {
    queryFields(new URL(request.url).searchParams, [])
    const result = await createSchedule(
      pool(),
      createInput(await jsonBody(request)),
      dataRoot(),
    )
    return jsonResponse(result, result.replayed ? 200 : 201)
  })
}

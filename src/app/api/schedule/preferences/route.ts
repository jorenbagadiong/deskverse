import { queryFields } from "@/server/approvals/input"
import { pool } from "@/server/orchestrator/http"
import { getTempoSettings, saveTempoSettings } from "@/server/tempo/store"
import { handle, invalid, jsonBody, jsonResponse } from "@/server/tickets/http"

/**
 * GET /api/schedule/preferences → { settings } (settings is null until the first save)
 * PUT /api/schedule/preferences { expectedVersion: number | null,
 *   ownerTimeZone, dailyLimit?, platformLimits?, windows?,
 *   acknowledgeConflicts? }
 * → { settings, conflicts, invalidated }
 * Conflicting future schedules are a 409 listing them, unless
 * acknowledgeConflicts is true: then they are persistently marked Needs
 * Attention in the same transaction.
 */
export async function GET(request: Request) {
  return handle(request, async () => {
    queryFields(new URL(request.url).searchParams, [])
    return jsonResponse({ settings: await getTempoSettings(pool()) })
  })
}

export async function PUT(request: Request) {
  return handle(request, async () => {
    queryFields(new URL(request.url).searchParams, [])
    const { expectedVersion, acknowledgeConflicts, ...settings } =
      await jsonBody(request)
    if (
      expectedVersion !== null &&
      (!Number.isSafeInteger(expectedVersion) ||
        (expectedVersion as number) < 1)
    )
      throw invalid([], "Send expectedVersion (null for the first save).")
    if (
      acknowledgeConflicts !== undefined &&
      typeof acknowledgeConflicts !== "boolean"
    )
      throw invalid([], "acknowledgeConflicts must be true or false.")
    return jsonResponse(
      await saveTempoSettings(
        pool(),
        settings,
        expectedVersion as number | null,
        { acknowledgeConflicts: acknowledgeConflicts === true },
      ),
    )
  })
}

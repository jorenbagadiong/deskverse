import { readOfficeState } from "@/server/office/state"
import { pool } from "@/server/orchestrator/http"
import { dataRoot, handle, jsonResponse } from "@/server/tickets/http"

/**
 * GET /api/office/state (DV-002C Phase 2): one summarised, read-only view
 * of what the seven employees are doing, for the office's Live mode.
 * Local-only (the same guard as every Deskverse API); a database outage
 * returns the shared 503 shape, which the office treats as "use Demo".
 */
export async function GET(request: Request) {
  return handle(request, async () =>
    jsonResponse(await readOfficeState(pool(), dataRoot())),
  )
}

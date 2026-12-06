import { parseHistoryQuery } from "@/lib/relay/history"
import { pool } from "@/server/orchestrator/http"
import { listPublications } from "@/server/relay/store"
import { handle, invalid, jsonResponse } from "@/server/tickets/http"

/**
 * GET /api/relay/history?status=&channel=&platform=&from=&to=&search=&offset=
 * → { mode, installed, logInstalled, items, hasMore } (DV-007B3).
 * Every package, newest first, with filters and 20-per-page pagination
 * like the Approval Inbox. Read-only; at migration 0009 it answers
 * `installed: false`.
 */
export async function GET(request: Request) {
  return handle(request, async () => {
    const parsed = parseHistoryQuery(new URL(request.url).searchParams)
    if (!parsed.ok) throw invalid([], parsed.problem)
    return jsonResponse(
      await listPublications(pool(), parsed.filters, parsed.offset),
    )
  })
}

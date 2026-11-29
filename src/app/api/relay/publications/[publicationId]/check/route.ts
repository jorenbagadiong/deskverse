import { queryFields } from "@/server/approvals/input"
import { pool } from "@/server/orchestrator/http"
import { checkPublication } from "@/server/relay/store"
import { dataRoot, handle, jsonResponse } from "@/server/tickets/http"
import { requireNoBody } from "@/server/http/local-api"

/**
 * POST /api/relay/publications/:id/check → { ok, reason, publication }.
 * Explicit integrity check (no polling). A failure is recorded
 * permanently as Needs Attention. Relay demo mode only.
 */
export async function POST(
  request: Request,
  ctx: RouteContext<"/api/relay/publications/[publicationId]/check">,
) {
  return handle(request, async () => {
    queryFields(new URL(request.url).searchParams, [])
    const denied = await requireNoBody(request)
    if (denied) return denied
    const { publicationId } = await ctx.params
    return jsonResponse(
      await checkPublication(pool(), publicationId, dataRoot()),
    )
  })
}

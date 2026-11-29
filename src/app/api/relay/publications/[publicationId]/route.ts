import { queryFields } from "@/server/approvals/input"
import { pool } from "@/server/orchestrator/http"
import { publicationDetail } from "@/server/relay/store"
import { dataRoot, handle, jsonResponse } from "@/server/tickets/http"

/** GET /api/relay/publications/:id → package, integrity, files and history. Read-only. */
export async function GET(
  request: Request,
  ctx: RouteContext<"/api/relay/publications/[publicationId]">,
) {
  return handle(request, async () => {
    queryFields(new URL(request.url).searchParams, [])
    const { publicationId } = await ctx.params
    return jsonResponse(
      await publicationDetail(pool(), publicationId, dataRoot()),
    )
  })
}

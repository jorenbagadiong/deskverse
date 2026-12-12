import { isUuid } from "@/lib/tickets/validation"
import { finishView } from "@/server/higgsfield/view"
import { pool } from "@/server/orchestrator/http"
import { dataRoot, handle, jsonResponse, notFound } from "@/server/tickets/http"

/**
 * GET /api/higgsfield/:scriptId → { finish, review, approval, posts,
 * affiliateUrl }: the script's finished video (Pixel), Vera's checks and
 * the approved posting packages, if any. Local only.
 */
export async function GET(
  request: Request,
  ctx: RouteContext<"/api/higgsfield/[scriptId]">,
) {
  return handle(request, async () => {
    const { scriptId } = await ctx.params
    if (!isUuid(scriptId)) throw notFound("That script doesn't exist.")
    return jsonResponse(await finishView(pool(), dataRoot(), scriptId))
  })
}

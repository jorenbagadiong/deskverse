import { isUuid } from "@/lib/tickets/validation"
import { jsonError } from "@/server/http/local-api"
import { FinishError, finishVideo } from "@/server/higgsfield/finish"
import { reviewFinish } from "@/server/higgsfield/review"
import { finishView } from "@/server/higgsfield/view"
import { pool } from "@/server/orchestrator/http"
import {
  dataRoot,
  handle,
  jsonResponse,
  mediaTools,
  notFound,
} from "@/server/tickets/http"

/**
 * POST /api/higgsfield/:scriptId/finish → Pixel burns the subtitles and
 * "#ad · Made with AI" into the uploaded Higgsfield video, then Vera checks
 * the result. Returns the same view as GET. Local only.
 */
export async function POST(
  request: Request,
  ctx: RouteContext<"/api/higgsfield/[scriptId]/finish">,
) {
  return handle(request, async () => {
    const { scriptId } = await ctx.params
    if (!isUuid(scriptId)) throw notFound("That script doesn't exist.")
    const tools = await mediaTools()
    try {
      const record = await finishVideo(pool(), dataRoot(), scriptId, tools)
      await reviewFinish(pool(), dataRoot(), record, tools)
    } catch (error) {
      if (error instanceof FinishError)
        return jsonError(422, "finish-failed", error.message)
      throw error
    }
    return jsonResponse(await finishView(pool(), dataRoot(), scriptId))
  })
}

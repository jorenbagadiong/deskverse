import { isUuid } from "@/lib/tickets/validation"
import { jsonError } from "@/server/http/local-api"
import { approveFinish } from "@/server/higgsfield/approve"
import { FinishError, readFinish } from "@/server/higgsfield/finish"
import { finishView } from "@/server/higgsfield/view"
import { pool } from "@/server/orchestrator/http"
import {
  dataRoot,
  handle,
  jsonBody,
  jsonResponse,
  notFound,
} from "@/server/tickets/http"

/**
 * POST /api/higgsfield/:scriptId/approve { finishId, posts: { tiktok,
 * shopee_video } } → the owner's final approval: Relay writes a posting
 * package per platform. Nothing is posted. Local only.
 */
export async function POST(
  request: Request,
  ctx: RouteContext<"/api/higgsfield/[scriptId]/approve">,
) {
  return handle(request, async () => {
    const { scriptId } = await ctx.params
    const body = await jsonBody(request)
    const finishId = typeof body.finishId === "string" ? body.finishId : ""
    if (!isUuid(scriptId) || !isUuid(finishId))
      throw notFound("That finished video doesn't exist.")
    const record = await readFinish(dataRoot(), scriptId, finishId)
    if (!record) throw notFound("That finished video doesn't exist.")
    const posts =
      body.posts && typeof body.posts === "object" && !Array.isArray(body.posts)
        ? (body.posts as Record<string, unknown>)
        : {}
    try {
      await approveFinish(pool(), dataRoot(), record, posts)
    } catch (error) {
      if (error instanceof FinishError)
        return jsonError(422, "approve-failed", error.message)
      throw error
    }
    return jsonResponse(await finishView(pool(), dataRoot(), scriptId))
  })
}

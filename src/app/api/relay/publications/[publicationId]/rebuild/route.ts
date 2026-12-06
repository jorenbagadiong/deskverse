import { queryFields } from "@/server/approvals/input"
import { pool } from "@/server/orchestrator/http"
import { rebuildPublication } from "@/server/relay/store"
import {
  dataRoot,
  handle,
  invalid,
  jsonBody,
  jsonResponse,
} from "@/server/tickets/http"

/**
 * POST /api/relay/publications/:id/rebuild { requestId }
 * → { publication, log, rebuilt, replayed } (DV-007B3).
 * Rebuilds a package whose files are missing or damaged (package files
 * aren't in backups). Byte-identical or nothing: every pin must still
 * verify and the rebuilt manifest must reproduce the recorded checksum.
 * Failure is logged and answers 409 `package-unrecoverable`; an open
 * package then needs attention. Relay demo mode only.
 */
export async function POST(
  request: Request,
  ctx: RouteContext<"/api/relay/publications/[publicationId]/rebuild">,
) {
  return handle(request, async () => {
    queryFields(new URL(request.url).searchParams, [])
    const { publicationId } = await ctx.params
    const body = await jsonBody(request)
    if ("publicationId" in body)
      throw invalid([], "Unexpected fields: publicationId.")
    return jsonResponse(
      await rebuildPublication(pool(), { ...body, publicationId }, dataRoot()),
    )
  })
}

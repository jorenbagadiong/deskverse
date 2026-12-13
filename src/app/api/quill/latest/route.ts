import { pool } from "@/server/orchestrator/http"
import { latestScripts } from "@/server/quill/latest"
import { dataRoot, handle, jsonResponse } from "@/server/tickets/http"

/**
 * GET /api/quill/latest[?scriptId=…] → { scripts, script }: Quill's ten
 * newest scripts and one in full (the newest, or the chosen one), with its
 * Higgsfield shot list, and each script's video status. Read-only. Local only.
 */
export async function GET(request: Request) {
  return handle(request, async () => {
    const selected = new URL(request.url).searchParams.get("scriptId")
    return jsonResponse(
      await latestScripts(pool(), selected, { dataRoot: dataRoot() }),
    )
  })
}

import {
  guardLocalSystemApi,
  jsonError,
  jsonResponse,
  readJsonBody,
  requireJson,
} from "@/server/http/local-api"
import {
  MAX_SCAN_BYTES,
  ScanError,
  loadPicks,
  saveTrendScan,
} from "@/server/scout/picks-store"
import { pool } from "@/server/orchestrator/http"
import { readScoutConfig } from "@/server/scout/config"
import type { PickProgress } from "@/lib/scout/picks"
import { advanceApprovedPicks } from "@/server/scout/picks-pipeline"
import { database } from "@/server/tickets/http"
import { resolveDataRoot } from "@/server/video/storage"

/**
 * Moves approved picks on (Ready → Scout → Quill) and reports where each
 * is. Without a database the picks still show, just with no progress.
 */
async function progress(root: string): Promise<Record<string, PickProgress>> {
  try {
    return await advanceApprovedPicks(database(), pool(), root, {
      researchAvailable: readScoutConfig().retrieval,
    })
  } catch {
    return {}
  }
}

/**
 * GET /api/scout/picks → { scan, list, decisions, progress }: today's
 * ranked picks from the latest saved trend scan (null when none was
 * loaded yet), and how far each approved pick's work has got.
 *
 * PUT /api/scout/picks (JSON array of trend-scan products, ≤ 1 MiB) →
 * saves it as the latest scan and returns the same view. Local only.
 */
export async function GET(request: Request) {
  const denied = guardLocalSystemApi(request)
  if (denied) return denied
  try {
    const root = resolveDataRoot()
    const view = await loadPicks(root)
    return jsonResponse({ ...view, progress: await progress(root) })
  } catch (error) {
    if (error instanceof ScanError)
      return jsonError(422, "invalid-scan", error.message)
    throw error
  }
}

export async function PUT(request: Request) {
  const denied = guardLocalSystemApi(request) ?? requireJson(request)
  if (denied) return denied
  const body = await readJsonBody(request, MAX_SCAN_BYTES)
  if (!body.ok) return body.response
  try {
    return jsonResponse(await saveTrendScan(resolveDataRoot(), body.value))
  } catch (error) {
    if (error instanceof ScanError)
      return jsonError(422, "invalid-scan", error.message)
    throw error
  }
}

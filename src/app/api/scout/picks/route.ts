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
import { resolveDataRoot } from "@/server/video/storage"

/**
 * GET /api/scout/picks → { scan, list }: today's ranked picks from the
 * latest saved trend scan (null when none was loaded yet).
 *
 * PUT /api/scout/picks (JSON array of trend-scan products, ≤ 1 MiB) →
 * saves it as the latest scan and returns the same view. Local only.
 */
export async function GET(request: Request) {
  const denied = guardLocalSystemApi(request)
  if (denied) return denied
  try {
    return jsonResponse(await loadPicks(resolveDataRoot()))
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

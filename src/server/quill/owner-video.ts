import type pg from "pg"

import { ownerVideoProblems } from "@/lib/quill/higgsfield"

/**
 * The owner's Higgsfield video for a script (Higgsfield workflow): the
 * newest MP4 attached to the script's product after the script was
 * written. Uploading a new one replaces it; nothing is deleted.
 */
export interface OwnerVideoView {
  assetId: string
  width: number
  height: number
  durationMs: number
  originalName: string
  uploadedAt: string
  problems: string[]
}

export async function ownerVideoForScript(
  pool: pg.Pool,
  scriptId: string,
): Promise<OwnerVideoView | null> {
  const row = (
    await pool.query<{
      id: string
      width: number
      height: number
      duration_ms: number
      original_name: string
      created_at: Date
    }>(
      `SELECT a.id, a.width, a.height, a.duration_ms, a.original_name, a.created_at
         FROM quill_scripts q
         JOIN ticket_assets a ON a.ticket_id = q.ticket_id AND a.product_id = q.product_id
        WHERE q.id = $1 AND a.kind = 'video' AND a.created_at >= q.created_at
        ORDER BY a.created_at DESC LIMIT 1`,
      [scriptId],
    )
  ).rows[0]
  if (!row) return null
  const video = {
    width: row.width,
    height: row.height,
    durationMs: row.duration_ms,
  }
  return {
    assetId: row.id,
    ...video,
    originalName: row.original_name,
    uploadedAt: row.created_at.toISOString(),
    problems: ownerVideoProblems(video),
  }
}

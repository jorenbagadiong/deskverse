import type pg from "pg"

import type { ScriptVideoStatus } from "@/lib/quill/video-status"
import type { QuillScript } from "@/lib/quill/types"
import { formatTicketNumber } from "@/lib/tickets/types"
import { latestFinish } from "@/server/higgsfield/finish"
import {
  ownerVideoForScript,
  type OwnerVideoView,
} from "@/server/quill/owner-video"
import { getScript } from "@/server/quill/store"

/**
 * Quill's newest scripts, across tickets, for the office's Quill window
 * (Higgsfield workflow): the owner reads the script and copies the
 * Higgsfield shot list without opening a ticket.
 */

export interface LatestScriptItem {
  id: string
  ticketId: string
  ticketNumber: string
  ticketTitle: string
  productName: string
  scriptVersion: number
  createdAt: string
  /** Where the script's video stands (see ScriptVideoStatus). */
  videoStatus: ScriptVideoStatus
}

export interface LatestScripts {
  scripts: LatestScriptItem[]
  script: (QuillScript & { ticketId: string }) | null
  /** The owner's Higgsfield video for that script, once uploaded. */
  video: OwnerVideoView | null
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * "done" once Pixel finished the video uploaded now (same rule as the
 * finish panel: a new upload starts over), "uploaded" before that,
 * "replaced" when the script's product was removed from its ticket (an
 * old script that can't take uploads), otherwise "none".
 */
async function videoStatusFor(
  pool: pg.Pool,
  dataRoot: string | undefined,
  scriptId: string,
  productGone: boolean,
): Promise<ScriptVideoStatus> {
  const video = await ownerVideoForScript(pool, scriptId)
  if (video) {
    const finish = dataRoot ? await latestFinish(dataRoot, scriptId) : null
    return finish && finish.source.assetId === video.assetId
      ? "done"
      : "uploaded"
  }
  return productGone ? "replaced" : "none"
}

export async function latestScripts(
  pool: pg.Pool,
  selected?: string | null,
  options: { limit?: number; dataRoot?: string } = {},
): Promise<LatestScripts> {
  const limit = options.limit ?? 10
  const rows = (
    await pool.query<{
      id: string
      run_id: string
      ticket_id: string
      number: number
      title: string
      product_name: string | null
      script_version: number
      created_at: Date
      product_gone: boolean
    }>(
      `SELECT q.id, q.run_id, q.ticket_id, t.number, t.title,
              q.meta->>'productName' AS product_name, q.script_version, q.created_at,
              NOT EXISTS (SELECT 1 FROM ticket_products p
                           WHERE p.id = q.product_id AND p.ticket_id = q.ticket_id) AS product_gone
         FROM quill_scripts q JOIN affiliate_tickets t ON t.id = q.ticket_id
        ORDER BY q.created_at DESC LIMIT $1`,
      [Math.min(Math.max(limit, 1), 50)],
    )
  ).rows
  const scripts = await Promise.all(
    rows.map(async (r) => ({
      id: r.id,
      ticketId: r.ticket_id,
      ticketNumber: formatTicketNumber(r.number),
      ticketTitle: r.title,
      productName: r.product_name ?? "Product",
      scriptVersion: r.script_version,
      createdAt: r.created_at.toISOString(),
      videoStatus: await videoStatusFor(
        pool,
        options.dataRoot,
        r.id,
        r.product_gone,
      ),
    })),
  )
  let pick = rows[0]
  if (selected && UUID.test(selected)) {
    pick =
      rows.find((r) => r.id === selected) ??
      (
        await pool.query(
          "SELECT id, run_id, ticket_id FROM quill_scripts WHERE id = $1",
          [selected],
        )
      ).rows[0]
  }
  const script = pick
    ? await getScript(pool, pick.ticket_id, pick.run_id, pick.id)
    : null
  return {
    scripts,
    script: script && pick ? { ...script, ticketId: pick.ticket_id } : null,
    video: script ? await ownerVideoForScript(pool, script.id) : null,
  }
}

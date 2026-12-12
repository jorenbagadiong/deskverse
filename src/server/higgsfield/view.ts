import type pg from "pg"

import {
  FINISH_PLATFORMS,
  finishPostText,
  type FinishPlatform,
} from "@/lib/higgsfield/finish"
import {
  affiliateUrlFor,
  readApproval,
  type Approval,
} from "@/server/higgsfield/approve"
import { latestFinish, type FinishRecord } from "@/server/higgsfield/finish"
import { readReview, type FinishReview } from "@/server/higgsfield/review"
import { ownerVideoForScript } from "@/server/quill/owner-video"
import { getScript } from "@/server/quill/store"

/** Everything the office shows for a script's finished video. */
export interface FinishView {
  finish: FinishRecord | null
  review: FinishReview | null
  approval: Approval | null
  /** Approved text, or the starting text from Quill's caption. */
  posts: Record<FinishPlatform, string>
  affiliateUrl: string
}

export async function finishView(
  pool: pg.Pool,
  dataRoot: string,
  scriptId: string,
): Promise<FinishView> {
  // Only a finish of the video uploaded now counts: a new upload starts over.
  const latest = await latestFinish(dataRoot, scriptId)
  const video = await ownerVideoForScript(pool, scriptId)
  const finish =
    latest && video && latest.source.assetId === video.assetId ? latest : null
  const review = finish ? await readReview(dataRoot, finish) : null
  const approval = finish ? await readApproval(dataRoot, finish) : null
  const row = (
    await pool.query<{ run_id: string; ticket_id: string }>(
      "SELECT run_id, ticket_id FROM quill_scripts WHERE id = $1",
      [scriptId],
    )
  ).rows[0]
  const script = row
    ? await getScript(pool, row.ticket_id, row.run_id, scriptId)
    : null
  const caption = script?.document.higgsfield?.postCaption ?? ""
  const posts = Object.fromEntries(
    FINISH_PLATFORMS.map((p) => [
      p,
      approval?.posts[p] ?? finishPostText(p, caption),
    ]),
  ) as Record<FinishPlatform, string>
  return {
    finish,
    review,
    approval,
    posts,
    affiliateUrl: finish ? await affiliateUrlFor(pool, finish) : "",
  }
}

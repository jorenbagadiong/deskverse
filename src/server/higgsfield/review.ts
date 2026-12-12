import { promises as fs } from "node:fs"
import path from "node:path"

import type pg from "pg"

import { ON_SCREEN_LABEL } from "@/lib/higgsfield/finish"
import { createRunner, type Runner } from "@/server/process/run-executable"
import { getScript } from "@/server/quill/store"
import {
  fileSha256,
  finishDir,
  probeVideo,
  type FinishRecord,
} from "@/server/higgsfield/finish"

/**
 * Vera's check of a finished Higgsfield video (Higgsfield workflow,
 * step 6). Imported AI videos differ from Pixel's slideshows: they may or
 * may not have sound, and their pictures come from Higgsfield, so Vera
 * checks the file itself, the burned-in labels and the lineage (script and
 * source video unchanged). Deterministic; no AI model.
 */

export type CheckStatus = "pass" | "warn" | "fail"

export interface ReviewCheck {
  id: string
  label: string
  status: CheckStatus
  detail: string
}

export interface FinishReview {
  finishId: string
  passed: boolean
  checks: ReviewCheck[]
  reviewedAt: string
}

/** Seconds of black picture FFmpeg's blackdetect reports (pure parser). */
export function blackSeconds(stderr: string) {
  let total = 0
  for (const m of stderr.matchAll(/black_duration:([0-9.]+)/g))
    total += Number(m[1])
  return total
}

export async function reviewFinish(
  pool: pg.Pool,
  dataRoot: string,
  record: FinishRecord,
  tools: { ffmpeg: string; ffprobe: string; run?: Runner },
  now = new Date(),
): Promise<FinishReview> {
  const run = tools.run ?? createRunner({ timeoutMs: 5 * 60_000 })
  const checks: ReviewCheck[] = []
  const add = (
    id: string,
    label: string,
    status: CheckStatus,
    detail: string,
  ) => checks.push({ id, label, status, detail })
  const file = path.join(
    finishDir(dataRoot, record.scriptId, record.id),
    "video.mp4",
  )

  // 1. The exact file Pixel made.
  const sha = await fileSha256(file).catch(() => null)
  add(
    "file",
    "Finished file unchanged",
    sha === record.output.sha256 ? "pass" : "fail",
    sha === record.output.sha256
      ? "Its SHA-256 matches what Pixel recorded."
      : "The finished MP4 is missing or changed. Finish it again.",
  )

  // 2. Format: vertical 1080×1920, H.264, length kept.
  let probe = null
  try {
    probe = sha ? await probeVideo(run, tools.ffprobe, file) : null
  } catch {
    probe = null
  }
  if (!probe)
    add("format", "Plays as a video", "fail", "FFprobe couldn't read it.")
  else {
    const vertical = probe.width === 1080 && probe.height === 1920
    add(
      "format",
      "Vertical 1080×1920 H.264",
      vertical && probe.codec === "h264" ? "pass" : "fail",
      `${probe.width}×${probe.height}, ${probe.codec || "unknown codec"}.`,
    )
    const drift = Math.abs(probe.durationMs - record.source.durationMs)
    add(
      "length",
      "Same length as your video",
      drift <= 500 ? "pass" : "fail",
      `${(probe.durationMs / 1000).toFixed(1)} s (yours: ${(record.source.durationMs / 1000).toFixed(1)} s).`,
    )
    add(
      "sound",
      "Sound",
      probe.hasAudio ? "pass" : "warn",
      probe.hasAudio
        ? "Your video's sound is kept."
        : "No sound. Add music or a voiceover in TikTok or Shopee when you post, or in your editor.",
    )
  }

  // 3. Labels burned in for the whole video, and one subtitle per scene.
  const labelled =
    record.label === ON_SCREEN_LABEL &&
    record.filter.split("drawtext=").length - 1 === record.subtitles.length + 1
  add(
    "labels",
    `"${ON_SCREEN_LABEL}" on screen`,
    labelled ? "pass" : "fail",
    labelled
      ? `Shown for the whole video, with ${record.subtitles.length} subtitles.`
      : "The label or subtitles are missing from Pixel's filter.",
  )

  // 4. Not mostly black (a failed Higgsfield export).
  if (sha) {
    const r = await run(tools.ffmpeg, [
      "-nostdin",
      "-v",
      "info",
      "-hide_banner",
      "-protocol_whitelist",
      "file",
      "-i",
      `file:${file}`,
      "-vf",
      "blackdetect=d=0.5:pix_th=0.10",
      "-an",
      "-f",
      "null",
      "-",
    ])
    const black = r.ok ? blackSeconds(r.stderr) : null
    const share =
      black === null
        ? null
        : black / Math.max(record.source.durationMs / 1000, 1)
    add(
      "picture",
      "Picture isn't black",
      share === null ? "warn" : share > 0.3 ? "fail" : "pass",
      share === null
        ? "FFmpeg couldn't scan the picture."
        : `${black!.toFixed(1)} s of black picture.`,
    )
  }

  // 5. Lineage: the same script and uploaded video.
  const row = (
    await pool.query<{ run_id: string; ticket_id: string }>(
      "SELECT run_id, ticket_id FROM quill_scripts WHERE id = $1",
      [record.scriptId],
    )
  ).rows[0]
  const script = row
    ? await getScript(pool, row.ticket_id, row.run_id, record.scriptId)
    : null
  const source = (
    await pool.query<{ sha256: string }>(
      "SELECT sha256 FROM ticket_assets WHERE id = $1",
      [record.source.assetId],
    )
  ).rows[0]
  const lineage =
    script?.integrity === "verified" &&
    script.checksum === record.scriptChecksum &&
    source?.sha256 === record.source.sha256
  add(
    "lineage",
    "Script and your video unchanged",
    lineage ? "pass" : "fail",
    lineage
      ? "Pixel used the exact script and upload you see."
      : "The script or your uploaded video changed since Pixel finished it. Finish it again.",
  )

  const review: FinishReview = {
    finishId: record.id,
    passed: checks.every((c) => c.status !== "fail"),
    checks,
    reviewedAt: now.toISOString(),
  }
  await fs.writeFile(
    path.join(finishDir(dataRoot, record.scriptId, record.id), "review.json"),
    JSON.stringify(review, null, 2),
    { mode: 0o600 },
  )
  return review
}

export async function readReview(
  dataRoot: string,
  record: FinishRecord,
): Promise<FinishReview | null> {
  try {
    const r = JSON.parse(
      await fs.readFile(
        path.join(
          finishDir(dataRoot, record.scriptId, record.id),
          "review.json",
        ),
        "utf8",
      ),
    ) as FinishReview
    return r.finishId === record.id ? r : null
  } catch {
    return null
  }
}

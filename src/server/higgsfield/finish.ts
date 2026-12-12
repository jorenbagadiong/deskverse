import { createHash, randomUUID } from "node:crypto"
import { promises as fs } from "node:fs"
import path from "node:path"

import type pg from "pg"

import {
  ON_SCREEN_LABEL,
  subtitleTimeline,
  wrapCaption,
  type SubtitleCue,
} from "@/lib/higgsfield/finish"
import { isUuid } from "@/lib/tickets/validation"
import { createRunner, type Runner } from "@/server/process/run-executable"
import { ownerVideoForScript } from "@/server/quill/owner-video"
import { getScript } from "@/server/quill/store"
import { assetFilePath } from "@/server/tickets/media"
import { fontDirectory, VIDEO_FONTS } from "@/server/video/font-metrics"
import { resolveInside } from "@/server/video/storage"

/**
 * Pixel's finish for the owner's Higgsfield video (Higgsfield workflow,
 * step 5): one subtitle per scene (Quill's captions, stretched to the real
 * length) and "#ad · Made with AI" at the top of every frame, burned in
 * with FFmpeg. Output: 1080×1920 H.264 MP4, original sound kept.
 *
 * Stored under `<data>/higgsfield/<script id>/<finish id>/` as video.mp4
 * and finish.json (inputs, filter, SHA-256), written to a .partial folder
 * first and renamed when complete. Text reaches FFmpeg only through
 * files (drawtext textfile=), never through the command line.
 */

export class FinishError extends Error {}

export interface FinishRecord {
  format: "higgsfield-finish/1"
  id: string
  scriptId: string
  scriptChecksum: string
  ticketId: string
  productId: string
  productName: string
  source: { assetId: string; sha256: string; durationMs: number }
  label: string
  subtitles: SubtitleCue[]
  filter: string
  output: {
    sha256: string
    bytes: number
    width: number
    height: number
    durationMs: number
    hasAudio: boolean
  }
  createdAt: string
}

const DIR_MODE = 0o700
const FILE_MODE = 0o600
const SIZE = { width: 1080, height: 1920 }

export const higgsfieldRoot = (dataRoot: string) =>
  path.join(path.resolve(dataRoot), "higgsfield")

export function finishDir(dataRoot: string, scriptId: string, id: string) {
  if (!isUuid(scriptId) || !isUuid(id))
    throw new FinishError("Invalid finish id.")
  return resolveInside(higgsfieldRoot(dataRoot), scriptId, id)
}

export async function fileSha256(file: string) {
  const hash = createHash("sha256")
  const handle = await fs.open(file, "r")
  try {
    for await (const chunk of handle.createReadStream()) hash.update(chunk)
  } finally {
    await handle.close().catch(() => {})
  }
  return hash.digest("hex")
}

/** FFmpeg filter-graph quoting for a path inside '…' (no ' or \ allowed). */
function quoted(file: string) {
  if (/['\\\n]/.test(file))
    throw new FinishError(
      "The data folder's path has a quote or backslash in it; move it to a simpler path.",
    )
  return `'${file}'`
}

/** The filter graph (pure; unit-tested). Text comes from the files given. */
export function finishFilter(input: {
  fonts: { bold: string; medium: string }
  labelFile: string
  cues: { startMs: number; endMs: number; file: string }[]
}) {
  const t = (ms: number) => (ms / 1000).toFixed(3)
  const parts = [
    `[0:v]scale=${SIZE.width}:${SIZE.height}:force_original_aspect_ratio=decrease,pad=${SIZE.width}:${SIZE.height}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=30`,
    `drawtext=fontfile=${quoted(input.fonts.medium)}:textfile=${quoted(input.labelFile)}:fontsize=40:fontcolor=white:box=1:boxcolor=black@0.55:boxborderw=14:x=(w-text_w)/2:y=110`,
    ...input.cues.map(
      (c) =>
        `drawtext=fontfile=${quoted(input.fonts.bold)}:textfile=${quoted(c.file)}:fontsize=64:line_spacing=12:fontcolor=white:borderw=5:bordercolor=black:box=1:boxcolor=black@0.35:boxborderw=18:x=(w-text_w)/2:y=h*0.70-text_h/2:enable='between(t,${t(c.startMs)},${t(c.endMs)})'`,
    ),
  ]
  return `${parts.join(",")}[v]`
}

interface Probe {
  width: number
  height: number
  durationMs: number
  hasAudio: boolean
  codec: string
}

export async function probeVideo(
  run: Runner,
  ffprobe: string,
  file: string,
): Promise<Probe> {
  const r = await run(ffprobe, [
    "-v",
    "error",
    "-protocol_whitelist",
    "file",
    "-show_entries",
    "stream=codec_type,codec_name,width,height:format=duration",
    "-of",
    "json",
    `file:${file}`,
  ])
  if (!r.ok) throw new FinishError("FFprobe couldn't read the video.")
  const data = JSON.parse(r.stdout) as {
    streams?: {
      codec_type?: string
      codec_name?: string
      width?: number
      height?: number
    }[]
    format?: { duration?: string }
  }
  const video = data.streams?.find((s) => s.codec_type === "video")
  if (!video?.width || !video.height)
    throw new FinishError("The file has no video picture.")
  return {
    width: video.width,
    height: video.height,
    durationMs: Math.round(Number(data.format?.duration ?? 0) * 1000),
    hasAudio: Boolean(data.streams?.some((s) => s.codec_type === "audio")),
    codec: video.codec_name ?? "",
  }
}

export interface FinishTools {
  ffmpeg: string
  ffprobe: string
  /** Rendering run (long timeout). */
  render?: Runner
  probe?: Runner
}

let busy: Promise<unknown> = Promise.resolve()

/** Renders the finished video for a script's uploaded Higgsfield video. */
export async function finishVideo(
  pool: pg.Pool,
  dataRoot: string,
  scriptId: string,
  tools: FinishTools,
  now = new Date(),
): Promise<FinishRecord> {
  // One render at a time in this process.
  const job = busy.then(() =>
    renderFinish(pool, dataRoot, scriptId, tools, now),
  )
  busy = job.catch(() => {})
  return job
}

async function renderFinish(
  pool: pg.Pool,
  dataRoot: string,
  scriptId: string,
  tools: FinishTools,
  now: Date,
): Promise<FinishRecord> {
  if (!isUuid(scriptId)) throw new FinishError("Choose a script.")
  const row = (
    await pool.query<{ run_id: string; ticket_id: string }>(
      "SELECT run_id, ticket_id FROM quill_scripts WHERE id = $1",
      [scriptId],
    )
  ).rows[0]
  if (!row) throw new FinishError("That script doesn't exist.")
  const script = await getScript(pool, row.ticket_id, row.run_id, scriptId)
  if (!script || script.integrity !== "verified")
    throw new FinishError(
      "The script fails its checksum check, so Pixel won't use it.",
    )
  const video = await ownerVideoForScript(pool, scriptId)
  if (!video) throw new FinishError("Upload your Higgsfield video first.")
  if (video.problems.length > 0)
    throw new FinishError(`Fix the video first: ${video.problems.join(" ")}`)
  const asset = (
    await pool.query<{ sha256: string; byte_size: string; extension: string }>(
      "SELECT sha256, byte_size, extension FROM ticket_assets WHERE id = $1",
      [video.assetId],
    )
  ).rows[0]
  const source = assetFilePath(
    dataRoot,
    row.ticket_id,
    video.assetId,
    asset.extension,
  )
  if ((await fileSha256(source).catch(() => null)) !== asset.sha256)
    throw new FinishError(
      "Your uploaded video is missing or changed on disk. Upload it again.",
    )

  const probe = tools.probe ?? createRunner({ timeoutMs: 30_000 })
  const render = tools.render ?? createRunner({ timeoutMs: 15 * 60_000 })
  const id = randomUUID()
  const dir = finishDir(dataRoot, scriptId, id)
  const partial = `${dir}.partial`
  await fs.mkdir(partial, { recursive: true, mode: DIR_MODE })
  try {
    const sourceProbe = await probeVideo(probe, tools.ffprobe, source)
    const cues = subtitleTimeline(
      script.document.scenes,
      sourceProbe.durationMs || video.durationMs,
    )
    const labelFile = path.join(partial, "label.txt")
    await fs.writeFile(labelFile, ON_SCREEN_LABEL, { mode: FILE_MODE })
    const cueFiles = []
    for (const [i, c] of cues.entries()) {
      const file = path.join(partial, `cue-${i + 1}.txt`)
      await fs.writeFile(file, wrapCaption(c.text).join("\n"), {
        mode: FILE_MODE,
      })
      cueFiles.push({ ...c, file })
    }
    const fonts = {
      bold: path.join(fontDirectory(), VIDEO_FONTS.bold),
      medium: path.join(fontDirectory(), VIDEO_FONTS.medium),
    }
    const filter = finishFilter({ fonts, labelFile, cues: cueFiles })
    const filterFile = path.join(partial, "filter.txt")
    await fs.writeFile(filterFile, filter, { mode: FILE_MODE })
    const out = path.join(partial, "video.mp4")
    const r = await render(tools.ffmpeg, [
      "-nostdin",
      "-v",
      "error",
      "-y",
      "-protocol_whitelist",
      "file",
      "-i",
      `file:${source}`,
      "-filter_complex_script",
      filterFile,
      "-map",
      "[v]",
      "-map",
      "0:a?",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "20",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-b:a",
      "160k",
      "-movflags",
      "+faststart",
      `file:${out}`,
    ])
    if (!r.ok)
      throw new FinishError(
        "FFmpeg couldn't finish the video. Check that FFmpeg is installed (yarn video:check), then try again.",
      )
    const result = await probeVideo(probe, tools.ffprobe, out)
    const stat = await fs.stat(out)
    const record: FinishRecord = {
      format: "higgsfield-finish/1",
      id,
      scriptId,
      scriptChecksum: script.checksum,
      ticketId: row.ticket_id,
      productId: script.document.productId,
      productName: script.document.productName,
      source: {
        assetId: video.assetId,
        sha256: asset.sha256,
        durationMs: sourceProbe.durationMs,
      },
      label: ON_SCREEN_LABEL,
      subtitles: cues,
      filter,
      output: {
        sha256: await fileSha256(out),
        bytes: stat.size,
        width: result.width,
        height: result.height,
        durationMs: result.durationMs,
        hasAudio: result.hasAudio,
      },
      createdAt: now.toISOString(),
    }
    await fs.writeFile(
      path.join(partial, "finish.json"),
      JSON.stringify(record, null, 2),
      { mode: FILE_MODE },
    )
    await fs.rename(partial, dir)
    return record
  } catch (error) {
    await fs.rm(partial, { recursive: true, force: true }).catch(() => {})
    throw error
  }
}

/** The newest finished video of a script, or null. */
export async function latestFinish(
  dataRoot: string,
  scriptId: string,
): Promise<FinishRecord | null> {
  if (!isUuid(scriptId)) return null
  const base = resolveInside(higgsfieldRoot(dataRoot), scriptId)
  let names: string[]
  try {
    names = await fs.readdir(base)
  } catch {
    return null
  }
  const records: FinishRecord[] = []
  for (const name of names) {
    if (!isUuid(name)) continue
    try {
      const r = JSON.parse(
        await fs.readFile(path.join(base, name, "finish.json"), "utf8"),
      ) as FinishRecord
      if (r.format === "higgsfield-finish/1" && r.id === name) records.push(r)
    } catch {
      // Not a finished folder.
    }
  }
  records.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  return records[0] ?? null
}

/** A finish record by id, re-read from disk. */
export async function readFinish(
  dataRoot: string,
  scriptId: string,
  id: string,
): Promise<FinishRecord | null> {
  try {
    const r = JSON.parse(
      await fs.readFile(
        path.join(finishDir(dataRoot, scriptId, id), "finish.json"),
        "utf8",
      ),
    ) as FinishRecord
    return r.format === "higgsfield-finish/1" && r.id === id ? r : null
  } catch {
    return null
  }
}

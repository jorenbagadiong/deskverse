import { createReadStream, promises as fs } from "node:fs"
import path from "node:path"
import { Readable } from "node:stream"

import type { NextRequest } from "next/server"

import { FINISH_PLATFORMS } from "@/lib/higgsfield/finish"
import { isUuid } from "@/lib/tickets/validation"
import { parseByteRange } from "@/server/http/range"
import { finishDir } from "@/server/higgsfield/finish"
import { dataRoot, handle, notFound } from "@/server/tickets/http"

const TYPES: Record<string, string> = {
  "video.mp4": "video/mp4",
  "post.txt": "text/plain; charset=utf-8",
  "manifest.json": "application/json",
}

/**
 * GET /api/higgsfield/:scriptId/files/:finishId/:name[?platform=…][&download=1]
 * Streams the finished video (no platform) or a posting package's file.
 * Names and platforms come from fixed lists; symlinks are refused.
 */
export async function GET(
  request: NextRequest,
  ctx: RouteContext<"/api/higgsfield/[scriptId]/files/[finishId]/[name]">,
) {
  return handle(request, async () => {
    const { scriptId, finishId, name } = await ctx.params
    const platform = request.nextUrl.searchParams.get("platform")
    if (
      !isUuid(scriptId) ||
      !isUuid(finishId) ||
      !TYPES[name] ||
      (platform !== null &&
        !(FINISH_PLATFORMS as readonly string[]).includes(platform)) ||
      (platform === null && name !== "video.mp4")
    )
      throw notFound("That file doesn't exist.")
    const dir = finishDir(dataRoot(), scriptId, finishId)
    const file = platform
      ? path.join(dir, "packages", platform, name)
      : path.join(dir, name)
    const stat = await fs.lstat(file).catch(() => null)
    if (!stat?.isFile()) throw notFound("That file doesn't exist.")
    const size = stat.size
    const download = request.nextUrl.searchParams.get("download") === "1"
    const headers = new Headers({
      "Content-Type": TYPES[name],
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${platform ? `${platform}-` : ""}${name}"`,
    })
    const range = parseByteRange(request.headers.get("range"), size)
    if (range === "unsatisfiable") {
      headers.set("Content-Range", `bytes */${size}`)
      return new Response(null, { status: 416, headers })
    }
    const start = range?.start ?? 0
    const end = range?.end ?? size - 1
    headers.set("Content-Length", String(end - start + 1))
    if (range) headers.set("Content-Range", `bytes ${start}-${end}/${size}`)
    const stream = Readable.toWeb(
      createReadStream(file, { start, end }),
    ) as ReadableStream<Uint8Array>
    return new Response(stream, { status: range ? 206 : 200, headers })
  })
}

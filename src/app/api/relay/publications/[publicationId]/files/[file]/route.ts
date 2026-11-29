import { createReadStream } from "node:fs"
import { Readable } from "node:stream"

import type { NextRequest } from "next/server"

import { isPackageFile } from "@/lib/relay/types"
import { isUuid } from "@/lib/tickets/validation"
import { jsonError } from "@/server/http/local-api"
import { parseByteRange } from "@/server/http/range"
import { pool } from "@/server/orchestrator/http"
import { packageDownload } from "@/server/relay/store"
import { dataRoot, errorResponse, guard } from "@/server/tickets/http"

const TYPES: Record<string, string> = {
  "video.mp4": "video/mp4",
  "post.txt": "text/plain; charset=utf-8",
  "manifest.json": "application/json; charset=utf-8",
  "manifest.sha256": "text/plain; charset=utf-8",
}

/**
 * GET /api/relay/publications/:id/files/:file[?download=1] (DV-007B1).
 * Serves one of the four package files, by fixed name only, after
 * re-verifying every package checksum. Byte ranges for video seeking.
 * Downloading is never publication.
 */
export async function GET(
  request: NextRequest,
  ctx: RouteContext<"/api/relay/publications/[publicationId]/files/[file]">,
) {
  const denied = guard(request)
  if (denied) return denied
  const { publicationId, file } = await ctx.params
  if (!isUuid(publicationId) || !isPackageFile(file))
    return jsonError(404, "not-found", "That package file doesn't exist.")
  for (const key of request.nextUrl.searchParams.keys())
    if (key !== "download")
      return jsonError(400, "invalid", "Only download=1 is accepted.")
  try {
    const found = await packageDownload(pool(), publicationId, file, dataRoot())
    const download = request.nextUrl.searchParams.get("download") === "1"
    const headers = new Headers({
      "Content-Type": TYPES[file],
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Content-Disposition": `${download ? "attachment" : "inline"}; filename="relay-demo-${publicationId.slice(0, 8)}-${file}"`,
    })
    const range = parseByteRange(request.headers.get("range"), found.size)
    if (range === "unsatisfiable") {
      headers.set("Content-Range", `bytes */${found.size}`)
      return new Response(null, { status: 416, headers })
    }
    const start = range?.start ?? 0
    const end = range?.end ?? found.size - 1
    headers.set("Content-Length", String(Math.max(0, end - start + 1)))
    if (range)
      headers.set("Content-Range", `bytes ${start}-${end}/${found.size}`)
    const stream = Readable.toWeb(
      createReadStream(found.path, { start, end }),
    ) as ReadableStream
    return new Response(stream, { status: range ? 206 : 200, headers })
  } catch (error) {
    return errorResponse(error)
  }
}

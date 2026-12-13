import {
  checkVideoLink,
  extraVideoLinkHosts,
  videoLinkFileName,
} from "@/lib/higgsfield/video-link"
import { isUuid } from "@/lib/tickets/validation"
import {
  dataRoot,
  database,
  handle,
  HttpError,
  jsonBody,
  jsonResponse,
  mediaTools,
  notFound,
} from "@/server/tickets/http"
import { readMediaLimits, storeUpload } from "@/server/tickets/media"
import { getTicket } from "@/server/tickets/repository"

/** How long the download from Higgsfield may take. */
const DOWNLOAD_TIMEOUT_MS = 3 * 60_000

/**
 * POST …/products/:productId/assets/import  { url }
 *
 * Adds the owner's Higgsfield video from its link instead of an upload:
 * the server downloads it (HTTPS, Higgsfield's file hosts only, no
 * redirects, size limit enforced as it arrives) and stores it exactly like
 * an uploaded MP4, checked with FFprobe. Responds 201 with the asset.
 * Local only.
 */
export async function POST(
  request: Request,
  ctx: RouteContext<"/api/tickets/[ticketId]/products/[productId]/assets/import">,
) {
  return handle(request, async () => {
    const { ticketId, productId } = await ctx.params
    if (!isUuid(ticketId) || !isUuid(productId))
      throw notFound("That product isn't part of this ticket.")
    const body = await jsonBody(request)
    const link = checkVideoLink(
      typeof body.url === "string" ? body.url : "",
      extraVideoLinkHosts(process.env.DESKVERSE_VIDEO_LINK_HOSTS),
    )
    if (!link.ok) throw new HttpError(400, "invalid-link", link.message)

    const db = database()
    const ticket = await getTicket(db, ticketId)
    if (!ticket) throw notFound()
    if (!ticket.products.some((p) => p.id === productId))
      throw notFound("That product isn't part of this ticket.")
    if (ticket.status === "archived")
      return jsonResponse(
        {
          error: "archived",
          message: "This ticket is archived. Restore it to Draft to add files.",
        },
        409,
      )

    let response: Response
    try {
      response = await fetch(link.url, {
        redirect: "error",
        signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
        headers: { accept: "video/mp4" },
      })
    } catch {
      throw new HttpError(
        502,
        "download-failed",
        "Couldn't download the video from that link. Check your internet and that the link still opens.",
      )
    }
    if (!response.ok || !response.body)
      throw new HttpError(
        502,
        "download-failed",
        `Higgsfield answered ${response.status} for that link. Copy a fresh link and try again.`,
      )
    const length = response.headers.get("content-length")
    const asset = await storeUpload({
      db,
      dataRoot: dataRoot(),
      ticketId,
      productId,
      body: response.body,
      declaredLength:
        length !== null && /^\d+$/.test(length) ? Number(length) : null,
      // The bytes are sniffed and must really be an MP4.
      declaredType: "video/mp4",
      fileName: videoLinkFileName(link.url),
      limits: readMediaLimits(),
      tools: await mediaTools(),
    })
    return jsonResponse({ asset }, 201)
  })
}

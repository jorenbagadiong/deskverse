/**
 * The Higgsfield video link the owner (or Claude) pastes in Quill's window
 * instead of downloading and uploading the MP4. The server fetches it, so
 * only HTTPS links on Higgsfield's own file hosts are accepted: nothing on
 * this computer or the local network, and no other site.
 */

/** Hosts Higgsfield serves finished videos from. */
export const HIGGSFIELD_VIDEO_HOSTS = [
  "d2ol7oe51mr4n9.cloudfront.net",
  "d8j0ntlcm91z4.cloudfront.net",
] as const

/** Higgsfield's own domain and its subdomains. */
const HIGGSFIELD_DOMAIN = "higgsfield.ai"

export type VideoLinkCheck =
  { ok: true; url: URL } | { ok: false; message: string }

/**
 * Checks a pasted link. `extraHosts` comes from DESKVERSE_VIDEO_LINK_HOSTS
 * (comma-separated), for when Higgsfield starts using another file host.
 */
export function checkVideoLink(
  raw: string,
  extraHosts: readonly string[] = [],
): VideoLinkCheck {
  const text = raw.trim()
  if (!text) return { ok: false, message: "Paste the video's link first." }
  if (text.length > 2048)
    return { ok: false, message: "That link is too long." }
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return {
      ok: false,
      message: "That isn't a link. It should start with https://",
    }
  }
  if (url.protocol !== "https:")
    return { ok: false, message: "The link must start with https://" }
  // No sign-in part ("name@" before the host) and no port.
  const authority = url.href.slice(url.protocol.length + 2).split("/")[0]
  if (authority.includes("@") || url.port)
    return { ok: false, message: "That link isn't a Higgsfield video link." }
  const host = url.hostname.toLowerCase()
  const allowed =
    (HIGGSFIELD_VIDEO_HOSTS as readonly string[]).includes(host) ||
    host === HIGGSFIELD_DOMAIN ||
    host.endsWith(`.${HIGGSFIELD_DOMAIN}`) ||
    extraHosts.map((h) => h.trim().toLowerCase()).includes(host)
  if (!allowed)
    return {
      ok: false,
      message:
        "Only Higgsfield video links work here. Copy the link of the finished MP4 from Higgsfield.",
    }
  if (!url.pathname.toLowerCase().endsWith(".mp4"))
    return { ok: false, message: "The link must point to an .mp4 video." }
  return { ok: true, url }
}

/** A display name for the imported file: the link's last path part. */
export function videoLinkFileName(url: URL) {
  const last = decodeURIComponent(url.pathname.split("/").pop() ?? "")
  return last || "higgsfield.mp4"
}

/** Reads DESKVERSE_VIDEO_LINK_HOSTS. */
export function extraVideoLinkHosts(value: string | undefined) {
  return (value ?? "")
    .split(",")
    .map((h) => h.trim())
    .filter(Boolean)
}

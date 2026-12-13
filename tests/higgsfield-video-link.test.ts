import { describe, expect, it } from "vitest"

import {
  checkVideoLink,
  extraVideoLinkHosts,
  videoLinkFileName,
} from "@/lib/higgsfield/video-link"

const GOOD =
  "https://d2ol7oe51mr4n9.cloudfront.net/user_abc/1b56ec33-af0a-4313-b55c-d6b1661addd4.mp4"

describe("checkVideoLink", () => {
  it("accepts a Higgsfield CDN mp4 link", () => {
    const r = checkVideoLink(`  ${GOOD}  `)
    expect(r.ok).toBe(true)
    if (r.ok)
      expect(videoLinkFileName(r.url)).toBe(
        "1b56ec33-af0a-4313-b55c-d6b1661addd4.mp4",
      )
  })

  it("accepts higgsfield.ai and its subdomains", () => {
    expect(checkVideoLink("https://cdn.higgsfield.ai/v/a.mp4").ok).toBe(true)
    expect(checkVideoLink("https://higgsfield.ai/a.mp4").ok).toBe(true)
  })

  it.each([
    ["", "Paste"],
    ["not a link", "isn't a link"],
    ["http://d2ol7oe51mr4n9.cloudfront.net/a.mp4", "https://"],
    ["https://example.com/a.mp4", "Only Higgsfield"],
    ["https://evilhiggsfield.ai/a.mp4", "Only Higgsfield"],
    ["https://higgsfield.ai.evil.com/a.mp4", "Only Higgsfield"],
    ["https://127.0.0.1/a.mp4", "Only Higgsfield"],
    ["https://localhost/a.mp4", "Only Higgsfield"],
    ["https://someone@higgsfield.ai/a.mp4", "isn't a Higgsfield"],
    ["https://higgsfield.ai:8443/a.mp4", "isn't a Higgsfield"],
    ["https://d2ol7oe51mr4n9.cloudfront.net/a.jpg", ".mp4"],
  ])("refuses %j", (raw, message) => {
    const r = checkVideoLink(raw)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.message).toContain(message)
  })

  it("takes extra hosts from settings", () => {
    const extra = extraVideoLinkHosts(" media.example.net , ,")
    expect(extra).toEqual(["media.example.net"])
    expect(checkVideoLink("https://media.example.net/x.mp4", extra).ok).toBe(
      true,
    )
  })
})

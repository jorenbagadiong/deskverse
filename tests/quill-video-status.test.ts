import { describe, expect, it } from "vitest"

import { scriptVideoBadge } from "@/lib/quill/video-status"

describe("scriptVideoBadge", () => {
  it("shows Video done once Pixel finished the video", () => {
    expect(scriptVideoBadge("done")).toMatchObject({
      label: "Video done",
      tone: "done",
    })
  })

  it("shows an uploaded video that isn't finished yet", () => {
    expect(scriptVideoBadge("uploaded")?.label).toBe("Video uploaded")
  })

  it("marks scripts whose product was removed as old", () => {
    expect(scriptVideoBadge("replaced")).toMatchObject({
      label: "Old script",
      tone: "muted",
    })
  })

  it("shows no badge while the script still needs a video", () => {
    expect(scriptVideoBadge("none")).toBeNull()
  })
})

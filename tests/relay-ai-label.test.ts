import { describe, expect, it } from "vitest"

import {
  TEMPLATE_AI_LABEL,
  checkPostText,
  hasAiLabel,
  postTemplate,
} from "@/lib/relay/text"

const URL = "https://s.shopee.ph/abc"

describe("AI-generated label in post text", () => {
  it("is added to the template only for AI-made videos", () => {
    expect(postTemplate("Sink strainer")).not.toContain(TEMPLATE_AI_LABEL)
    const ai = postTemplate("Sink strainer", { aiGenerated: true })
    expect(ai).toContain(TEMPLATE_AI_LABEL)
    expect(checkPostText(ai, "tiktok", URL, { aiGenerated: true }).ok).toBe(
      true,
    )
  })

  it("is required for AI-made videos and optional otherwise", () => {
    const plain = postTemplate("Sink strainer")
    expect(checkPostText(plain, "tiktok", URL).ok).toBe(true)
    const check = checkPostText(plain, "tiktok", URL, { aiGenerated: true })
    expect(check.ok).toBe(false)
    if (!check.ok) expect(check.problems.join(" ")).toMatch(/made with AI/)
  })

  it("accepts common plain labels", () => {
    for (const t of [
      "Made with AI",
      "This video is AI-generated.",
      "AI generated video",
      "Created using AI",
      "#AIgenerated",
      "(#madewithai)",
    ])
      expect(hasAiLabel(t)).toBe(true)
    for (const t of ["#aid", "maid", "available", "said"])
      expect(hasAiLabel(t)).toBe(false)
  })
})

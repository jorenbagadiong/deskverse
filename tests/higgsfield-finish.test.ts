import { describe, expect, it } from "vitest"

import {
  FINISH_CAPTION_LIMIT,
  finishPostProblems,
  finishPostText,
  ON_SCREEN_LABEL,
  subtitleTimeline,
  wrapCaption,
} from "@/lib/higgsfield/finish"
import { finishFilter } from "@/server/higgsfield/finish"
import { blackSeconds } from "@/server/higgsfield/review"

const CAPTION = [
  "A closer look at the Silicone Sink Strainer.",
  "",
  "#ad — I may earn a commission when you purchase through my link.",
  "Made with AI.",
  "",
  "#homefinds #kitchenfinds #homehacks #affordablefinds",
].join("\n")
const LINK = "https://s.shopee.ph/abc123"

describe("subtitles", () => {
  it("stretches one cue per scene to the real video length", () => {
    const cues = subtitleTimeline(
      [
        { caption: "Hook", durationMs: 3000 },
        { caption: "Benefit", durationMs: 4000 },
        { caption: "Buy now", durationMs: 3000 },
      ],
      20_000,
    )
    expect(cues.map((c) => [c.startMs, c.endMs])).toEqual([
      [0, 6000],
      [6000, 14000],
      [14000, 20000],
    ])
  })
  it("wraps long captions into at most three lines", () => {
    const lines = wrapCaption(
      "Boils one litre of water in about three minutes with auto shut-off and keep warm",
    )
    expect(lines.length).toBeLessThanOrEqual(3)
    expect(lines.join(" ")).toContain("Boils one litre")
  })
})

describe("post text", () => {
  it("starts valid for TikTok and Shopee Video", () => {
    for (const p of ["tiktok", "shopee_video"] as const) {
      const text = finishPostText(p, CAPTION)
      expect(finishPostProblems(p, text, LINK)).toEqual([])
    }
    expect(
      [...finishPostText("shopee_video", CAPTION)].length,
    ).toBeLessThanOrEqual(FINISH_CAPTION_LIMIT.shopee_video.maxChars)
  })
  it("requires #ad, the AI label, the limit and only the affiliate link", () => {
    const problems = finishPostProblems(
      "shopee_video",
      `Great strainer https://evil.example/x ${"x".repeat(200)}`,
      LINK,
    ).join(" ")
    expect(problems).toMatch(/150 characters/)
    expect(problems).toMatch(/#ad/)
    expect(problems).toMatch(/Made with AI/)
    expect(problems).toMatch(/only link to your affiliate link/)
    expect(
      finishPostProblems("tiktok", `#ad Made with AI. ${LINK}`, LINK),
    ).toEqual([])
  })
})

describe("Pixel's finish filter", () => {
  it("draws the label and each cue from files, at the right times", () => {
    const f = finishFilter({
      fonts: { bold: "/f/Inter-Bold.ttf", medium: "/f/Inter-Medium.ttf" },
      labelFile: "/d/label.txt",
      cues: [
        { startMs: 0, endMs: 2500, file: "/d/cue-1.txt" },
        { startMs: 2500, endMs: 6000, file: "/d/cue-2.txt" },
      ],
    })
    expect(f.split("drawtext=")).toHaveLength(4)
    expect(f).toContain("textfile='/d/label.txt'")
    expect(f).toContain("enable='between(t,2.500,6.000)'")
    expect(f).toMatch(/scale=1080:1920/)
    expect(f.endsWith("[v]")).toBe(true)
    expect(ON_SCREEN_LABEL).toBe("#ad · Made with AI")
  })
  it("refuses paths that would break the filter", () => {
    expect(() =>
      finishFilter({
        fonts: { bold: "/f/b.ttf", medium: "/f/a'b.ttf" },
        labelFile: "/d/l.txt",
        cues: [],
      }),
    ).toThrow(/quote or backslash/)
  })
})

describe("Vera's black-picture scan", () => {
  it("adds up blackdetect durations", () => {
    expect(
      blackSeconds(
        "[blackdetect @ 0x1] black_start:0 black_end:1.5 black_duration:1.5\n[blackdetect @ 0x1] black_start:4 black_end:5 black_duration:1",
      ),
    ).toBe(2.5)
    expect(blackSeconds("nothing")).toBe(0)
  })
})
